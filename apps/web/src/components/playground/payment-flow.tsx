"use client";

import { formatUsdg, parseUsdg } from "@execpod/shared/money";
import type { JobResponse } from "@execpod/shared/schemas/api";
import { explorerUrl } from "@/lib/env";
import { elapsed, formatInt, padUsdg, shortHex } from "@/lib/format";
import { CheckIcon, CrossIcon, ExternalIcon } from "../ui/icons";
import type { Flow, Phase, Rate } from "./use-paid-run";

type State = "todo" | "active" | "done" | "failed";
interface Step {
  label: string;
  state: State;
  meta: string;
  /** Transaction behind this step, once there is one. */
  tx?: string | null;
}

const SPOKEN: Record<State, string> = {
  todo: "not started",
  active: "in progress",
  done: "done",
  failed: "failed",
};
const DOT: Record<State, string> = {
  todo: "border-line bg-surface text-faint",
  active: "border-green bg-green-wash text-green-ink",
  done: "border-green bg-green text-ink",
  failed: "border-amber bg-amber text-surface",
};

const jobOf = (f: Flow) => (f.kind === "running" || f.kind === "success" ? f.job : null);
export const hasRun = (job: JobResponse | null) =>
  Boolean(job && ["completed", "failed", "timeout"].includes(job.status));

function stepsOf(phase: Phase, f: Flow, maxUsdg: string, now: number): Step[] {
  const job = jobOf(f);
  const approving = f.kind === "tx" && f.what === "approve";
  const needsApproval = phase === "needs_allowance" || approving;
  const allowed =
    !["disconnected", "wrong_network", "unsupported_wallet", "needs_allowance"].includes(phase) && !approving;
  const signed = f.kind === "running" || f.kind === "success";
  const ran = hasRun(job);
  const jobFailed = job?.status === "failed";
  const waiting = f.kind === "running" && (job?.status ?? "queued") === "queued";
  const timer =
    f.kind !== "running"
      ? ""
      : f.runningAt === null
        ? `waited ${elapsed(now - f.queuedAt)}`
        : `running · ${elapsed(now - f.runningAt)}`;
  const pay = job?.settlement_status;
  const receipt = job?.receipt_status;

  return [
    {
      label: "Check allowance",
      state: allowed ? "done" : needsApproval ? "active" : "todo",
      meta: allowed ? "Permit2" : needsApproval ? "approval needed" : "",
    },
    {
      label: "Sign USDG cap",
      state: signed ? "done" : phase === "pending_signature" ? "active" : "todo",
      meta: signed || phase === "pending_signature" ? `upto ${maxUsdg}` : "",
    },
    {
      label: waiting
        ? "Waiting for a free GPU (not billed)"
        : jobFailed
          ? "Job did not finish"
          : "Running on a Runpod GPU",
      state: jobFailed ? "failed" : ran ? "done" : signed ? "active" : "todo",
      meta: !ran ? timer : job?.duration_ms != null ? `${formatInt(job.duration_ms)} ms billed` : "",
    },
    {
      label: pay === "not_charged" ? "Nothing charged" : "Pay in USDG",
      state:
        !ran || !pay ? "todo" : pay === "pending" ? "active" : pay === "settle_failed" ? "failed" : "done",
      meta: !ran
        ? ""
        : pay === "pending"
          ? "settling"
          : pay === "settle_failed"
            ? "payment failed"
            : pay === "settled"
              ? "settled"
              : "",
      tx: pay === "settled" ? job?.payment_tx : null,
    },
    {
      label: "Receipt on-chain",
      state:
        receipt === "recorded"
          ? "done"
          : ran && pay === "settled" && receipt === "pending"
            ? "active"
            : "todo",
      meta:
        receipt === "recorded"
          ? "recorded"
          : pay === "settled" && receipt === "pending"
            ? "recording"
            : receipt === "not_applicable"
              ? "not needed"
              : "",
      tx: receipt === "recorded" ? job?.receipt_tx : null,
    },
  ];
}

/** The paid flow as a rail: the line fills down to the step the job has reached. */
export function PaymentSteps({
  phase,
  flow,
  maxUsdg,
  now,
}: {
  phase: Phase;
  flow: Flow;
  maxUsdg: string;
  now: number;
}) {
  const steps = stepsOf(phase, flow, maxUsdg, now);
  return (
    <ol className="m-0 mb-5 flex list-none flex-col p-0" aria-label="Paid flow">
      {steps.map((s, i) => {
        const next = steps[i + 1];
        const url = s.tx ? explorerUrl("tx", s.tx) : null;
        // Several steps can finish between two polls: the delay lets them play one after another.
        const delay = { transitionDelay: s.state === "todo" ? "0ms" : `${i * 90}ms` };
        return (
          <li
            key={i}
            className="relative flex items-start gap-3.5 pb-4 last:pb-0"
            aria-current={s.state === "active" ? "step" : undefined}
          >
            {next ? (
              <span aria-hidden="true" className="absolute top-6 bottom-0 left-[11px] w-0.5 bg-line">
                <span
                  className={`block size-full origin-top bg-green transition-transform duration-500 ${
                    s.state === "done" && next.state !== "todo" ? "scale-y-100" : "scale-y-0"
                  }`}
                  style={delay}
                />
              </span>
            ) : null}
            <span
              aria-hidden="true"
              className={`mono relative flex size-6 flex-none items-center justify-center rounded-full border text-xs transition-colors duration-300 ${DOT[s.state]}`}
              style={delay}
            >
              {s.state === "active" ? (
                <span className="absolute -inset-px animate-halo rounded-full border border-green" />
              ) : null}
              {s.state === "done" ? <CheckIcon /> : s.state === "failed" ? <CrossIcon /> : i + 1}
            </span>
            <span className="flex min-w-0 flex-1 justify-between gap-3 pt-0.5">
              <span className={`text-[15px] ${s.state === "todo" ? "text-muted" : "text-ink"}`}>
                {s.label}
                <span className="sr-only"> ({SPOKEN[s.state]})</span>
              </span>
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mono inline-flex flex-none items-center gap-1 text-xs text-green-ink"
                >
                  {shortHex(s.tx!)} <ExternalIcon size={12} />
                  <span className="sr-only">(opens Blockscout)</span>
                </a>
              ) : (
                <span className="mono text-xs text-muted">{s.meta}</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Base units so far: the flat fee plus started GPU time, never above the signed cap. */
export function costSoFar(ms: number, rate: Rate, cap: bigint): bigint {
  const cost = (BigInt(Math.max(0, Math.round(ms))) * rate.perSec + 999n) / 1000n + rate.fee;
  return cost < cap ? cost : cap;
}

/**
 * The cost while the job runs, then the amount really charged. The running figure is this browser's
 * estimate, and it is labelled so: the worker's own clock sets the bill.
 */
export function CostMeter({ flow, now }: { flow: Flow; now: number }) {
  if (flow.kind !== "running" && flow.kind !== "success") return null;
  const job = flow.job;
  const pay = job?.settlement_status;
  const final = hasRun(job) && job?.cost_usdg != null && (pay === "settled" || pay === "not_charged");
  const recorded = job?.receipt_status === "recorded";
  if (flow.kind === "success" && !final) return null; // The payment failed: there is no amount to show.

  const cap = parseUsdg(flow.maxUsdg);
  const started = flow.kind === "running" ? flow.runningAt : null;
  // Failed jobs are free, and once the worker has reported its time the figure stops moving.
  const cost = final
    ? parseUsdg(job.cost_usdg!)
    : flow.kind === "running" && started !== null && job?.status !== "failed"
      ? costSoFar(job?.duration_ms ?? now - started, flow.rate, cap)
      : 0n;
  const pct = cap > 0n ? Math.min(100, Number((cost * 10_000n) / cap) / 100) : 0;
  const label = final ? (pay === "settled" ? "Charged" : "Not charged") : "Cost so far (estimate)";

  return (
    <div
      data-testid="cost-meter"
      className={`relative mb-4 overflow-hidden rounded-md border px-4 py-3.5 transition-colors duration-500 ${
        recorded ? "border-green-line bg-green-tint" : "border-line bg-page"
      }`}
    >
      <div className="lbl mb-1">{label}</div>
      <div className="flex items-baseline gap-2">
        <span className="mono text-[28px] leading-tight tracking-[-0.02em]">
          {final || started === null ? null : <span className="mr-1.5 text-lg text-muted">≈</span>}
          {padUsdg(formatUsdg(cost), 6)}
        </span>
        <span className="mono text-sm text-muted">USDG</span>
      </div>
      <div className="mt-2.5 mb-1.5 h-1.5 overflow-hidden rounded bg-wash">
        <div
          className="h-full origin-left rounded bg-green transition-transform duration-200 ease-linear"
          style={{ transform: `scaleX(${pct / 100})` }}
        />
      </div>
      <div className="mono flex justify-between gap-3 text-xs text-muted">
        <span>
          {final
            ? pay === "settled"
              ? `${pct.toFixed(1)}% of cap`
              : "you pay nothing"
            : started === null
              ? "waiting is free"
              : `includes ${formatUsdg(flow.kind === "running" ? flow.rate.fee : 0n)} flat fee`}
        </span>
        <span>cap {flow.maxUsdg}</span>
      </div>
      {recorded ? (
        <span
          data-testid="receipt-stamp"
          className="mono absolute top-3.5 right-3.5 flex rotate-[-7deg] animate-stamp items-center gap-1.5 rounded-md border-2 border-green-ink px-2 py-1 text-[11px] font-medium tracking-[0.08em] text-green-ink uppercase"
        >
          <CheckIcon size={12} /> On-chain
        </span>
      ) : null}
    </div>
  );
}
