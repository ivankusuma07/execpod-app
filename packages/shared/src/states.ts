/** Section 6.4 internal job state machine. */
export const JOB_STATES = [
  "awaiting_payment",
  "payment_verified",
  "queued",
  "running",
  "completed",
  "timeout",
  "failed_infra",
  "failed_user",
  "settling",
  "settled",
  "settle_failed",
  "not_charged",
  "receipt_recorded",
  "receipt_failed",
] as const;
export type JobState = (typeof JOB_STATES)[number];

export const TRANSITIONS: Readonly<Record<JobState, readonly JobState[]>> = {
  awaiting_payment: ["payment_verified"],
  payment_verified: ["queued", "failed_infra"],
  queued: ["running", "failed_infra"],
  running: ["completed", "timeout", "failed_infra", "failed_user"],
  completed: ["settling"],
  timeout: ["settling"],
  failed_infra: ["settling"],
  failed_user: ["settling"],
  settling: ["settled", "settle_failed", "not_charged"],
  settle_failed: ["settling"],
  settled: ["receipt_recorded", "receipt_failed"],
  receipt_failed: ["receipt_recorded"],
  not_charged: [],
  receipt_recorded: [],
};

export function canTransition(from: JobState, to: JobState): boolean {
  return TRANSITIONS[from].includes(to);
}

export type PublicStatus = "queued" | "running" | "completed" | "failed" | "timeout";
export type SettlementStatus = "pending" | "settled" | "settle_failed" | "not_charged";
export type ReceiptStatus = "pending" | "recorded" | "failed" | "not_applicable";

/**
 * The worker's exit status is kept separately from the state once the job moves past it
 * (settling → settled …), so the public status is derived from both.
 */
export function publicStatus(state: JobState, exit: ExitLike | null): PublicStatus {
  if (state === "awaiting_payment" || state === "payment_verified" || state === "queued") return "queued";
  if (state === "running") return "running";
  const e = exit ?? (isExit(state) ? state : null);
  if (e === "completed") return "completed";
  if (e === "timeout") return "timeout";
  return "failed";
}

type ExitLike = "completed" | "timeout" | "failed_infra" | "failed_user";
const isExit = (s: JobState): s is ExitLike =>
  s === "completed" || s === "timeout" || s === "failed_infra" || s === "failed_user";

export function settlementStatus(state: JobState): SettlementStatus {
  if (state === "settled" || state === "receipt_recorded" || state === "receipt_failed") return "settled";
  if (state === "settle_failed") return "settle_failed";
  if (state === "not_charged") return "not_charged";
  return "pending";
}

export function receiptStatus(state: JobState): ReceiptStatus {
  if (state === "receipt_recorded") return "recorded";
  if (state === "receipt_failed") return "failed";
  if (state === "not_charged") return "not_applicable";
  return "pending";
}
