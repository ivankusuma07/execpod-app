"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Receipt } from "@/lib/api";
import { env, explorerUrl } from "@/lib/env";
import { shortHex } from "@/lib/format";
import { gpuSeconds } from "@/lib/receipt-share";
import { Button } from "../ui/button";
import { Frame } from "../ui/frame";
import { CheckIcon, CrossIcon, ExternalIcon } from "../ui/icons";

interface Result {
  receipt: Receipt;
  /** One entry per line of the list: passed or not. */
  passed: [boolean, boolean, boolean];
  fields: number;
}
type State =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; result: Result }
  | { kind: "empty" }
  | { kind: "error" };

/** Time between two results appearing, so each one can be read. */
const STEP_MS = 550;
const load = () => import("@/lib/check-latest");

function TxLink({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return children;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-green-ink"
    >
      {children} <ExternalIcon size={12} />
      <span className="sr-only">(opens Blockscout)</span>
    </a>
  );
}

export function VerifyLive() {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [shown, setShown] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function check() {
    setState({ kind: "busy" });
    setShown(0);
    try {
      const found = await (await load()).checkLatest();
      if (!alive.current) return;
      if (!found) return setState({ kind: "empty" });
      const { receipt, checks } = found;
      const onChain = checks.find((c) => c.name === "receipt_exists");
      const payment = checks.find((c) => c.name === "payment_transfer");
      const fields = checks.filter((c) => c !== onChain && c !== payment);
      setState({
        kind: "done",
        result: {
          receipt,
          passed: [
            onChain?.ok === true,
            fields.length > 0 && fields.every((c) => c.ok),
            payment?.ok === true,
          ],
          fields: fields.length,
        },
      });
      for (let n = 1; n <= 3; n++) {
        await new Promise((r) => setTimeout(r, STEP_MS));
        if (!alive.current) return;
        setShown(n);
      }
    } catch {
      if (alive.current) setState({ kind: "error" });
    }
  }

  const res = state.kind === "done" ? state.result : null;
  const r = res?.receipt;
  const finished = res !== null && shown === 3;
  const working = state.kind === "busy" || (res !== null && !finished);
  const ok = finished && res.passed.every(Boolean);

  const lines: { title: string; idle: string; found: ReactNode }[] = [
    {
      title: "The receipt is on-chain",
      idle: `Read the newest receipt from ExecPodReceiptRegistry on ${env.chainName}.`,
      found: r ? (
        <TxLink href={explorerUrl("tx", r.receipt_tx)}>block {r.block_number.toLocaleString("en-US")}</TxLink>
      ) : null,
    },
    {
      title: "Our record matches it",
      idle: "Compare job time, cost, hashes and wallet with what our API says.",
      found: res ? `${res.fields} fields compared` : null,
    },
    {
      title: "The payment is exact",
      idle: "Follow the payment and compare the USDG moved with the cost on the receipt.",
      found: r ? <TxLink href={explorerUrl("tx", r.payment_tx)}>{r.cost_usdg} USDG</TxLink> : null,
    },
  ];

  const outcome =
    state.kind === "empty"
      ? { tone: "text-muted", text: `No receipts yet on ${env.chainName}. Run the first job.` }
      : state.kind === "error"
        ? { tone: "text-amber", text: "Could not reach the API or the chain just now. Please try again." }
        : !finished
          ? null
          : ok
            ? {
                tone: "text-green-ink",
                text: `Verified. ${gpuSeconds(r!.duration_ms)} GPU seconds of ${r!.template_id}, paid ${r!.cost_usdg} USDG.`,
              }
            : { tone: "text-red", text: "Something does not match. Open the receipt for details." };

  return (
    <div className="flex flex-wrap items-center gap-x-14 gap-y-9">
      <div className="min-w-0 flex-[1_1_320px]">
        <div className="eyebrow mb-3.5">PROOF</div>
        <h2 id="verify-title" className="h-display m-0 mb-4 text-[clamp(30px,3.4vw,44px)] leading-[1.08]">
          Verify it yourself
        </h2>
        <p className="m-0 mb-6 max-w-[440px] text-[15px] leading-relaxed text-muted">
          Check the newest real job right now. Your browser reads {env.chainName} directly and compares it
          with our records. No wallet, no sign-up.
        </p>
        <Button onClick={check} disabled={working} onPointerEnter={() => void load().catch(() => {})}>
          {working ? "Checking…" : state.kind === "idle" ? "Check the latest receipt" : "Check again"}
        </Button>
      </div>

      <Frame
        outerClassName="min-w-0 flex-[1.3_1_440px] transition-colors duration-500"
        tone={ok ? "green" : finished ? "red" : "default"}
        data-testid="verify-live"
      >
        <div className="mono flex items-center justify-between gap-3 border-b border-line px-6 py-4 text-xs text-muted">
          <span>LATEST RECEIPT</span>
          <span>{r ? shortHex(r.job_id, 10, 6) : "0x…"}</span>
        </div>
        <ol className="m-0 list-none p-0">
          {lines.map((l, i) => {
            const seen = res !== null && shown > i;
            const pass = seen && res.passed[i];
            const now = working && shown === i;
            return (
              <li key={l.title} className="flex items-start gap-4 border-b border-line px-6 py-4.5">
                <span
                  aria-hidden="true"
                  className={`mono relative flex size-7 flex-none items-center justify-center rounded-full border text-xs transition-colors duration-300 ${
                    pass
                      ? "border-green bg-green text-ink"
                      : seen
                        ? "border-red bg-red text-surface"
                        : now
                          ? "border-green bg-green-wash text-green-ink"
                          : "border-line text-muted"
                  }`}
                >
                  {now ? (
                    <span className="absolute -inset-px animate-halo rounded-full border border-green" />
                  ) : null}
                  {pass ? <CheckIcon /> : seen ? <CrossIcon /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <span className="font-semibold">
                      {l.title}
                      {seen ? <span className="sr-only"> ({pass ? "passed" : "failed"})</span> : null}
                    </span>
                    {seen ? <span className="mono text-xs text-muted">{l.found}</span> : null}
                  </span>
                  <span className="mt-0.5 block text-sm leading-normal text-muted">{l.idle}</span>
                </span>
              </li>
            );
          })}
        </ol>
        <div className="flex min-h-[72px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-4 text-sm">
          <p role="status" className={`m-0 font-medium ${outcome?.tone ?? "text-muted"}`}>
            {outcome?.text ?? (working ? "Reading the chain…" : "Three checks, a few seconds.")}
          </p>
          {finished ? (
            <Link
              href={`/receipts/${r!.job_id}`}
              prefetch={false}
              className="text-green-ink underline underline-offset-2"
            >
              Open the full receipt
            </Link>
          ) : null}
        </div>
      </Frame>
    </div>
  );
}
