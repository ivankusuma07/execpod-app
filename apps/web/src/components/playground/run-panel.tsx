"use client";

import { formatUsdg } from "@execpod/shared/money";
import Link from "next/link";
import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import { elapsed, formatInt, localTime } from "@/lib/format";
import { Button } from "../ui/button";
import { Frame } from "../ui/frame";
import { CheckIcon, ExternalIcon } from "../ui/icons";
import { Pill } from "../ui/pill";
import { SMART_ACCOUNT_MESSAGE, type Phase, type usePaidRun } from "./use-paid-run";

type Flow = ReturnType<typeof usePaidRun>["flow"];
type Tone = "neutral" | "amber" | "red";

/** Longer than a normal cold start, so the user hears that this one is slow. */
const LONG_WAIT_MS = 90_000;

export function RunPanel(p: {
  phase: Phase;
  flow: Flow;
  maxUsdg: string;
  balance: bigint | undefined;
  readError?: boolean;
  canRun: boolean;
  switching: boolean;
  onConnect: () => void;
  onSwitch: () => void;
  onApprove: () => void;
  onFaucet: () => void;
  onRun: () => void;
  onReset: () => void;
}) {
  const f = p.flow;
  const job = f.kind === "running" || f.kind === "success" ? f.job : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (f.kind !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [f.kind]);

  const approving = f.kind === "tx" && f.what === "approve";
  const allowanceDone =
    !["disconnected", "wrong_network", "unsupported_wallet", "needs_allowance"].includes(p.phase) &&
    !approving;
  const signed = f.kind === "running" || f.kind === "success";
  const ran = f.kind === "success" || Boolean(job && ["completed", "failed", "timeout"].includes(job.status));
  const settled = f.kind === "success";
  const waiting = f.kind === "running" && (job?.status ?? "queued") === "queued";
  const waitedMs = f.kind === "running" ? (f.runningAt ?? now) - f.queuedAt : 0;
  const timer =
    f.kind !== "running"
      ? ""
      : f.runningAt === null
        ? `waited ${elapsed(waitedMs)}`
        : `running · ${elapsed(now - f.runningAt)}`;

  type St = "todo" | "active" | "done";
  const steps: { label: string; st: St; meta: string }[] = [
    {
      label: "Check allowance",
      st: allowanceDone ? "done" : p.phase === "needs_allowance" || approving ? "active" : "todo",
      meta: allowanceDone ? "Permit2" : p.phase === "needs_allowance" || approving ? "approval needed" : "",
    },
    {
      label: "Sign USDG cap",
      st: signed ? "done" : p.phase === "pending_signature" ? "active" : "todo",
      meta: signed || p.phase === "pending_signature" ? `upto ${p.maxUsdg}` : "",
    },
    {
      label: waiting ? "Waiting for a free GPU (not billed)" : "Running on a Runpod GPU",
      st: ran ? "done" : f.kind === "running" ? "active" : "todo",
      meta: ran && job?.duration_ms != null ? `${formatInt(job.duration_ms)} ms billed` : timer,
    },
    {
      label: "Settled + receipt",
      st: settled ? "done" : ran ? "active" : "todo",
      meta:
        settled && job
          ? job.receipt_status === "recorded"
            ? "receipt recorded"
            : job.settlement_status === "not_charged"
              ? "not charged"
              : job.receipt_status
          : ran && job
            ? job.settlement_status
            : "",
    },
  ];

  const usdg = p.balance !== undefined ? formatUsdg(p.balance) : null;
  const notice = ((): { tone: Tone; text: string } | null => {
    switch (p.phase) {
      case "disconnected":
        return {
          tone: "neutral",
          text: "Connect a wallet to run a paid job. Quotes and snippets work without one.",
        };
      case "wrong_network":
        return {
          tone: "amber",
          text: `Your wallet is on another network. Switch to ${env.chainName} (${env.chainId}).`,
        };
      case "unsupported_wallet":
        return { tone: "amber", text: SMART_ACCOUNT_MESSAGE };
      case "needs_allowance":
        return {
          tone: "amber",
          text: "One-time step: approve USDG for Permit2. This costs a little ETH gas; job payments do not.",
        };
      case "insufficient_usdg":
        return {
          tone: "amber",
          text: `Balance ${usdg ?? "?"} USDG is below the ${p.maxUsdg} cap.${env.isTestnet ? " Claim free test USDG (MockUSDG, no value) below." : ""}`,
        };
      case "ready":
        if (p.readError)
          return {
            tone: "amber",
            text: `Could not read your USDG balance or Permit2 allowance from the ${env.chainName} RPC. The API re-checks both before anything is charged.`,
          };
        return usdg
          ? { tone: "neutral", text: `Balance ${usdg} USDG. You never pay more than the cap.` }
          : null;
      case "pending_signature":
        return {
          tone: "neutral",
          text: "Confirm in your wallet: a Permit2 authorization for at most the cap. Nothing moves yet.",
        };
      case "pending_tx":
        return {
          tone: "neutral",
          text: approving
            ? "Approving USDG for Permit2: confirm in your wallet, then wait for the block."
            : "Claiming test USDG…",
        };
      case "running":
        // No ticking numbers here: this is a live region, so every change is read out.
        if (waiting)
          return {
            tone: "neutral",
            text: [
              waitedMs > LONG_WAIT_MS
                ? "Still waiting: getting a GPU from Runpod is taking longer than usual. It can take several minutes."
                : "Your job is in line for a GPU.",
              "Waiting is free.",
              job?.cancels_at
                ? `If the job has not finished by ${localTime(job.cancels_at)}, it is cancelled and you pay nothing.`
                : "",
            ]
              .filter(Boolean)
              .join(" "),
          };
        return {
          tone: "neutral",
          text:
            job?.settlement_status === "settled"
              ? "Payment settled. Recording the receipt on chain…"
              : ran
                ? "The job has finished. Settling the payment…"
                : "The job is running on a GPU. Settlement happens when it finishes.",
        };
      case "error":
        return f.kind === "error"
          ? { tone: "red", text: `${f.code === "USER_REJECTED" ? "" : `${f.code}: `}${f.message}` }
          : null;
      default:
        return null;
    }
  })();

  const button = (() => {
    switch (p.phase) {
      case "disconnected":
        return (
          <Button onClick={p.onConnect} className="w-full">
            Connect wallet
          </Button>
        );
      case "wrong_network":
        return (
          <Button onClick={p.onSwitch} disabled={p.switching} className="w-full">
            {p.switching ? "Switching…" : `Switch to ${env.chainName}`}
          </Button>
        );
      case "unsupported_wallet":
        return (
          <Button disabled className="w-full">
            Use another wallet address
          </Button>
        );
      case "needs_allowance":
        return (
          <Button onClick={p.onApprove} className="w-full">
            Approve USDG for Permit2
          </Button>
        );
      case "insufficient_usdg":
        return env.isTestnet ? (
          <Button onClick={p.onFaucet} className="w-full">
            Get 100 test USDG
          </Button>
        ) : (
          <Button disabled className="w-full">
            Insufficient USDG
          </Button>
        );
      case "pending_signature":
        return (
          <Button disabled className="w-full">
            Waiting for signature…
          </Button>
        );
      case "pending_tx":
        return (
          <Button disabled className="w-full">
            Waiting for transaction…
          </Button>
        );
      case "running":
        return (
          <Button disabled className="w-full">
            {job?.settlement_status === "settled"
              ? "Recording receipt…"
              : ran
                ? "Settling…"
                : waiting
                  ? "Waiting for a GPU…"
                  : "Running…"}
          </Button>
        );
      case "success":
      case "error":
        return (
          <Button onClick={p.onReset} variant="ghost" className="w-full">
            {p.phase === "success" ? "Run again" : "Dismiss"}
          </Button>
        );
      default:
        return (
          <Button onClick={p.onRun} disabled={!p.canRun} className="w-full">
            Run paid job
          </Button>
        );
    }
  })();

  return (
    <Frame className="p-6" data-testid="run-panel" data-phase={p.phase}>
      <div className="mb-4.5 flex items-center justify-between gap-3">
        <h2 className="m-0 text-base font-semibold">Run paid job</h2>
        <span className="lbl">Step 2 of 2</span>
      </div>
      <ol className="m-0 mb-5 flex list-none flex-col p-0" aria-label="Paid flow">
        {steps.map((s, i) => (
          <li
            key={s.label}
            className="flex items-start gap-3.5 pb-3.5"
            aria-current={s.st === "active" ? "step" : undefined}
          >
            <span
              aria-hidden="true"
              className={`mono flex size-6 flex-none items-center justify-center rounded-full border text-xs ${
                s.st === "done"
                  ? "border-green bg-green text-ink"
                  : s.st === "active"
                    ? "border-green bg-green-wash text-green-ink"
                    : "border-line bg-surface text-faint"
              }`}
            >
              {s.st === "done" ? <CheckIcon /> : i + 1}
            </span>
            <span className="flex min-w-0 flex-1 justify-between gap-3 pt-0.5">
              <span className={`text-[15px] ${s.st === "todo" ? "text-muted" : "text-ink"}`}>
                {s.label}
                <span className="sr-only">
                  {" "}
                  ({s.st === "done" ? "done" : s.st === "active" ? "in progress" : "not started"})
                </span>
              </span>
              <span className="mono text-xs text-muted">{s.meta}</span>
            </span>
          </li>
        ))}
      </ol>
      {notice ? (
        <p
          role={notice.tone === "red" ? "alert" : "status"}
          data-testid="run-notice"
          className={`m-0 mb-4 rounded-md border px-3.5 py-2.5 text-[13px] leading-normal ${
            notice.tone === "amber"
              ? "border-amber-line bg-amber-wash text-amber"
              : notice.tone === "red"
                ? "border-red-line bg-red-wash text-red"
                : "border-line bg-page text-muted"
          }`}
        >
          {notice.text}
          {f.kind === "error" && f.jobId ? (
            <>
              {" "}
              <a
                href={`/receipts/${f.jobId}`}
                className="inline-flex items-center gap-1 text-green-ink underline underline-offset-2"
              >
                Job page <ExternalIcon />
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      {button}
      <div className="mono mt-2.5 text-center text-xs text-muted">
        Signs up to {p.maxUsdg} USDG on {env.chainName}
        {env.isTestnet ? (
          <>
            {" "}
            · <Pill className="!px-1.5 !py-0">testnet</Pill>
          </>
        ) : null}
      </div>
      <p className="mt-1.5 mb-0 text-center text-xs text-muted">
        By running a job you agree to the{" "}
        <Link href="/terms" className="text-muted underline underline-offset-2">
          terms
        </Link>
        .
      </p>
    </Frame>
  );
}
