import { randomUUID } from "node:crypto";
import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { getAddress, type Hex } from "viem";
import {
  blockscoutUrl,
  buildOpenApiDocument,
  enabledModels,
  estimateDurationMs,
  ExecPodError,
  formatUsdg,
  getTemplate,
  meteredCostBase,
  paramsJsonSchema,
  parseUsdg,
  pricePerSecBase,
  quoteRequestSchema,
  receiptsQuerySchema,
  templateIdHash,
  TEMPLATE_IDS,
  TEMPLATES,
  uploadRequestSchema,
} from "@execpod/shared";
import type { AppDeps } from "../context.js";
import { receiptsIndex, uploads } from "../db/schema.js";
import {
  budgetFor,
  checkInlineSize,
  inspectInput,
  resolveTemplate,
  validateParams,
} from "../services/validate.js";
import { parseBody } from "./util.js";

const UPLOAD_TTL_SEC = 3600;
const QUOTE_TTL_MS = 10 * 60 * 1000;

/** templateId hash → { template_id, version } for every known template version. */
const TEMPLATE_BY_HASH = new Map(
  TEMPLATE_IDS.map((id) => {
    const t = TEMPLATES[id];
    return [templateIdHash(`${id}@${t.version}`), { template_id: id, version: t.version }] as const;
  }),
);

export function publicRoutes(d: AppDeps) {
  const r = new Hono();
  const s = d.settings;

  const openapi = buildOpenApiDocument(s.publicBaseUrl);
  r.get("/openapi.json", (c) => c.json(openapi));

  r.get("/health", (c) => c.json({ ok: true, chain_id: s.chainId, jobs_enabled: s.jobsEnabled }));

  r.get("/templates", (c) =>
    c.json({
      templates: TEMPLATE_IDS.map((id) => {
        const t = TEMPLATES[id];
        const price = pricePerSecBase(t.gpu_type, s.markupBps);
        return {
          template_id: id,
          version: t.version,
          gpu_type: t.gpu_type,
          price_per_sec_usdg: formatUsdg(price),
          price_per_sec_base_units: price.toString(),
          job_fee_usdg: formatUsdg(s.minJobFeeBase),
          hard_cap_sec: t.hard_cap_sec,
          min_timeout_sec: t.min_timeout_sec,
          max_input_bytes: t.max_input_bytes,
          max_items: t.max_items,
          models: enabledModels(t),
          params_schema: paramsJsonSchema(t),
        };
      }),
      chain_id: s.chainId,
      usdg_address: s.usdg,
      registry_address: s.registry,
    }),
  );

  r.post("/quote", async (c) => {
    const q = await parseBody(c, quoteRequestSchema);
    const t = resolveTemplate(q.template_id, q.model);
    validateParams(t, q.params);
    let items: number;
    let estTokens: number;
    if (q.input !== undefined) {
      const bytes = new TextEncoder().encode(q.input);
      checkInlineSize(t, bytes.length);
      ({ items, estTokens } = inspectInput(t, bytes));
    } else if (q.input_ref !== undefined) {
      const up = await loadUpload(d, q.input_ref, t.template_id);
      ({ items, estTokens } = inspectInput(t, await d.storage.get(up.inputRef, t.max_input_bytes)));
    } else {
      const size = q.input_size_bytes!;
      items = q.item_count!;
      if (size > t.max_input_bytes)
        throw new ExecPodError("INPUT_TOO_LARGE", `Input exceeds ${t.max_input_bytes} bytes.`);
      if (items > t.max_items) throw new ExecPodError("INPUT_TOO_LARGE", `More than ${t.max_items} items.`);
      estTokens = Math.ceil(size / 4);
    }
    const maxUsdgBase = q.max_usdg ? parseUsdg(q.max_usdg) : null;
    const b = budgetFor(t, {
      maxSeconds: q.max_seconds,
      maxUsdgBase,
      markupBps: s.markupBps,
      minJobFeeBase: s.minJobFeeBase,
    });
    const est = estimateDurationMs(t, items, estTokens);
    const ceiling = b.pricePerSecBase * BigInt(b.effectiveTimeoutSec) + s.minJobFeeBase;
    const estCost = meteredCostBase({
      durationMs: Math.min(est.estimatedMs, b.effectiveTimeoutSec * 1000),
      pricePerSecBase: b.pricePerSecBase,
      ceilingBase: ceiling,
      minJobFeeBase: s.minJobFeeBase,
    });
    return c.json({
      valid: true,
      estimated_duration_sec: est.estimatedMs / 1000,
      estimated_load_sec: est.loadMs / 1000,
      estimated_run_sec: est.runMs / 1000,
      estimated_cost_usdg: formatUsdg(estCost),
      worst_case_cost_usdg: formatUsdg(ceiling),
      effective_timeout_sec: b.effectiveTimeoutSec,
      gpu_type: t.gpu_type,
      price_per_sec_usdg: formatUsdg(b.pricePerSecBase),
      job_fee_usdg: formatUsdg(s.minJobFeeBase),
      estimate_measured: t.quote.measured,
      quote_id: `q_${randomUUID()}`,
      expires_at: new Date(Date.now() + QUOTE_TTL_MS).toISOString(),
    });
  });

  r.post("/uploads", async (c) => {
    const u = await parseBody(c, uploadRequestSchema);
    const t = getTemplate(u.template_id);
    if (!t) throw new ExecPodError("UNKNOWN_TEMPLATE", `Unknown template ${JSON.stringify(u.template_id)}.`);
    if (u.size_bytes > t.max_input_bytes) {
      throw new ExecPodError(
        "INPUT_TOO_LARGE",
        `Input exceeds ${t.max_input_bytes} bytes for ${t.template_id}.`,
      );
    }
    const inputRef = `uploads/${randomUUID()}`;
    const expiresAt = new Date(Date.now() + UPLOAD_TTL_SEC * 1000);
    await d.db.insert(uploads).values({
      inputRef,
      templateId: t.template_id,
      sizeBytes: u.size_bytes,
      contentType: u.content_type,
      expiresAt,
    });
    const url = await d.storage.presignPut(inputRef, u.content_type, u.size_bytes, UPLOAD_TTL_SEC);
    return c.json({ input_ref: inputRef, upload_url: url, expires_at: expiresAt.toISOString() });
  });

  r.get("/receipts", async (c) => {
    const q = receiptsQuerySchema.safeParse(c.req.query());
    if (!q.success) throw new ExecPodError("INVALID_REQUEST", "Invalid query.");
    const conds: SQL[] = [eq(receiptsIndex.chainId, s.chainId)];
    if (q.data.requester) conds.push(eq(receiptsIndex.requester, q.data.requester.toLowerCase() as Hex));
    if (q.data.status) conds.push(eq(receiptsIndex.status, q.data.status === "timeout" ? 2 : 1));
    if (q.data.tx) {
      const tx = q.data.tx.toLowerCase() as Hex;
      conds.push(or(eq(receiptsIndex.paymentTx, tx), eq(receiptsIndex.txHash, tx))!);
    }
    if (q.data.template_id) {
      const hashes = [...TEMPLATE_BY_HASH]
        .filter(([, v]) => v.template_id === q.data.template_id)
        .map(([h]) => h);
      if (hashes.length === 0) return c.json({ receipts: [], next_cursor: null });
      conds.push(or(...hashes.map((h) => eq(receiptsIndex.templateIdHash, h)))!);
    }
    if (q.data.cursor) {
      const [b, l] = Buffer.from(q.data.cursor, "base64url").toString().split(":").map(Number);
      if (!Number.isSafeInteger(b) || !Number.isSafeInteger(l))
        throw new ExecPodError("INVALID_REQUEST", "Bad cursor.");
      conds.push(
        or(
          lt(receiptsIndex.blockNumber, BigInt(b!)),
          and(eq(receiptsIndex.blockNumber, BigInt(b!)), lt(receiptsIndex.logIndex, l!)),
        )!,
      );
    }
    const rows = await d.db
      .select()
      .from(receiptsIndex)
      .where(and(...conds))
      .orderBy(desc(receiptsIndex.blockNumber), desc(receiptsIndex.logIndex))
      .limit(q.data.limit + 1);
    const page = rows.slice(0, q.data.limit);
    const last = page.at(-1);
    return c.json({
      receipts: page.map((row) => receiptItem(row, s.chainId)),
      next_cursor:
        rows.length > q.data.limit && last
          ? Buffer.from(`${last.blockNumber}:${last.logIndex}`).toString("base64url")
          : null,
    });
  });

  r.get("/receipts/:jobId", async (c) => {
    const id = c.req.param("jobId");
    if (!/^0x[0-9a-fA-F]{64}$/.test(id)) throw new ExecPodError("JOB_NOT_FOUND", "Receipt not found.");
    const [row] = await d.db
      .select()
      .from(receiptsIndex)
      .where(eq(receiptsIndex.jobId, id.toLowerCase() as Hex));
    if (!row) throw new ExecPodError("JOB_NOT_FOUND", "Receipt not found.");
    return c.json(receiptItem(row, s.chainId));
  });

  // Computed from indexed on-chain events, not the jobs table, so telemetry matches the chain.
  r.get("/stats", async (c) => {
    const [agg] = await d.db
      .select({
        jobs: sql<number>`count(*)::int`,
        ms: sql<string>`coalesce(sum(${receiptsIndex.durationMs}), 0)::text`,
        usdg: sql<string>`coalesce(sum(${receiptsIndex.costBase}), 0)::text`,
      })
      .from(receiptsIndex)
      .where(eq(receiptsIndex.chainId, s.chainId));
    return c.json({
      completed_jobs: agg?.jobs ?? 0,
      total_gpu_seconds: Number(BigInt(agg?.ms ?? "0")) / 1000,
      total_usdg_settled: formatUsdg(BigInt(agg?.usdg ?? "0")),
      active_templates: TEMPLATE_IDS.length,
    });
  });

  return r;
}

export async function loadUpload(d: AppDeps, inputRef: string, templateId: string) {
  const [up] = await d.db.select().from(uploads).where(eq(uploads.inputRef, inputRef));
  if (!up || up.expiresAt < new Date() || up.usedByJob) {
    throw new ExecPodError("INVALID_REQUEST", "input_ref is unknown, expired or already used.");
  }
  if (up.templateId !== templateId)
    throw new ExecPodError("INVALID_REQUEST", "input_ref was created for another template.");
  const size = await d.storage.size(inputRef);
  if (size === null) throw new ExecPodError("INVALID_REQUEST", "input_ref has not been uploaded yet.");
  if (size > (getTemplate(templateId)?.max_input_bytes ?? 0)) {
    throw new ExecPodError("INPUT_TOO_LARGE", "Uploaded input exceeds the template limit.");
  }
  return up;
}

function receiptItem(row: typeof receiptsIndex.$inferSelect, chainId: number) {
  const t = TEMPLATE_BY_HASH.get(row.templateIdHash) ?? { template_id: "unknown", version: "unknown" };
  return {
    job_id: row.jobId,
    template_id: t.template_id,
    template_version: `${t.template_id}@${t.version}`,
    requester: getAddress(row.requester),
    status: row.status === 2 ? "timeout" : "completed",
    gpu_type: row.gpuType,
    duration_ms: row.durationMs,
    cost_usdg: formatUsdg(row.costBase),
    input_hash: row.inputHash,
    output_hash: row.outputHash,
    payment_tx: row.paymentTx,
    receipt_tx: row.txHash,
    block_number: Number(row.blockNumber),
    recorded_at: row.recordedAt.toISOString(),
    blockscout_url: blockscoutUrl(chainId, "tx", row.txHash),
  };
}
