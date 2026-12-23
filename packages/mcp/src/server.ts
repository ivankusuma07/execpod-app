import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  ExecPodApiError,
  ExecPodClient,
  ExecPodSafetyError,
  ExecPodTimeoutError,
  formatUsdg,
  parseUsdg,
  type JobResponse,
} from "@execpod/sdk";
import type { McpConfig } from "./config.js";
import { DailyCapError, type SpendLedger } from "./ledger.js";
import { PathError, readInside, writeInside } from "./paths.js";

export const VERSION = "0.1.0";
/** Outputs up to this size are returned inline when they are UTF-8 text. */
const INLINE_OUTPUT_LIMIT = 32 * 1024;
const MAX_FILE_INPUT = 8 * 1024 * 1024;

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
}

export interface ServerDeps {
  client: ExecPodClient;
  config: Pick<McpConfig, "maxJobBase" | "dailyCapBase" | "workdir">;
  ledger: SpendLedger;
  /** Paid mode when the client has a wallet. */
  paid: boolean;
  log: Logger;
}

const ok = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});

const fail = (code: string, message: string, extra: Record<string, unknown> = {}): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: JSON.stringify({ error: { code, message, ...extra } }, null, 2) }],
});

/** Map any thrown error to a tool error without stacks, keys or signatures. */
function toolError(e: unknown): CallToolResult {
  if (e instanceof ExecPodApiError) {
    if (e.code === "PERMIT2_ALLOWANCE_REQUIRED") {
      return fail(
        e.code,
        "This wallet has not approved Permit2 for USDG yet. One-time fix (costs a little ETH gas): run `npx -y execpod-mcp approve` with the same EXECPOD_* environment.",
      );
    }
    return fail(e.code, e.message, { status: e.status });
  }
  if (e instanceof ExecPodSafetyError || e instanceof DailyCapError || e instanceof PathError) {
    return fail(e.code, e.message);
  }
  if (e instanceof ExecPodTimeoutError) {
    return fail(
      "WAIT_TIMEOUT",
      `${e.message}. Call get_job_result later.`,
      e.lastJob ? { job: summarize(e.lastJob) } : {},
    );
  }
  return fail("INTERNAL", e instanceof Error ? e.message.slice(0, 300) : "Unexpected error");
}

function summarize(j: JobResponse) {
  return {
    job_id: j.job_id,
    template: j.template_version,
    model: j.model,
    status: j.status,
    settlement_status: j.settlement_status,
    receipt_status: j.receipt_status,
    gpu_type: j.gpu_type,
    duration_ms: j.duration_ms,
    load_ms: j.load_ms,
    run_ms: j.run_ms,
    cost_usdg: j.cost_usdg,
    max_usdg: j.max_usdg,
    input_hash: j.input_hash,
    output_hash: j.output_hash,
    payment_tx: j.payment_tx,
    receipt_tx: j.receipt_tx,
    error: j.error,
  };
}

const inputFields = {
  template_id: z.enum(["batch-inference", "embedding", "light-finetune"]).describe("Locked template id"),
  model: z.string().describe("An allowlisted model for the template (see list_templates)"),
  params: z.record(z.string(), z.unknown()).optional().describe("Template parameters (see params_schema)"),
  input: z
    .string()
    .optional()
    .describe('Inline input: JSONL (batch-inference, light-finetune) or JSON {"texts":[...]} (embedding)'),
  input_path: z.string().optional().describe("Path to the input file, relative to the working directory"),
  max_seconds: z
    .number()
    .int()
    .positive()
    .describe("Upper bound on GPU seconds (also capped by the template)"),
};

export function createServer(d: ServerDeps): McpServer {
  const server = new McpServer({ name: "execpod", version: VERSION });

  async function loadInput(a: { input?: string; input_path?: string }): Promise<string | Uint8Array> {
    if ((a.input === undefined) === (a.input_path === undefined)) {
      throw new ExecPodSafetyError("INVALID_REQUEST", "Provide exactly one of input or input_path.");
    }
    return a.input ?? (await readInside(d.config.workdir, a.input_path!, MAX_FILE_INPUT));
  }

  /** Inline small UTF-8 output, or write it to save_to; never more than asked for. */
  async function deliverOutput(job: JobResponse, saveTo?: string) {
    const bytes = await d.client.getOutput(job);
    if (!bytes) {
      return job.output_hash
        ? {
            available: false,
            note: "Output is private: only the requester's wallet or access token can read it.",
          }
        : { available: false };
    }
    if (saveTo)
      return {
        available: true,
        saved_to: await writeInside(d.config.workdir, saveTo, bytes),
        bytes: bytes.length,
      };
    if (bytes.length <= INLINE_OUTPUT_LIMIT) {
      try {
        return { available: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
      } catch {
        /* binary */
      }
    }
    return {
      available: true,
      bytes: bytes.length,
      note: "Output is large or binary: call get_job_result with save_to.",
    };
  }

  async function correctLedger(job: JobResponse) {
    if (job.settlement_status === "pending") return;
    const actual =
      job.settlement_status === "settled" && job.cost_base_units ? BigInt(job.cost_base_units) : 0n;
    if (job.settlement_status !== "settle_failed") await d.ledger.settle({ jobId: job.job_id }, actual);
  }

  server.registerTool(
    "list_templates",
    {
      title: "List ExecPod templates",
      description:
        "The three locked GPU templates with per-second USDG prices, the flat per-job fee, caps, allowed models and parameter schemas.",
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const t = await d.client.listTemplates({ refresh: true });
        return ok({
          chain_id: t.chain_id,
          usdg_address: t.usdg_address,
          registry_address: t.registry_address,
          paid_mode: d.paid,
          caps: {
            max_job_usdg: formatUsdg(d.config.maxJobBase),
            daily_cap_usdg: formatUsdg(d.config.dailyCapBase),
          },
          templates: t.templates,
        });
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "quote_job",
    {
      title: "Quote a job",
      description:
        "Free. Estimated and worst-case USDG cost and the effective timeout for a job. Quotes are informational; the price is locked when the job is paid.",
      inputSchema: inputFields,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (a) => {
      try {
        const input = await loadInput(a);
        const q = await d.client.quote({
          templateId: a.template_id,
          model: a.model,
          params: a.params ?? {},
          input,
          maxSeconds: a.max_seconds,
        });
        return ok(q);
      } catch (e) {
        return toolError(e);
      }
    },
  );

  if (d.paid) {
    server.registerTool(
      "run_job",
      {
        title: "Run a paid GPU job",
        description:
          "Pays in USDG via x402 upto: signs a Permit2 authorization for max_usdg (the hard ceiling); only the metered GPU time plus a flat per-job fee is settled, never above the ceiling, and infrastructure failures cost $0. Refused above MAX_JOB_USDG or the rolling 24h DAILY_CAP_USDG.",
        inputSchema: {
          ...inputFields,
          max_usdg: z
            .string()
            .regex(/^\d+(\.\d{1,6})?$/)
            .describe('Spend ceiling in USDG, e.g. "0.50"'),
          wait: z.boolean().default(true).describe("Wait for the result (default true)"),
          wait_timeout_sec: z.number().int().positive().max(3600).default(900),
          save_to: z
            .string()
            .optional()
            .describe("Write the output here (relative to the working directory)"),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      async (a) => {
        let reservation: string | null = null;
        try {
          const ceiling = parseUsdg(a.max_usdg);
          if (ceiling > d.config.maxJobBase) {
            return fail(
              "MAX_JOB_USDG_EXCEEDED",
              `max_usdg ${a.max_usdg} is above MAX_JOB_USDG ${formatUsdg(d.config.maxJobBase)}.`,
            );
          }
          const input = await loadInput(a);
          const created = await d.client.run({
            templateId: a.template_id,
            model: a.model,
            params: a.params ?? {},
            input,
            maxUsdg: a.max_usdg,
            maxSeconds: a.max_seconds,
            // Reserve the full ceiling before anything is signed; throws if the daily cap would be exceeded.
            onAuthorize: async ({ ceilingBase }) => {
              reservation = await d.ledger.reserve(ceilingBase, d.config.dailyCapBase);
            },
          });
          await d.ledger.attach(reservation!, created.job_id);
          d.log.info(`run_job ${created.job_id} submitted (ceiling ${a.max_usdg} USDG)`);
          if (!a.wait)
            return ok({ ...created, access_token: undefined, note: "Call get_job_result with this job_id." });

          const job = await d.client.waitForJob(created.job_id, {
            accessToken: created.access_token,
            timeoutMs: a.wait_timeout_sec * 1000,
          });
          await correctLedger(job);
          return ok({ ...summarize(job), output: await deliverOutput(job, a.save_to) });
        } catch (e) {
          // Signed but rejected by the API: nothing will be settled, so release the reservation.
          if (reservation && e instanceof ExecPodApiError) await d.ledger.settle({ id: reservation }, 0n);
          return toolError(e);
        }
      },
    );
  }

  server.registerTool(
    "get_job_result",
    {
      title: "Get a job's status and result",
      description:
        "Status, cost, hashes and payment/receipt transactions for a job. The output is returned (or written to save_to) when this wallet is the requester.",
      inputSchema: {
        job_id: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
        save_to: z.string().optional().describe("Write the output here (relative to the working directory)"),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (a) => {
      try {
        const job = await d.client.getJob(a.job_id);
        await correctLedger(job);
        return ok({ ...summarize(job), output: await deliverOutput(job, a.save_to) });
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "verify_receipt",
    {
      title: "Verify a job receipt on chain",
      description:
        "Compares the API's job record with the on-chain ExecPodReceiptRegistry (unaudited, zero-custody) and the USDG payment transfer; recomputes the output hash when the output is readable.",
      inputSchema: { job_id: z.string().regex(/^0x[0-9a-fA-F]{64}$/) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (a) => {
      try {
        return ok(await d.client.verifyReceipt(a.job_id));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  return server;
}
