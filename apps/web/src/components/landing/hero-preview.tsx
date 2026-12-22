"use client";

import { useState } from "react";
import type { Example } from "@/lib/examples";
import { env } from "@/lib/env";
import { formatInt } from "@/lib/format";
import { Frame } from "../ui/frame";
import { TabList } from "../ui/tabs";
import { gpuLabel } from "@execpod/shared/gpus";

const TABS = [
  { id: "quote", label: "Quote" },
  { id: "job", label: "Job" },
  { id: "receipt", label: "Receipt" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const S = ({ children }: { children: React.ReactNode }) => <span className="text-green-ink">{children}</span>;
const K = ({ children }: { children: React.ReactNode }) => <span className="text-muted">{children}</span>;

/** EXAMPLE is computed on the server and passed in, so the pricing code (and Zod) stay out of the client bundle. */
export function HeroPreview({ example: E }: { example: Example }) {
  const [tab, setTab] = useState<Tab>("job");
  return (
    <Frame>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 pr-2 pl-4">
        <TabList tabs={TABS} value={tab} onChange={setTab} label="Example payloads" idPrefix="hero" />
        <span className="mono pr-2 text-xs text-muted">EXAMPLE PAYLOAD</span>
      </div>
      <div
        id="hero-panel"
        role="tabpanel"
        aria-labelledby={`hero-tab-${tab}`}
        className="mono min-h-[300px] overflow-x-auto p-6 text-[13px] leading-[1.75]"
      >
        {tab === "quote" ? (
          <>
            <div className="text-muted">POST /v1/quote</div>
            <div>{"{"}</div>
            <div className="pl-[18px]">
              &quot;template_id&quot;: <S>&quot;{E.templateId}&quot;</S>,
            </div>
            <div className="pl-[18px]">
              &quot;model&quot;: <S>&quot;{E.model}&quot;</S>,
            </div>
            <div className="pl-[18px]">
              &quot;item_count&quot;: {E.quote.items}, &quot;max_seconds&quot;: {E.quote.maxSeconds}
            </div>
            <div>{"}"}</div>
            <div className="mt-4 grid grid-cols-2 gap-3.5 border-t border-dashed border-line pt-4">
              {[
                ["GPU", gpuLabel(E.gpu)],
                ["EST. RUNTIME", `${E.quote.estSec} s`],
                ["PRICE / SEC", `${E.priceUsdg} USDG`],
                ["WORST CASE", `${E.quote.worstUsdg} USDG`],
              ].map(([k, v]) => (
                <div key={k}>
                  <div className="text-xs text-muted">{k}</div>
                  <div className="text-base">{v}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 text-xs text-muted">
              Includes {E.quote.loadSec} s model load, billed as its own line.
            </div>
          </>
        ) : null}
        {tab === "job" ? (
          <>
            <div className="text-muted">$ npx -y execpod-mcp · run_job → GET /v1/jobs/:id</div>
            <div>{"{"}</div>
            {(
              [
                ["template_id", `"${E.templateId}"`, true],
                ["max_usdg", `"${E.maxUsdg}"`, true],
                ["status", `"completed"`, true],
                ["duration_sec", String(E.durationSec), false],
                ["cost_usdg", `"${E.costUsdg}"`, true],
                ["receipt_tx", `"0x…"`, true],
              ] as const
            ).map(([k, v, str], i, a) => (
              <div key={k} className="pl-[18px]">
                &quot;{k}&quot;: {str ? <S>{v}</S> : v}
                {i < a.length - 1 ? "," : ""}
              </div>
            ))}
            <div>{"}"}</div>
            <div className="mt-4 flex items-center gap-2">
              <div className="h-1.5 flex-1 overflow-hidden rounded-[3px] bg-line">
                <div className="h-full bg-green" style={{ width: `${Math.max(E.capUsedPct, 1)}%` }} />
              </div>
              <span className="text-xs text-muted">{E.capUsedPct}% of cap used</span>
            </div>
          </>
        ) : null}
        {tab === "receipt" ? (
          <>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-muted">ExecPodReceiptRegistry</span>
              <span className="rounded-full bg-[rgba(34,197,94,0.10)] px-2.5 py-0.5 text-xs text-green-ink">
                ON-CHAIN
              </span>
            </div>
            <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-y-1.5">
              <K>job_id</K>
              <span>0x…</span>
              <K>template</K>
              <span>{E.tag}</span>
              <K>duration</K>
              <span>{formatInt(E.durationMs)} ms</span>
              <K>cost</K>
              <span>{E.costUsdg} USDG</span>
              <K>input_hash</K>
              <span>0x…</span>
              <K>output_hash</K>
              <span>0x…</span>
              <K>payment_tx</K>
              <span>0x…</span>
            </div>
          </>
        ) : null}
      </div>
      <div className="mono flex flex-wrap gap-x-5 gap-y-2 border-t border-line px-6 py-3 text-xs text-muted">
        <span>
          <span className="text-green">●</span> {env.chainName} · {env.chainId}
        </span>
        <span>USDG · x402 upto</span>
        <span>Runpod serverless</span>
      </div>
    </Frame>
  );
}
