import type { TemplateId } from "@execpod/shared";

export type CallOutcome =
  | { kind: "done"; result: unknown }
  /** Not finished. `started` is true only once a worker is known to have picked the job up. */
  | { kind: "pending"; started: boolean }
  | { kind: "error"; error: string; retryable: boolean };

/** Thin seam over the GPU provider so the orchestrator can be tested without GPUs. */
export interface WorkerClient {
  /** Submit a job; returns an opaque call handle the other methods take. */
  spawn(templateId: TemplateId, job: Record<string, unknown>): Promise<string>;
  /** Wait up to `waitMs` for the call to finish or, with `untilStarted`, for a worker to pick it up. */
  poll(callId: string, waitMs: number, opts?: { untilStarted?: boolean }): Promise<CallOutcome>;
  cancel(callId: string): Promise<void>;
}

const RUNPOD_API = "https://api.runpod.ai/v2";
/** Endpoint-side hard kill: the template budget plus room for model load and the output upload. */
const EXECUTION_HEADROOM_SEC = 300;
const STATUS_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 15_000;
const ENDPOINT_ID_RE = /^[a-z0-9]{6,64}$/;
const JOB_ID_RE = /^[A-Za-z0-9-]{1,128}$/;

type RunpodStatus = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" | "FAILED" | "CANCELLED" | "TIMED_OUT";

export interface RunpodOptions {
  apiKey?: string;
  /** Queue endpoint id per template. */
  endpoints: Partial<Record<TemplateId, string>>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  apiBase?: string;
}

/** Call handle: "<endpoint_id>:<job_id>", so a call stays addressable after an endpoint change. */
const handle = (endpointId: string, jobId: string) => `${endpointId}:${jobId}`;
function parseHandle(callId: string): { endpointId: string; jobId: string } {
  const [endpointId, jobId, ...rest] = callId.split(":");
  if (rest.length || !endpointId || !jobId || !ENDPOINT_ID_RE.test(endpointId) || !JOB_ID_RE.test(jobId))
    throw new Error("invalid worker call id");
  return { endpointId, jobId };
}

/**
 * Runpod Serverless queue endpoints, one per template: POST /run, GET /status, POST /cancel.
 * The API key is sent only as a bearer header and never logged.
 */
export function runpodWorkers(o: RunpodOptions): WorkerClient {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = o.apiBase ?? RUNPOD_API;

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
    if (!o.apiKey) throw new Error("RUNPOD_API_KEY is not set");
    return f(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${o.apiKey}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  return {
    async spawn(templateId, job) {
      const endpointId = o.endpoints[templateId];
      if (!endpointId || !ENDPOINT_ID_RE.test(endpointId))
        throw new Error(`no Runpod endpoint configured for ${templateId}`);
      const timeoutSec = Number(job.timeout_sec);
      if (!Number.isInteger(timeoutSec) || timeoutSec <= 0) throw new Error("job.timeout_sec must be set");
      const res = await call("POST", `/${endpointId}/run`, {
        input: job,
        policy: { executionTimeout: (timeoutSec + EXECUTION_HEADROOM_SEC) * 1000 },
      });
      if (!res.ok) throw new Error(`Runpod /run returned HTTP ${res.status}`);
      const body = (await res.json()) as { id?: unknown };
      if (typeof body.id !== "string" || !JOB_ID_RE.test(body.id))
        throw new Error("Runpod /run returned no job id");
      return handle(endpointId, body.id);
    },

    async poll(callId, waitMs, opts = {}) {
      const { endpointId, jobId } = parseHandle(callId);
      const until = Date.now() + Math.max(0, waitMs);
      let started = false;
      for (;;) {
        let res: Response;
        try {
          res = await call("GET", `/${endpointId}/status/${jobId}`);
        } catch {
          // Network trouble is transient; the orchestrator's deadline bounds the wait.
          if (Date.now() >= until) return { kind: "pending", started };
          await sleep(STATUS_INTERVAL_MS);
          continue;
        }
        // 404: Runpod keeps async results for 30 minutes; a lost result is our failure ($0).
        if (res.status === 404) return { kind: "error", error: "NOT_FOUND", retryable: false };
        if (res.ok) {
          const st = (await res.json()) as { status?: RunpodStatus; output?: unknown };
          switch (st.status) {
            case "COMPLETED":
              return { kind: "done", result: st.output };
            case "FAILED":
            case "CANCELLED":
            case "TIMED_OUT":
              return { kind: "error", error: st.status, retryable: false };
            case "IN_PROGRESS":
              started = true;
              if (opts.untilStarted) return { kind: "pending", started };
              break;
            default:
              break; // IN_QUEUE: waiting for a GPU or for the container to boot; not billed
          }
        }
        if (Date.now() >= until) return { kind: "pending", started };
        await sleep(STATUS_INTERVAL_MS);
      }
    },

    async cancel(callId) {
      const { endpointId, jobId } = parseHandle(callId);
      await call("POST", `/${endpointId}/cancel/${jobId}`).catch(() => undefined);
    },
  };
}
