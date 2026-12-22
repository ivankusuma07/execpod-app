import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { encodePaymentRequiredHeader } from "@x402/core/http";
import { getAddress, keccak256, toBytes, type Address, type Hex } from "viem";
import {
  computeJobId,
  createJobRequestSchema,
  ExecPodError,
  formatUsdg,
  hashBytes,
  parseUsdg,
  type CreateJobRequest,
  type TemplateSpec,
} from "@execpod/shared";
import { LIMITS, type AppDeps } from "../context.js";
import { uploads, type JobRow } from "../db/schema.js";
import { newAccessToken } from "../lib/crypto.js";
import {
  buildRequirements,
  checkPaymentHeader,
  paymentRequired,
  verifyFailure,
} from "../services/payment.js";
import {
  budgetFor,
  checkInlineSize,
  inspectInput,
  resolveTemplate,
  validateParams,
} from "../services/validate.js";
import { canReadOutput, jobView } from "../services/view.js";
import { loadUpload } from "./public.js";
import { clientIp, parseBody } from "./util.js";

const PAYMENT_HEADER = "payment-signature";

interface Prepared {
  req: CreateJobRequest;
  t: TemplateSpec;
  params: Record<string, unknown>;
  input: Uint8Array;
  inputHash: Hex;
  maxBase: bigint;
  pricePerSecBase: bigint;
  effectiveTimeoutSec: number;
  bodyHash: Hex;
}

/** Canonical hash of what the 402 quote covers; the payment must be for this exact request. */
function bodyHashOf(p: Omit<Prepared, "bodyHash">): Hex {
  const canonical = JSON.stringify({
    template_id: p.t.template_id,
    template_version: p.t.version,
    model: p.req.model,
    params: Object.fromEntries(Object.entries(p.params).sort(([a], [b]) => a.localeCompare(b))),
    input_hash: p.inputHash,
    max_usdg_base: p.maxBase.toString(),
    max_seconds: p.req.max_seconds,
  });
  return keccak256(toBytes(canonical));
}

export function jobRoutes(d: AppDeps) {
  const r = new Hono();
  const s = d.settings;
  const now = d.now ?? (() => Math.floor(Date.now() / 1000));

  async function prepare(c: Context): Promise<Prepared> {
    const req = await parseBody(c, createJobRequestSchema);
    const t = resolveTemplate(req.template_id, req.model);
    const params = validateParams(t, req.params);
    const maxBase = parseUsdg(req.max_usdg);
    const budget = budgetFor(t, {
      maxSeconds: req.max_seconds,
      maxUsdgBase: maxBase,
      markupBps: s.markupBps,
      minJobFeeBase: s.minJobFeeBase,
    });
    let input: Uint8Array;
    if (req.input != null) {
      input = new TextEncoder().encode(req.input);
      checkInlineSize(t, input.length);
    } else {
      await loadUpload(d, req.input_ref!, t.template_id);
      input = await d.storage.get(req.input_ref!, t.max_input_bytes);
    }
    inspectInput(t, input);
    const base = {
      req,
      t,
      params,
      input,
      inputHash: hashBytes(input),
      maxBase,
      pricePerSecBase: budget.pricePerSecBase,
      effectiveTimeoutSec: budget.effectiveTimeoutSec,
    };
    return { ...base, bodyHash: bodyHashOf(base) };
  }

  async function accepted(c: Context, job: JobRow, token: string) {
    return c.json(
      {
        job_id: job.jobId,
        status: "queued" as const,
        poll_url: `/v1/jobs/${job.jobId}`,
        max_usdg: formatUsdg(job.maxUsdgBase),
        effective_timeout_sec: job.effectiveTimeoutSec,
        access_token: token,
      },
      202,
    );
  }

  r.post("/jobs", async (c) => {
    if (!s.jobsEnabled)
      throw new ExecPodError("CAPACITY_UNAVAILABLE", "Job submission is temporarily disabled.");
    if (!(await d.limiter.hit(`jobs:ip:${clientIp(c)}`, LIMITS.jobsPerIpPerMin, 60_000))) {
      throw new ExecPodError("RATE_LIMITED", "Too many job requests from this IP; retry in a minute.");
    }
    const p = await prepare(c);
    // Capacity is checked before any payment is verified (Section 8.1).
    if ((await d.repo.countActive({ templateId: p.t.template_id })) >= s.maxConcurrency) {
      throw new ExecPodError("CAPACITY_UNAVAILABLE", `${p.t.template_id} is at capacity; retry shortly.`);
    }

    const header = c.req.header(PAYMENT_HEADER);
    if (!header) {
      const requirements = buildRequirements({
        chainId: s.chainId,
        usdg: s.usdg,
        payTo: s.payTo,
        facilitatorAddress: getAddress(await d.facilitator.facilitatorAddress()),
        maxBase: p.maxBase,
        pricePerSecBase: p.pricePerSecBase,
        effectiveTimeoutSec: p.effectiveTimeoutSec,
        bodyHash: p.bodyHash,
        secret: s.apiSecret,
        now: now(),
      });
      const pr = paymentRequired(`${s.publicBaseUrl}/v1/jobs`, requirements);
      c.header("PAYMENT-REQUIRED", encodePaymentRequiredHeader(pr));
      return c.json(pr, 402);
    }

    const pay = checkPaymentHeader(header, {
      chainId: s.chainId,
      usdg: s.usdg,
      payTo: s.payTo,
      bodyHash: p.bodyHash,
      secret: s.apiSecret,
      now: now(),
    });
    const requester = pay.from.toLowerCase() as Hex;

    // Idempotency: same key + same wallet within 24h returns the original job, never a second charge.
    const existing = await d.repo.byIdempotency(requester, p.req.idempotency_key);
    if (existing) return rotateToken(c, existing);

    if (!(await d.limiter.hit(`jobs:wallet:${requester}`, LIMITS.jobsPerWalletPerMin, 60_000))) {
      throw new ExecPodError("RATE_LIMITED", "Too many jobs from this wallet; retry in a minute.");
    }
    if ((await d.repo.countActive({ requester })) >= LIMITS.concurrentPerWallet) {
      throw new ExecPodError(
        "RATE_LIMITED",
        `At most ${LIMITS.concurrentPerWallet} concurrent jobs per wallet.`,
      );
    }

    const jobId = computeJobId(s.chainId, pay.from as Address, pay.nonce);
    const release = await d.limiter.lock(`job:${jobId}`, 60_000);
    if (!release) throw new ExecPodError("RATE_LIMITED", "This payment is already being processed.");
    try {
      const dup = await d.repo.get(jobId);
      if (dup) {
        if (dup.requester === requester && dup.idempotencyKey === p.req.idempotency_key)
          return rotateToken(c, dup);
        throw new ExecPodError("PAYMENT_INVALID", "This Permit2 nonce was already used.");
      }
      const v = await d.facilitator.verify(pay.payload, pay.requirements);
      if (!v.isValid) throw verifyFailure(v.invalidReason);

      let inputRef = p.req.input_ref ?? null;
      if (inputRef) {
        await d.db.update(uploads).set({ usedByJob: jobId }).where(eq(uploads.inputRef, inputRef));
      } else {
        inputRef = `inputs/${jobId}`;
        await d.storage.put(inputRef, p.input, "application/octet-stream");
      }
      const { token, hash } = newAccessToken();
      let job: JobRow;
      try {
        job = await d.repo.insert({
          jobId,
          chainId: s.chainId,
          templateId: p.t.template_id,
          templateVersion: `${p.t.template_id}@${p.t.version}`,
          model: p.req.model,
          gpuType: p.t.gpu_type,
          requester,
          idempotencyKey: p.req.idempotency_key,
          params: p.params,
          inputRef,
          inputHash: p.inputHash,
          inputBytes: p.input.length,
          maxUsdgBase: p.maxBase,
          pricePerSecBase: BigInt(pay.extra.price_per_sec_base),
          minJobFeeBase: s.minJobFeeBase,
          effectiveTimeoutSec: pay.extra.effective_timeout_sec,
          permit2Nonce: pay.nonce.toString(),
          permit2Deadline: pay.deadline,
          paymentPayload: pay.payload as unknown as Record<string, unknown>,
          paymentRequirements: pay.requirements as unknown as Record<string, unknown>,
          accessTokenHash: hash,
          state: "payment_verified",
        });
      } catch (e) {
        // Lost an idempotency race to a concurrent request with the same key.
        const raced = await d.repo.byIdempotency(requester, p.req.idempotency_key);
        if (raced) return rotateToken(c, raced);
        if ((e as { code?: string }).code === "23505" || String((e as Error).cause ?? e).includes("23505")) {
          throw new ExecPodError(
            "INVALID_REQUEST",
            "idempotency_key was already used by this wallet; use a new one.",
          );
        }
        throw e;
      }
      d.orchestrator.kick(job.jobId);
      return accepted(c, job, token);
    } finally {
      await release();
    }
  });

  async function rotateToken(c: Context, job: JobRow) {
    const { token, hash } = newAccessToken();
    await d.repo.patch(job.jobId, job.state as never, { accessTokenHash: hash });
    return accepted(c, job, token);
  }

  r.get("/jobs/:jobId", async (c) => {
    const id = c.req.param("jobId");
    if (!/^0x[0-9a-fA-F]{64}$/.test(id)) throw new ExecPodError("JOB_NOT_FOUND", "Job not found.");
    const job = await d.repo.get(id.toLowerCase() as Hex);
    if (!job) throw new ExecPodError("JOB_NOT_FOUND", "Job not found.");
    const includeOutput = await canReadOutput(
      job,
      {
        authorization: c.req.header("authorization"),
        signature: c.req.header("x-execpod-signature"),
        timestamp: c.req.header("x-execpod-timestamp"),
      },
      now(),
    );
    return c.json(await jobView(job, { includeOutput, storage: d.storage }));
  });

  return r;
}
