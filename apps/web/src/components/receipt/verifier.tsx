"use client";

import type { ReceiptCheck, VerifyReceiptResult } from "@execpod/sdk";
import { RECEIPT_STATUS } from "@execpod/shared/abi";
import { type JobResponse } from "@execpod/shared/schemas/api";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { ApiError, getReceipt } from "@/lib/api";
import { env, explorerUrl } from "@/lib/env";
import { formatInt, shortHex, utcTime } from "@/lib/format";
import { getJob, keccakOf, outputAccessMessage, outputBytes } from "@/lib/output";
import { shareOnXUrl } from "@/lib/receipt-share";
import { readClient, tokenKey } from "@/lib/sdk";
import { Button, LinkButton } from "../ui/button";
import { CopyIconButton } from "../ui/copy-button";
import { Frame, PanelHeader } from "../ui/frame";
import { CheckIcon, CrossIcon, ExternalIcon, XLogo } from "../ui/icons";
import { Pill } from "../ui/pill";
import { ShareCard } from "./share-card";
import { gpuLabel } from "@execpod/shared/gpus";

const FIELD_LABELS: Record<string, string> = {
  receipt_exists: "receipt",
  requester: "requester",
  status: "status",
  template_id: "template_id",
  input_hash: "input_hash",
  output_hash: "output_hash",
  payment_tx: "payment_tx",
  duration_ms: "duration_ms",
  cost_base_units: "cost (base units)",
  gpu_type: "gpu_type",
  registry_address: "registry address",
  registry_configured: "registry",
};
const STATUS_NAME: Record<number, string> = {
  [RECEIPT_STATUS.None]: "none",
  [RECEIPT_STATUS.Completed]: "completed",
  [RECEIPT_STATUS.Timeout]: "timeout",
};

function show(name: string, v: unknown, job?: JobResponse): ReactNode {
  if (v === null || v === undefined) return <span className="text-muted">—</span>;
  if (name === "status" && typeof v === "number") return `${STATUS_NAME[v] ?? "other"} (${v})`;
  if (name === "template_id" && job)
    return (
      <span title={String(v)}>
        {job.template_version} · <span className="whitespace-nowrap">{shortHex(String(v))}</span>
      </span>
    );
  if (name === "duration_ms" && typeof v === "number") return `${formatInt(v)} ms`;
  if (typeof v === "string" && /^0x[0-9a-fA-F]{40,}$/.test(v))
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap" title={v}>
        {shortHex(v, 8, 6)}
        <CopyIconButton value={v} what={name} />
      </span>
    );
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

type HashState =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; ok: boolean; hash: string }
  | { kind: "error"; message: string };

export function ReceiptVerifier({ jobId }: { jobId: string }) {
  const id = jobId.toLowerCase();
  const indexed = useQuery({ queryKey: ["receipt", id], queryFn: () => getReceipt(id) });
  const job = useQuery({
    queryKey: ["job", id],
    queryFn: () => getJob(id),
    retry: 0,
    refetchInterval: (q) =>
      q.state.data &&
      (q.state.data.receipt_status === "pending" || q.state.data.settlement_status === "pending")
        ? 10_000
        : false,
  });
  const verify = useQuery({
    queryKey: ["verify", id, job.data?.receipt_status],
    queryFn: (): Promise<VerifyReceiptResult> => readClient.verifyReceipt(id),
    enabled: job.isSuccess,
    retry: 0,
  });
  const [hash, setHash] = useState<HashState>({ kind: "idle" });
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();

  if (job.isError) {
    const notFound = job.error instanceof ApiError && job.error.status === 404;
    return (
      <Frame tone={notFound ? "default" : "amber"} className="p-6" role="alert">
        <p className="m-0 mb-1 font-semibold">
          {notFound ? "No job with this ID." : "The ExecPod API is unreachable."}
        </p>
        <p className="m-0 text-sm text-muted">
          {notFound
            ? "Check the ID, or find the job in the Receipt Explorer."
            : "Verification needs the API record and the chain; try again shortly."}{" "}
          <Link href="/explorer" className="text-green-ink underline underline-offset-2">
            Open the explorer
          </Link>
        </p>
      </Frame>
    );
  }

  const j = job.data;
  const v = verify.data;
  const checks = v?.checks ?? [];
  const fieldChecks = checks.filter((c) => c.name !== "payment_transfer" && c.name !== "output_bytes_hash");
  const transfer = checks.find((c) => c.name === "payment_transfer");
  const fieldsOk = fieldChecks.length > 0 && fieldChecks.every((c) => c.ok);
  const pendingReceipt = j && j.receipt_status === "pending";
  const notRecorded = v && checks.some((c) => c.name === "receipt_exists" && !c.ok);
  const noRegistry = v && v.registry === null;

  const required = [fieldsOk, transfer?.ok === true];
  const passed = required.filter(Boolean).length + (hash.kind === "done" && hash.ok ? 1 : 0);
  const total = 2 + (hash.kind === "done" ? 1 : 0);
  const failed =
    v &&
    !noRegistry &&
    !notRecorded &&
    (!fieldsOk || transfer?.ok === false || (hash.kind === "done" && !hash.ok));

  const banner =
    !j || verify.isPending
      ? {
          tone: "default" as const,
          title: "Verifying…",
          sub: "Reading the API record and ExecPodReceiptRegistry.",
        }
      : verify.isError
        ? {
            tone: "amber" as const,
            title: "Could not read the chain",
            sub: String(verify.error).slice(0, 160),
          }
        : noRegistry
          ? {
              tone: "amber" as const,
              title: "No registry configured",
              sub: `No ExecPodReceiptRegistry is deployed for ${env.chainName} yet.`,
            }
          : notRecorded
            ? {
                tone: "amber" as const,
                title: pendingReceipt ? "Receipt not recorded yet" : "No on-chain receipt",
                sub: pendingReceipt
                  ? "The job is settled; the relayer has not written the receipt yet. This page re-checks every 10 s."
                  : j.status === "failed"
                    ? "Failed jobs settle at $0 and are not written on-chain (charge policy)."
                    : "This job has no receipt in the registry.",
              }
            : failed
              ? {
                  tone: "red" as const,
                  title: "Mismatch found",
                  sub: "At least one check failed. Details below.",
                }
              : {
                  tone: "green" as const,
                  title: `Verified · ${passed} of ${total} ${hash.kind === "done" ? "" : "required "}checks passed`,
                  sub: `This receipt matches ${env.chainName} and the USDG payment.`,
                };

  async function recompute() {
    if (!j) return;
    setHash({ kind: "busy" });
    try {
      const token = sessionStorage.getItem(tokenKey(id));
      let authed: JobResponse;
      if (token) authed = await getJob(id, { accessToken: token });
      else if (address && address.toLowerCase() === j.requester.toLowerCase()) {
        const ts = Math.floor(Date.now() / 1000);
        const signature = await signMessageAsync({ message: outputAccessMessage(id, ts) });
        authed = await getJob(id, { signature, timestamp: ts });
      } else
        throw new Error(
          "Outputs are private. Connect the requester wallet (or open this page from the Playground tab that ran the job).",
        );
      const bytes = await outputBytes(authed);
      if (!bytes)
        throw new Error(
          "The output is not available (expired after 7 days, or not released to this wallet).",
        );
      const h = keccakOf(bytes);
      const chainHash = checks.find((c) => c.name === "output_hash")?.chain;
      setHash({
        kind: "done",
        ok: typeof chainHash === "string" && h.toLowerCase() === chainHash.toLowerCase(),
        hash: h,
      });
    } catch (e) {
      setHash({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  const r = indexed.data;
  const payUrl = j?.payment_tx ? explorerUrl("tx", j.payment_tx) : null;
  const receiptUrl = r
    ? explorerUrl("tx", r.receipt_tx)
    : j?.receipt_tx
      ? explorerUrl("tx", j.receipt_tx)
      : null;
  const capPct = j?.cost_usdg ? Math.min(100, (Number(j.cost_usdg) / Number(j.max_usdg)) * 100) : 0;

  return (
    <>
      <section className="mx-auto max-w-[1240px] px-6 pt-10 pb-7">
        <nav aria-label="Breadcrumb" className="mono mb-6 flex gap-2 text-[13px] text-muted">
          <Link href="/explorer" className="text-muted">
            Receipt Explorer
          </Link>
          <span aria-hidden="true">/</span>
          <span className="text-ink" aria-current="page">
            {shortHex(id)}
          </span>
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div className="min-w-0">
            <div className="mb-3.5 flex flex-wrap gap-2">
              {j ? (
                <Pill
                  tone={
                    j.status === "completed"
                      ? "green"
                      : j.status === "timeout"
                        ? "amber"
                        : j.status === "failed"
                          ? "red"
                          : "neutral"
                  }
                >
                  {j.status}
                </Pill>
              ) : null}
              {j ? <Pill>{j.template_version}</Pill> : null}
              <Pill tone={env.isTestnet ? "amber" : "neutral"}>{env.chainName}</Pill>
            </div>
            <h1 className="h-display m-0 mb-2.5 text-[clamp(34px,3.6vw,46px)] leading-[1.05]">Job receipt</h1>
            <div className="mono flex items-center gap-2 text-sm break-all text-muted">
              {id}
              <CopyIconButton value={id} what="job ID" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5">
            {/* Wide screens have the button in the share panel, next to the checks. */}
            {r && banner.tone === "green" ? (
              <LinkButton href={shareOnXUrl(r)} className="!text-sm lg:!hidden">
                <XLogo size={14} /> Share on X
              </LinkButton>
            ) : null}
            {receiptUrl ? (
              <a
                href={receiptUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line bg-surface px-4 text-sm hover:border-line-strong"
              >
                Open on Blockscout <ExternalIcon />
              </a>
            ) : null}
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-[1240px] items-start gap-6 px-6 pb-24 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Frame
            tone={banner.tone === "default" ? "default" : banner.tone}
            className={`flex items-center gap-4 px-6 py-5.5 ${banner.tone === "green" ? "!bg-green-tint" : banner.tone === "amber" ? "!bg-amber-wash" : banner.tone === "red" ? "!bg-red-wash" : ""}`}
          >
            <span
              aria-hidden="true"
              className={`flex size-10 flex-none items-center justify-center rounded-full ${banner.tone === "green" ? "bg-green text-ink" : banner.tone === "red" ? "bg-red text-surface" : banner.tone === "amber" ? "bg-amber text-surface" : "bg-wash text-muted"}`}
            >
              {banner.tone === "green" ? (
                <CheckIcon size={18} />
              ) : banner.tone === "red" ? (
                <CrossIcon size={18} />
              ) : (
                "…"
              )}
            </span>
            <div role="status" aria-live="polite">
              <div className="mb-0.5 text-lg font-semibold" data-testid="verify-banner">
                {banner.title}
              </div>
              <div className="text-sm text-muted">{banner.sub}</div>
            </div>
          </Frame>

          <Frame>
            <PanelHeader title="Verification checks" />
            <CheckRow
              n={1}
              state={!v ? "pending" : fieldsOk ? "pass" : notRecorded || noRegistry ? "pending" : "fail"}
              title="API record matches the on-chain struct"
              desc="Every field returned by the API equals the JobReceipt stored in ExecPodReceiptRegistry (table below)."
            />
            <CheckRow
              n={2}
              state={!transfer ? "pending" : transfer.ok ? "pass" : "fail"}
              title="Payment transaction moves exactly the cost in USDG"
              desc={
                transfer
                  ? `paymentTx is a successful transaction moving ${j?.cost_usdg ?? "?"} USDG from the requester, no more than the signed cap of ${j?.max_usdg ?? "?"}.${transfer.note ? ` ${transfer.note}` : ""}`
                  : "Read from the payment transaction's USDG Transfer logs via the chain RPC."
              }
              detail={
                payUrl ? (
                  <a
                    href={payUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-green-ink"
                  >
                    View on Blockscout <ExternalIcon />
                  </a>
                ) : null
              }
            />
            <CheckRow
              n={3}
              last
              state={
                hash.kind === "done"
                  ? hash.ok
                    ? "pass"
                    : "fail"
                  : hash.kind === "error"
                    ? "fail"
                    : "optional"
              }
              title={
                hash.kind === "done"
                  ? "Output hash recomputed in your browser"
                  : "Recompute output hash (optional)"
              }
              desc={
                hash.kind === "done"
                  ? hash.ok
                    ? "The artifact was downloaded and hashed with keccak256. It matches output_hash on-chain."
                    : "The downloaded artifact does NOT match output_hash on-chain."
                  : hash.kind === "error"
                    ? hash.message
                    : "Download the output and hash it locally with keccak256. Outputs are private: this needs the requester wallet or the Playground session that ran the job."
              }
              detail={
                hash.kind === "done" ? <span className="mono break-all">keccak256 = {hash.hash}</span> : null
              }
              action={
                hash.kind === "done" ? null : (
                  <Button
                    onClick={recompute}
                    disabled={!v || hash.kind === "busy"}
                    className="!min-h-9 !px-3.5 !py-2 !text-[13px]"
                  >
                    {hash.kind === "busy" ? "Hashing…" : "Recompute hash"}
                  </Button>
                )
              }
            />
          </Frame>

          <Frame>
            <PanelHeader
              title="API record vs on-chain struct"
              aside={
                fieldChecks.length ? (
                  <span className="mono text-xs text-muted">
                    {fieldChecks.filter((c) => c.ok).length} of {fieldChecks.length} fields match
                  </span>
                ) : null
              }
            />
            <div className="overflow-x-auto">
              <table className="dt text-[13px]">
                <thead>
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">API record</th>
                    <th scope="col">ExecPodReceiptRegistry</th>
                    <th scope="col" className="sticky right-0">
                      <span className="sr-only">Match</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {fieldChecks.map((c: ReceiptCheck) => (
                    <tr key={c.name} className="group">
                      <td className="mono text-muted">{FIELD_LABELS[c.name] ?? c.name}</td>
                      <td className="mono whitespace-normal">{show(c.name, c.api, j)}</td>
                      <td className="mono whitespace-normal">{show(c.name, c.chain, j)}</td>
                      {/* Pinned, so the result stays in view when the table scrolls sideways on phones. */}
                      <td className="sticky right-0 bg-surface group-hover:bg-page">
                        {c.ok ? (
                          <span className="text-green-ink" title="match">
                            <CheckIcon />
                            <span className="sr-only">match</span>
                          </span>
                        ) : (
                          <span className="text-red" title={c.note ?? "mismatch"}>
                            <CrossIcon />
                            <span className="sr-only">mismatch{c.note ? `: ${c.note}` : ""}</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!fieldChecks.length ? (
                <p className="m-0 px-6 py-6 text-sm text-muted">
                  {verify.isPending ? "Reading the registry…" : "No fields to compare yet."}
                </p>
              ) : null}
            </div>
          </Frame>
        </div>

        <aside className="flex min-w-0 flex-col gap-6" aria-label="Summary">
          {/* Only a receipt that passed its checks is worth sharing. */}
          {banner.tone === "default" || (r && banner.tone === "green") ? (
            <ShareCard receipt={banner.tone === "green" ? (r ?? null) : null} />
          ) : null}
          <Frame className="p-6">
            <div className="lbl mb-2.5">Charged</div>
            <div className="mb-3.5 flex items-baseline gap-2">
              <span className="mono text-[34px] tracking-[-0.02em]">{j?.cost_usdg ?? "—"}</span>
              <span className="mono text-muted">USDG</span>
            </div>
            <div className="mb-2 h-2 overflow-hidden rounded bg-wash">
              <div className="h-full bg-green" style={{ width: `${capPct}%` }} />
            </div>
            <div className="mono mb-5.5 flex justify-between text-xs text-muted">
              <span>{capPct ? `${capPct.toFixed(1)}% of cap` : "—"}</span>
              <span>cap {j?.max_usdg ?? "—"}</span>
            </div>
            <dl className="mono m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 border-t border-dashed border-line pt-4.5 text-[13px]">
              {(
                [
                  ["GPU", j ? `${gpuLabel(j.gpu_type)} (${j.gpu_type})` : null],
                  ["Model", j?.model.split("/").pop()],
                  ["Model load", j?.load_ms != null ? `${formatInt(j.load_ms)} ms` : null],
                  ["Run", j?.run_ms != null ? `${formatInt(j.run_ms)} ms` : null],
                  ["Billed", j?.duration_ms != null ? `${formatInt(j.duration_ms)} ms` : null],
                  ["Started", j?.started_at ? utcTime(j.started_at) : null],
                  ["Finished", j?.finished_at ? utcTime(j.finished_at) : null],
                ] as const
              ).map(([k, val]) => (
                <div key={k} className="contents">
                  <dt className="text-muted">{k}</dt>
                  <dd className="m-0 text-right break-words">{val ?? "—"}</dd>
                </div>
              ))}
            </dl>
          </Frame>

          <Frame className="p-6">
            <h2 className="m-0 mb-4 text-base font-semibold">Transactions</h2>
            {[
              { k: "USDG payment", sub: "x402 upto · Permit2", hash: j?.payment_tx ?? null, url: payUrl },
              {
                k: "Receipt recorded",
                sub: r ? `block ${formatInt(r.block_number)}` : "ExecPodReceiptRegistry",
                hash: r?.receipt_tx ?? j?.receipt_tx ?? null,
                url: receiptUrl,
              },
            ].map((t) => (
              <div key={t.k} className="flex items-center justify-between gap-3 border-t border-line py-3">
                <span>
                  <span className="mb-0.5 block text-sm">{t.k}</span>
                  <span className="mono text-xs text-muted">{t.sub}</span>
                </span>
                {t.hash && t.url ? (
                  <a
                    href={t.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mono inline-flex items-center gap-1.5 text-[13px] text-green-ink"
                  >
                    {shortHex(t.hash)} <ExternalIcon />
                    <span className="sr-only">(opens Blockscout)</span>
                  </a>
                ) : (
                  <span className="mono text-[13px] text-muted">—</span>
                )}
              </div>
            ))}
          </Frame>

          <p className="m-0 rounded-lg border border-dashed border-line px-5 py-4.5 text-[13px] leading-relaxed text-muted">
            A receipt proves what was recorded and paid. It does not prove the GPU work itself, which runs on
            managed Runpod infrastructure.
          </p>
        </aside>
      </section>
    </>
  );
}

function CheckRow({
  n,
  state,
  title,
  desc,
  detail,
  action,
  last,
}: {
  n: number;
  state: "pass" | "fail" | "pending" | "optional";
  title: string;
  desc: string;
  detail?: ReactNode;
  action?: ReactNode;
  last?: boolean;
}) {
  const dot = {
    pass: "bg-green border-green text-ink",
    fail: "bg-red border-red text-surface",
    pending: "bg-surface border-line text-muted",
    optional: "bg-surface border-line text-muted",
  }[state];
  return (
    <div
      className={`flex items-start gap-4 px-6 py-5 ${last ? "" : "border-b border-line"}`}
      data-check={n}
      data-state={state}
    >
      <span
        aria-hidden="true"
        className={`mono flex size-7 flex-none items-center justify-center rounded-full border text-[13px] ${dot}`}
      >
        {state === "pass" ? <CheckIcon /> : state === "fail" ? <CrossIcon /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <div className="mb-1 text-[15px] font-semibold">{title}</div>
        <div className="text-sm leading-normal text-muted">{desc}</div>
        {detail ? <div className="mt-2.5 text-xs text-green-ink">{detail}</div> : null}
      </div>
      {action}
      {state === "pass" || state === "fail" ? (
        <Pill tone={state === "pass" ? "green" : "red"} className="flex-none">
          {state === "pass" ? "PASS" : "FAIL"}
        </Pill>
      ) : (
        <span className="sr-only">{state}</span>
      )}
    </div>
  );
}
