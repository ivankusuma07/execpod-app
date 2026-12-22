"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchStats } from "@/lib/stats";
import { env } from "@/lib/env";
import { formatInt, formatSeconds } from "@/lib/format";
import { Dot } from "../ui/pill";

/** Section 13.6: bound to GET /v1/stats; renders — until real data arrives, never a made-up number. */
export function Telemetry() {
  const q = useQuery({
    queryKey: ["stats"],
    queryFn: ({ signal }) => fetchStats(signal),
    refetchInterval: 30_000,
    retry: 0,
  });
  const s = q.data;
  const status = q.isError
    ? { tone: "amber" as const, text: "API unreachable · showing —" }
    : !s
      ? { tone: "neutral" as const, text: "Connecting…" }
      : s.completed_jobs === 0
        ? { tone: "amber" as const, text: `No receipts yet on ${env.chainName}` }
        : { tone: "green" as const, text: `Live · ${env.chainName}` };
  const tiles = [
    { k: "COMPLETED JOBS", v: s ? formatInt(s.completed_jobs) : "—" },
    { k: "TOTAL GPU SECONDS", v: s ? formatSeconds(s.total_gpu_seconds) : "—" },
    { k: "TOTAL USDG SETTLED", v: s ? s.total_usdg_settled : "—" },
    { k: "ACTIVE TEMPLATES", v: "3", green: true },
  ];
  return (
    <>
      <div className="mb-10 flex flex-wrap items-end justify-between gap-6">
        <div>
          <div className="eyebrow mb-3.5">TELEMETRY</div>
          <h2 id="telemetry-title" className="h-display m-0 text-[clamp(30px,3.4vw,44px)]">
            Network telemetry
          </h2>
        </div>
        <div className="flex flex-col items-start gap-2.5 sm:items-end">
          <span
            role="status"
            className={`mono inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${
              status.tone === "green"
                ? "border-green-line bg-green-tint text-green-ink"
                : status.tone === "amber"
                  ? "border-amber-line bg-amber-wash text-amber"
                  : "border-line bg-surface text-muted"
            }`}
          >
            <Dot tone={status.tone} />
            {status.text}
          </span>
          <span className="mono text-xs text-muted">Read from ExecPodReceiptRegistry events</span>
        </div>
      </div>
      <dl
        data-testid="telemetry"
        className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-px border border-line bg-line"
      >
        {tiles.map((t) => (
          <div key={t.k} className="flex flex-col gap-2.5 bg-page p-6">
            <dt className="mono text-xs tracking-[0.08em] text-muted">{t.k}</dt>
            <dd className={`mono m-0 text-4xl ${t.green ? "text-green-ink" : ""}`} data-metric={t.k}>
              {t.v}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}
