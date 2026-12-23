import { sql } from "drizzle-orm";
import { base64ToBytes, bytesToBase64 } from "./bytes.js";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { getAddress, type Hex } from "viem";
import {
  chargeForOutcome,
  gpuTypeBytes32,
  hashBytes,
  RECEIPT_STATUS,
  templateIdHash,
  TEMPLATES,
  workerResultSchema,
  type ExitStatus,
  type TemplateId,
  type WorkerResult,
} from "@execpod/shared";
import type { Db } from "../db/client.js";
import { dailySpend, type JobRow } from "../db/schema.js";
import type { FacilitatorClient } from "../lib/facilitator.js";
import type { Relayer } from "../lib/relayer.js";
import type { Storage } from "../lib/storage.js";
import type { WorkerClient } from "../lib/workers.js";
import { JobRepo, TransitionError } from "./jobs.js";

export interface Logger {
  info(o: object, m?: string): void;
  warn(o: object, m?: string): void;
  error(o: object, m?: string): void;
}

export interface OrchestratorDeps {
  db: Db;
  repo: JobRepo;
  workers: WorkerClient;
  storage: Storage;
  facilitator: FacilitatorClient;
  relayer: Relayer | null;
  log: Logger;
  now?: () => number;
  /** Max time of one worker poll; keeps loops responsive. */
  pollWaitMs?: number;
}

export const MAX_SETTLE_ATTEMPTS = 3;
/** Settlement must land this long before the Permit2 deadline. */
const SETTLE_MARGIN_SEC = 180;
/** Unix time at which an unfinished job is cancelled and not charged. */
export const giveUpAtSec = (permit2Deadline: bigint) => Number(permit2Deadline) - SETTLE_MARGIN_SEC;
const OUTPUT_KEY = (jobId: string, filename: string) => `outputs/${jobId}/${filename}`;
/** Where a worker PUTs an output too large to return inline; copied to OUTPUT_KEY then deleted. */
const UPLOAD_KEY = (jobId: string) => `outputs/${jobId}/worker-upload`;
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
/** Runpod caps a /run body at 10 MB; base64 inflates by 4/3, so inline only inputs up to 6 MiB. */
const INLINE_INPUT_LIMIT = 6 * 1024 * 1024;
const MIN_URL_TTL_SEC = 15 * 60;
const MAX_URL_TTL_SEC = 7 * 24 * 3600;

const backoff = (attempt: number, baseSec = 15) => new Date(Date.now() + baseSec * 1000 * 2 ** attempt);

/**
 * Drives every job through the Section 6.4 state machine. Each step is idempotent and re-reads
 * the job, so a restart (or the periodic sweep) can resume any job from its persisted state.
 */
export class Orchestrator {
  private readonly inflight = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(private readonly d: OrchestratorDeps) {
    this.now = d.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** Start the background sweep that also performs boot recovery. */
  start(intervalMs = 5_000): void {
    const tick = () => void this.sweep().catch((e) => this.d.log.error({ err: String(e) }, "sweep failed"));
    tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
    for (const job of await this.d.repo.pending()) this.kick(job.jobId);
  }

  /** Process a job in the background unless it is already being processed. */
  kick(jobId: Hex): void {
    if (this.inflight.has(jobId)) return;
    this.inflight.add(jobId);
    void this.drive(jobId)
      .catch((e) => this.d.log.error({ jobId, err: String(e) }, "job step failed"))
      .finally(() => this.inflight.delete(jobId));
  }

  /** Run steps until the job is terminal or waiting for a retry time. Exposed for tests. */
  async drive(jobId: Hex, maxSteps = 50): Promise<JobRow | null> {
    let job = await this.d.repo.get(jobId);
    for (let i = 0; job && i < maxSteps; i++) {
      if (job.nextAttemptAt && job.nextAttemptAt.getTime() > Date.now()) return job;
      const next = await this.step(job).catch((e) => {
        if (e instanceof TransitionError) return this.d.repo.get(jobId); // raced; re-read
        throw e;
      });
      if (!next || next.state === job.state) return next;
      job = next;
    }
    return job;
  }

  async step(job: JobRow): Promise<JobRow | null> {
    switch (job.state) {
      case "payment_verified":
        return this.dispatch(job);
      case "queued":
      case "running":
        return this.poll(job);
      case "completed":
      case "timeout":
      case "failed_infra":
      case "failed_user":
        return this.d.repo.transition(job.jobId, job.state, "settling");
      case "settling":
        return this.settle(job);
      case "settle_failed":
        if (job.attempts >= MAX_SETTLE_ATTEMPTS) return job; // ops alert; manual runbook
        return this.d.repo.transition(job.jobId, "settle_failed", "settling");
      case "settled":
      case "receipt_failed":
        return this.recordReceipt(job);
      default:
        return job;
    }
  }

  // ---------------------------------------------------------------- dispatch
  private async dispatch(job: JobRow): Promise<JobRow> {
    const t = TEMPLATES[job.templateId as TemplateId];
    let callId: string;
    try {
      // Pre-signed URLs must outlive queueing and the run; settlement gives up at the Permit2 deadline.
      const ttl = Math.min(
        MAX_URL_TTL_SEC,
        Math.max(MIN_URL_TTL_SEC, Number(job.permit2Deadline) - this.now()),
      );
      const input = await this.d.storage.get(job.inputRef, t.max_input_bytes);
      const inline = input.length <= INLINE_INPUT_LIMIT;
      callId = await this.d.workers.spawn(job.templateId as TemplateId, {
        job_id: job.jobId,
        template_version: job.templateVersion,
        model: job.model,
        params: job.params,
        input_b64: inline ? bytesToBase64(input) : null,
        input_url: inline ? null : await this.d.storage.presignGet(job.inputRef, ttl),
        output_put_url: await this.d.storage.presignUpload(UPLOAD_KEY(job.jobId), ttl),
        timeout_sec: job.effectiveTimeoutSec,
      });
    } catch (e) {
      this.d.log.error({ jobId: job.jobId, err: String(e) }, "spawn failed");
      return this.infraFailure(job, "payment_verified", "SPAWN_FAILED");
    }
    return this.d.repo.transition(job.jobId, "payment_verified", "queued", { workerCallId: callId });
  }

  // ---------------------------------------------------------------- poll
  private async poll(job: JobRow): Promise<JobRow> {
    const state = job.state as "queued" | "running";
    // Give up early enough that settlement still lands before the Permit2 deadline.
    const remainingMs = (giveUpAtSec(job.permit2Deadline) - this.now()) * 1000;
    if (remainingMs <= 0) {
      await this.d.workers.cancel(job.workerCallId!);
      return this.infraFailure(job, state, "WORKER_DEADLINE_EXCEEDED");
    }
    const outcome = await this.d.workers.poll(
      job.workerCallId!,
      Math.min(remainingMs, this.d.pollWaitMs ?? 30_000),
      { untilStarted: state === "queued" },
    );
    if (outcome.kind === "pending") {
      // Stay "queued" (the sweep polls again) until a worker really has the job.
      return state === "queued" && outcome.started
        ? this.d.repo.transition(job.jobId, "queued", "running")
        : job;
    }
    if (outcome.kind === "error") return this.infraFailure(job, state, `WORKER_${outcome.error}`);

    const parsed = workerResultSchema.safeParse(outcome.result);
    if (!parsed.success) {
      this.d.log.error(
        { jobId: job.jobId, issues: parsed.error.issues.slice(0, 5) },
        "invalid worker result",
      );
      return this.infraFailure(job, state, "INVALID_WORKER_RESULT");
    }
    const r = parsed.data;
    if (r.job_id !== job.jobId || r.template_version !== job.templateVersion || r.gpu_type !== job.gpuType) {
      return this.infraFailure(job, state, "WORKER_RESULT_MISMATCH");
    }
    if (r.input_hash !== job.inputHash) return this.infraFailure(job, state, "INPUT_HASH_MISMATCH");
    return this.finish(job, state, r);
  }

  private async finish(job: JobRow, state: "queued" | "running", r: WorkerResult): Promise<JobRow> {
    const exit = r.exit_status as ExitStatus;
    let outputRef: string | null = null;
    if ((exit === "completed" || exit === "timeout") && r.output_hash) {
      try {
        const bytes = await this.loadOutput(job, r);
        if (hashBytes(bytes) !== r.output_hash) return this.infraFailure(job, state, "OUTPUT_HASH_MISMATCH");
        outputRef = OUTPUT_KEY(job.jobId, r.output_filename ?? "output.bin");
        await this.d.storage.put(outputRef, bytes, r.output_content_type ?? "application/octet-stream");
        if (r.output_uploaded) await this.d.storage.delete(UPLOAD_KEY(job.jobId)).catch(() => undefined);
      } catch (e) {
        this.d.log.error({ jobId: job.jobId, err: String(e) }, "output copy failed");
        return this.infraFailure(job, state, "OUTPUT_COPY_FAILED");
      }
    }
    const cost = chargeForOutcome(exit, {
      durationMs: r.duration_ms,
      pricePerSecBase: job.pricePerSecBase,
      ceilingBase: job.maxUsdgBase,
      minJobFeeBase: job.minJobFeeBase,
    });
    // Defense in depth: never settle above the signed ceiling (Section 15).
    if (cost > job.maxUsdgBase) throw new Error("cost exceeds ceiling");
    const via = state === "queued" ? await this.d.repo.transition(job.jobId, "queued", "running") : job;
    return this.d.repo.transition(
      via.jobId,
      "running",
      exit,
      {
        exitStatus: exit,
        errorCode: r.error_code,
        errorMessage: r.error_message,
        startedAt: new Date(r.started_at),
        finishedAt: new Date(r.finished_at),
        durationMs: r.duration_ms,
        loadMs: r.load_ms,
        runMs: r.run_ms,
        metrics: r.metrics,
        costBase: cost,
        outputRef,
        outputHash: outputRef ? (r.output_hash as Hex) : null,
        outputBytes: outputRef ? r.output_bytes : null,
        outputContentType: outputRef ? r.output_content_type : null,
        outputFilename: outputRef ? r.output_filename : null,
      },
      { exit, cost: cost.toString(), duration_ms: r.duration_ms },
    );
  }

  private async loadOutput(job: JobRow, r: WorkerResult): Promise<Uint8Array> {
    if (r.output_inline !== null) {
      return r.output_encoding === "base64"
        ? base64ToBytes(r.output_inline)
        : new TextEncoder().encode(r.output_inline);
    }
    if (!r.output_uploaded || !r.output_filename) throw new Error("output missing");
    return this.d.storage.get(UPLOAD_KEY(job.jobId), MAX_OUTPUT_BYTES);
  }

  private infraFailure(job: JobRow, from: "payment_verified" | "queued" | "running", code: string) {
    const f = from === "payment_verified" ? ("payment_verified" as const) : from;
    return this.d.repo.transition(
      job.jobId,
      f,
      "failed_infra",
      { exitStatus: "failed_infra", errorCode: code, costBase: 0n },
      { code },
    );
  }

  // ---------------------------------------------------------------- settle
  private async settle(job: JobRow): Promise<JobRow> {
    const cost = job.costBase ?? 0n;
    if (cost === 0n) {
      // Infra/user failures settle $0: no transaction, the authorization simply expires.
      return this.d.repo.transition(job.jobId, "settling", "not_charged", { paymentPayload: null });
    }
    if (cost > job.maxUsdgBase) throw new Error("cost exceeds ceiling"); // never reachable; asserted anyway
    const requirements = {
      ...(job.paymentRequirements as unknown as PaymentRequirements),
      amount: cost.toString(),
    };
    let res;
    try {
      res = await this.d.facilitator.settle(job.paymentPayload as unknown as PaymentPayload, requirements);
    } catch (e) {
      res = {
        success: false,
        errorReason: `facilitator_unreachable: ${String(e).slice(0, 120)}`,
        transaction: "",
      };
    }
    if (res.success && res.transaction) {
      const settled = await this.d.repo.transition(
        job.jobId,
        "settling",
        "settled",
        { paymentTx: res.transaction as Hex, paymentPayload: null, attempts: 0, nextAttemptAt: null },
        { tx: res.transaction, amount: cost.toString() },
      );
      await this.addSpend(job.requester, cost);
      return settled;
    }
    if (res.errorReason === "settlement_pending" && res.transaction) {
      // Broadcast but not confirmed: retry settle; the facilitator reconciles against the same tx.
      return (await this.d.repo.patch(job.jobId, "settling", { nextAttemptAt: backoff(0, 10) })) ?? job;
    }
    const attempts = job.attempts + 1;
    const level = attempts >= MAX_SETTLE_ATTEMPTS ? "error" : "warn";
    this.d.log[level]({ jobId: job.jobId, reason: res.errorReason, attempts }, "settle failed");
    return this.d.repo.transition(
      job.jobId,
      "settling",
      "settle_failed",
      { attempts, nextAttemptAt: backoff(attempts) },
      { reason: res.errorReason ?? null },
    );
  }

  private async addSpend(requester: Hex, amount: bigint): Promise<void> {
    const day = new Date().toISOString().slice(0, 10);
    await this.d.db
      .insert(dailySpend)
      .values({ requester, day, spentBase: amount })
      .onConflictDoUpdate({
        target: [dailySpend.requester, dailySpend.day],
        set: { spentBase: sql`${dailySpend.spentBase} + ${amount.toString()}::bigint` },
      });
  }

  // ---------------------------------------------------------------- receipt
  private async recordReceipt(job: JobRow): Promise<JobRow> {
    const state = job.state as "settled" | "receipt_failed";
    if (!this.d.relayer) return job; // registry not deployed yet; stays settled (receipt pending)
    const t = TEMPLATES[job.templateId as TemplateId];
    try {
      const { tx } = await this.d.relayer.record({
        jobId: job.jobId,
        requester: getAddress(job.requester),
        status: job.exitStatus === "timeout" ? RECEIPT_STATUS.Timeout : RECEIPT_STATUS.Completed,
        templateId: templateIdHash(`${t.template_id}@${t.version}`),
        inputHash: job.inputHash,
        outputHash: job.outputHash ?? (("0x" + "00".repeat(32)) as Hex),
        paymentTx: job.paymentTx!,
        durationMs: Math.max(1, job.durationMs ?? 1),
        costUsdg: job.costBase ?? 0n,
        gpuType: gpuTypeBytes32(job.gpuType),
      });
      return this.d.repo.transition(job.jobId, state, "receipt_recorded", {
        receiptTx: tx,
        attempts: 0,
        nextAttemptAt: null,
      });
    } catch (e) {
      const attempts = job.attempts + 1;
      this.d.log.warn({ jobId: job.jobId, err: String(e).slice(0, 200), attempts }, "receipt failed");
      const patch = { attempts, nextAttemptAt: backoff(Math.min(attempts, 5), 30) };
      return state === "settled"
        ? this.d.repo.transition(job.jobId, "settled", "receipt_failed", patch)
        : ((await this.d.repo.patch(job.jobId, "receipt_failed", patch)) ?? job);
    }
  }
}
