import { getAddress, isHex, verifyMessage, type Hex } from "viem";
import {
  formatUsdg,
  publicStatus,
  receiptStatus,
  settlementStatus,
  type JobResponse,
  type JobState,
  type TemplateId,
} from "@execpod/shared";
import type { JobRow } from "../db/schema.js";
import { accessTokenHash, hmacEqual } from "../lib/crypto.js";
import type { Storage } from "../lib/storage.js";
import { giveUpAtSec } from "./orchestrator.js";

export const OUTPUT_URL_TTL_SEC = 24 * 3600;
const SIGNATURE_WINDOW_SEC = 300;

export const outputAccessMessage = (jobId: string, timestamp: number) =>
  `ExecPod output access ${jobId} ${timestamp}`;

/** Section 8.1: access token from the 202, or an EIP-191 signature by the requester (5 min). */
export async function canReadOutput(
  job: JobRow,
  h: { authorization?: string; signature?: string; timestamp?: string },
  nowSec: number,
): Promise<boolean> {
  if (h.authorization?.startsWith("Bearer ")) {
    return hmacEqual(accessTokenHash(h.authorization.slice(7)), job.accessTokenHash);
  }
  if (h.signature && h.timestamp && isHex(h.signature)) {
    const ts = Number(h.timestamp);
    if (!Number.isInteger(ts) || Math.abs(nowSec - ts) > SIGNATURE_WINDOW_SEC) return false;
    try {
      return await verifyMessage({
        address: getAddress(job.requester),
        message: outputAccessMessage(job.jobId, ts),
        signature: h.signature as Hex,
      });
    } catch {
      return false;
    }
  }
  return false;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export async function jobView(
  job: JobRow,
  opts: { includeOutput: boolean; storage: Storage },
): Promise<JobResponse> {
  const state = job.state as JobState;
  const exit = (job.exitStatus ?? null) as Parameters<typeof publicStatus>[1];
  const settled = settlementStatus(state) === "settled";
  const view: JobResponse = {
    job_id: job.jobId,
    template_id: job.templateId as TemplateId,
    template_version: job.templateVersion,
    model: job.model,
    requester: getAddress(job.requester),
    status: publicStatus(state, exit),
    settlement_status: settlementStatus(state),
    receipt_status: receiptStatus(state),
    gpu_type: job.gpuType as JobResponse["gpu_type"],
    duration_sec: job.durationMs === null ? null : job.durationMs / 1000,
    duration_ms: job.durationMs,
    load_ms: job.loadMs,
    run_ms: job.runMs,
    cost_usdg: job.costBase === null ? null : formatUsdg(job.costBase),
    cost_base_units: job.costBase === null ? null : job.costBase.toString(),
    job_fee_usdg: formatUsdg(job.minJobFeeBase),
    max_usdg: formatUsdg(job.maxUsdgBase),
    input_hash: job.inputHash,
    output_hash: job.outputHash,
    payment_tx: job.paymentTx,
    receipt_tx: job.receiptTx,
    metrics: job.metrics ?? null,
    error: job.errorCode ? { code: job.errorCode, message: job.errorMessage ?? job.errorCode } : null,
    created_at: job.createdAt.toISOString(),
    started_at: iso(job.startedAt),
    finished_at: iso(job.finishedAt),
    cancels_at:
      state === "queued" || state === "running"
        ? new Date(giveUpAtSec(job.permit2Deadline) * 1000).toISOString()
        : null,
  };
  // Output is released only after settlement succeeded (Section 6.3), and only to the requester.
  if (opts.includeOutput && settled && job.outputRef) {
    view.output_url = await opts.storage.presignGet(
      job.outputRef,
      OUTPUT_URL_TTL_SEC,
      job.outputFilename ?? undefined,
    );
  }
  return view;
}
