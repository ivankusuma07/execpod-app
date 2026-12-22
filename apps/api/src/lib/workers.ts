import { FunctionTimeoutError, ModalClient, TimeoutError } from "modal";
import { TEMPLATES, type TemplateId } from "@execpod/shared";

export type CallOutcome =
  | { kind: "done"; result: unknown }
  | { kind: "pending" }
  | { kind: "error"; error: string; retryable: boolean };

/** Thin seam over Modal so the orchestrator can be tested without GPUs. */
export interface WorkerClient {
  spawn(templateId: TemplateId, job: Record<string, unknown>): Promise<string>;
  poll(callId: string, waitMs: number): Promise<CallOutcome>;
  cancel(callId: string): Promise<void>;
  readOutput(jobId: string, filename: string): Promise<Uint8Array>;
  deleteOutput(jobId: string): Promise<void>;
}

const OUTPUTS_APP = "execpod-outputs";

export function modalWorkers(opts: {
  tokenId?: string;
  tokenSecret?: string;
  environment: string;
}): WorkerClient {
  const client = new ModalClient({
    ...(opts.tokenId ? { tokenId: opts.tokenId } : {}),
    ...(opts.tokenSecret ? { tokenSecret: opts.tokenSecret } : {}),
    environment: opts.environment,
  });
  const fnCache = new Map<string, Awaited<ReturnType<typeof client.functions.fromName>>>();
  async function fn(app: string, name: string) {
    const key = `${app}/${name}`;
    let f = fnCache.get(key);
    if (!f) {
      f = await client.functions.fromName(app, name);
      fnCache.set(key, f);
    }
    return f;
  }
  return {
    async spawn(templateId, job) {
      const t = TEMPLATES[templateId];
      const call = await (await fn(t.modal_app, t.modal_function)).spawn([job]);
      return call.functionCallId;
    },
    async poll(callId, waitMs) {
      const call = await client.functionCalls.fromId(callId);
      try {
        return { kind: "done", result: await call.get({ timeoutMs: waitMs }) };
      } catch (e) {
        // FunctionTimeoutError = Modal hard kill at the template cap: an infra failure ($0).
        if (e instanceof FunctionTimeoutError)
          return { kind: "error", error: "FunctionTimeoutError", retryable: false };
        // TimeoutError = our own wait elapsed; the call is still running.
        if (e instanceof TimeoutError) return { kind: "pending" };
        return { kind: "error", error: (e as Error).name || "Error", retryable: false };
      }
    },
    async cancel(callId) {
      const call = await client.functionCalls.fromId(callId);
      await call.cancel({ terminateContainers: true }).catch(() => undefined);
    },
    async readOutput(jobId, filename) {
      const r = await (await fn(OUTPUTS_APP, "read_output")).remote([jobId, filename]);
      return r instanceof Uint8Array ? r : new Uint8Array(r as ArrayBuffer);
    },
    async deleteOutput(jobId) {
      await (await fn(OUTPUTS_APP, "delete_output")).remote([jobId]);
    },
  };
}
