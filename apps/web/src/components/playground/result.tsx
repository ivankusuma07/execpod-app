"use client";

import type { JobResponse } from "@execpod/shared/schemas/api";
import Link from "next/link";
import { explorerUrl } from "@/lib/env";
import { formatInt } from "@/lib/format";
import { shareOnXUrl } from "@/lib/receipt-share";
import { Frame } from "../ui/frame";
import { CheckIcon, CrossIcon, ExternalIcon, XLogo } from "../ui/icons";
import { Pill } from "../ui/pill";
import type { Output } from "./use-paid-run";
import { gpuDetail, gpuLabel } from "@execpod/shared/gpus";

const FILENAMES: Record<string, string> = {
  "batch-inference": "output.jsonl",
  embedding: "embeddings.json",
  "light-finetune": "adapter.zip",
};

function subUsdg(a: string, b: string): string {
  const scale = 1_000_000n;
  const toBase = (v: string) => {
    const [i, f = ""] = v.split(".");
    return BigInt(i!) * scale + BigInt((f + "000000").slice(0, 6));
  };
  const d = toBase(a) - toBase(b);
  const s = (d < 0n ? 0n : d).toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/0+$/, "").replace(/\.$/, ".0");
}

/** Output preview as text only (never HTML): first 20 lines, vector dims, or the loss curve. */
function Preview({ job, output }: { job: JobResponse; output: Output }) {
  const m = (job.metrics ?? {}) as Record<string, unknown>;
  if (job.template_id === "light-finetune") {
    const curve = (Array.isArray(m.loss_curve) ? m.loss_curve : []) as { step: number; loss: number }[];
    if (!curve.length)
      return <pre className="mono px-6 py-4.5 text-xs text-muted">No loss metrics reported.</pre>;
    const max = Math.max(...curve.map((c) => c.loss));
    const min = Math.min(...curve.map((c) => c.loss));
    const W = 320;
    const H = 90;
    const pts = curve
      .map(
        (c, i) =>
          `${(i / Math.max(1, curve.length - 1)) * W},${H - ((c.loss - min) / Math.max(1e-9, max - min)) * (H - 8) - 4}`,
      )
      .join(" ");
    return (
      <figure className="m-0 px-6 py-4.5">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-24 w-full max-w-[420px]"
          role="img"
          aria-label={`Training loss from ${curve[0]!.loss} to ${curve.at(-1)!.loss} over ${curve.length} steps`}
        >
          <polyline
            points={pts}
            fill="none"
            stroke="#15803D"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <figcaption className="mono mt-2 text-xs text-muted">
          loss {curve[0]!.loss} → {curve.at(-1)!.loss} · {curve.length} steps
        </figcaption>
      </figure>
    );
  }
  if (output.state !== "ready")
    return output.state === "none" ? (
      <pre className="mono px-6 py-4.5 text-xs text-muted">Output not available in this session.</pre>
    ) : null; // loading or failed: said next to the download button
  const bytes = output.bytes;
  const text = new TextDecoder().decode(bytes.slice(0, 200_000));
  if (job.template_id === "embedding") {
    let summary = `dim ${String(m.dim ?? "?")} · ${String(m.items_completed ?? m.items ?? "?")} vectors`;
    try {
      const o = JSON.parse(new TextDecoder().decode(bytes)) as {
        dim: number;
        count: number;
        vectors: number[][];
      };
      summary =
        `vectors: ${o.count} × ${o.dim} (float32)\n` +
        o.vectors
          .slice(0, 3)
          .map((v) => `[${v.slice(0, 4).join(", ")}, …]`)
          .join("\n");
    } catch {
      /* npy or truncated: keep the metrics summary */
    }
    return <pre className="mono px-6 py-4.5 text-xs leading-[1.7] whitespace-pre-wrap">{summary}</pre>;
  }
  const lines = text.split("\n").filter(Boolean);
  return (
    <pre className="mono max-h-80 overflow-auto px-6 py-4.5 text-xs leading-[1.7] whitespace-pre-wrap">
      {lines.slice(0, 20).join("\n")}
      {lines.length > 20 ? `\n… ${lines.length - 20} more lines` : ""}
    </pre>
  );
}

export function ResultPanel({ job, output }: { job: JobResponse; output: Output }) {
  const simulated = Boolean((job.metrics as Record<string, unknown> | null)?.simulated);
  const charged = job.cost_usdg ?? "0";
  const failed = job.status === "failed";
  const pay = job.payment_tx ? explorerUrl("tx", job.payment_tx) : null;
  const download = () => {
    if (output.state !== "ready") return;
    const blob = new Blob([output.bytes.slice().buffer as ArrayBuffer], { type: "application/octet-stream" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = simulated
      ? `simulated-${FILENAMES[job.template_id] ?? "output"}`
      : (FILENAMES[job.template_id] ?? "output");
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <Frame
      tone={failed ? "amber" : "green"}
      className={failed ? "!bg-amber-wash" : "!bg-green-tint"}
      data-testid="run-result"
    >
      <div className="flex flex-wrap items-center gap-2.5 border-b border-green-line px-6 py-5">
        <span
          aria-hidden="true"
          className={`flex size-5 items-center justify-center rounded-full ${failed ? "bg-amber text-surface" : "bg-green"}`}
        >
          {failed ? <CrossIcon size={12} /> : <CheckIcon size={12} />}
        </span>
        <h3 className="m-0 text-base font-semibold" role="status">
          {failed
            ? "Job failed · not charged"
            : job.status === "timeout"
              ? "Job hit its cap and was settled"
              : "Job completed and settled"}
        </h3>
        {simulated ? <Pill tone="amber">simulated worker (local dev stack)</Pill> : null}
      </div>
      <dl className="m-0 grid grid-cols-3 gap-4 border-b border-green-line p-6">
        <div>
          <dt className="lbl mb-1.5">Charged</dt>
          <dd className="mono m-0 text-xl" data-testid="charged">
            {charged}
          </dd>
        </div>
        <div>
          <dt className="lbl mb-1.5">Your cap</dt>
          <dd className="mono m-0 text-xl text-muted">{job.max_usdg}</dd>
        </div>
        <div>
          <dt className="lbl mb-1.5">Never charged</dt>
          <dd className="mono m-0 text-xl text-green-ink">{subUsdg(job.max_usdg, charged)}</dd>
        </div>
      </dl>
      {failed ? (
        <p className="m-0 border-b border-green-line px-6 py-4 text-sm text-muted">
          {job.error?.code === "WORKER_DEADLINE_EXCEEDED"
            ? "The job did not finish in time, usually because no GPU was free, so it was cancelled. You can run it again."
            : (job.error?.message ?? "The worker failed.")}{" "}
          Infrastructure and worker failures settle at $0 and write no receipt.
        </p>
      ) : (
        <>
          <div className="mono flex flex-wrap gap-x-5 gap-y-1 border-b border-green-line px-6 py-3 text-xs text-muted">
            <span title={gpuDetail(job.gpu_type)}>{gpuLabel(job.gpu_type)}</span>
            {job.load_ms != null ? <span>model load {formatInt(job.load_ms)} ms</span> : null}
            {job.run_ms != null ? <span>run {formatInt(job.run_ms)} ms</span> : null}
            {job.duration_ms != null ? <span>billed {formatInt(job.duration_ms)} ms</span> : null}
            {Number(job.job_fee_usdg ?? 0) > 0 ? <span>includes {job.job_fee_usdg} USDG job fee</span> : null}
          </div>
          <div className="border-b border-green-line">
            <Preview job={job} output={output} />
          </div>
        </>
      )}
      <div className="flex flex-wrap gap-2.5 px-6 py-4">
        {output.state === "loading" || output.state === "failed" ? (
          <p className="m-0 w-full text-sm text-muted" role="status" data-testid="output-status">
            {output.state === "loading"
              ? "The job is paid and done. Downloading its output file…"
              : "The output file could not be downloaded here. The job is still paid and done: open the receipt to fetch the file again."}
          </p>
        ) : null}
        {output.state === "ready" && !failed ? (
          <button
            type="button"
            onClick={download}
            className="min-h-10 rounded-md border border-green-line bg-surface px-3.5 text-sm hover:border-line-strong"
          >
            Download output
          </button>
        ) : null}
        {job.receipt_status === "recorded" ? (
          <Link
            href={`/receipts/${job.job_id}`}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-green-line bg-surface px-3.5 text-sm hover:border-line-strong"
          >
            View receipt <ExternalIcon />
          </Link>
        ) : null}
        {job.receipt_status === "recorded" && job.duration_ms != null && job.cost_usdg ? (
          <a
            href={shareOnXUrl({ ...job, duration_ms: job.duration_ms, cost_usdg: job.cost_usdg })}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-green-line bg-surface px-3.5 text-sm hover:border-line-strong"
          >
            <XLogo size={13} /> Share on X
          </a>
        ) : null}
        {pay ? (
          <a
            href={pay}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-green-line bg-surface px-3.5 text-sm hover:border-line-strong"
          >
            Payment tx <ExternalIcon />
            <span className="sr-only">(opens Blockscout)</span>
          </a>
        ) : null}
      </div>
    </Frame>
  );
}
