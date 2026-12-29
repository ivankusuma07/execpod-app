"use client";

import { TEMPLATE_IDS } from "@execpod/shared/templates";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { getReceipt, getStats, listReceipts, type Receipt } from "@/lib/api";
import { explorerUrl } from "@/lib/env";
import { formatInt, formatSeconds, padUsdg, shortHex, timeAgo } from "@/lib/format";
import { CopyIconButton } from "../ui/copy-button";
import { Frame } from "../ui/frame";
import { ExternalIcon, NextIcon, PrevIcon, SearchIcon } from "../ui/icons";
import { Pill } from "../ui/pill";
import { Select, type SelectOption } from "../ui/select";

const PAGE_SIZE = 25;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
type Status = "" | "completed" | "timeout";
const STATUS_OPTIONS: SelectOption[] = [
  { value: "", label: "All" },
  { value: "completed", label: "Completed", dot: "green" },
  { value: "timeout", label: "Timeout", dot: "amber" },
];

/** Measured height of the explorer with no rows (375 px: 883, 768: 643, 1280: 569), reserved while it loads. */
export const EXPLORER_MIN_H = "min-h-[890px] md:min-h-[650px] xl:min-h-[580px]";

export function Explorer() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const template = TEMPLATE_IDS.find((t) => t === sp.get("template")) ?? "";
  const status = (
    ["completed", "timeout"].includes(sp.get("status") ?? "") ? sp.get("status") : ""
  ) as Status;
  const requester = ADDRESS.test(sp.get("requester") ?? "") ? sp.get("requester")! : "";
  const tx = BYTES32.test(sp.get("tx") ?? "") ? sp.get("tx")! : "";
  const filtered = Boolean(template || status || requester || tx);

  // Cursor stack: cursors[i] is the cursor that loads page i (page 0 has none).
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const page = cursors.length - 1;
  const [search, setSearch] = useState(requester || tx);
  const [searchMsg, setSearchMsg] = useState<string | null>(null);

  const setFilters = (next: Record<string, string>) => {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setCursors([undefined]);
    const qs = p.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
  };

  const stats = useQuery({ queryKey: ["stats"], queryFn: getStats, refetchInterval: 15_000 });
  const q = useQuery({
    queryKey: ["receipts", template, status, requester, tx, cursors[page]],
    queryFn: () =>
      listReceipts({
        template_id: template || undefined,
        status: status || undefined,
        requester: requester || undefined,
        tx: tx || undefined,
        cursor: cursors[page],
        limit: PAGE_SIZE,
      }),
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  });

  async function onSearch(e: FormEvent) {
    e.preventDefault();
    const v = search.trim();
    setSearchMsg(null);
    if (!v) return setFilters({ requester: "", tx: "" });
    if (ADDRESS.test(v)) return setFilters({ requester: v, tx: "" });
    if (BYTES32.test(v)) {
      // A bytes32 is either a job id or a tx hash: open the receipt if it is a job id.
      try {
        if (await getReceipt(v.toLowerCase())) return router.push(`/receipts/${v.toLowerCase()}`);
      } catch {
        /* fall through to the tx filter */
      }
      return setFilters({ tx: v, requester: "" });
    }
    setSearchMsg("Enter a job ID or tx hash (0x + 64 hex) or a requester address (0x + 40 hex).");
  }

  const rows = q.data?.receipts ?? [];
  const latestBlock = !filtered && page === 0 ? rows[0]?.block_number : undefined;
  const s = stats.data;
  const tiles = [
    { k: "Completed jobs", v: s ? formatInt(s.completed_jobs) : "—" },
    { k: "GPU seconds", v: s ? formatSeconds(s.total_gpu_seconds) : "—" },
    { k: "USDG settled", v: s ? s.total_usdg_settled : "—" },
    { k: "Latest receipt block", v: latestBlock !== undefined ? formatInt(latestBlock) : "—" },
  ];

  return (
    <div className={EXPLORER_MIN_H}>
      <section aria-label="Totals" className="mx-auto max-w-[1240px] px-6 pb-6">
        <Frame className="!bg-line">
          <dl className="m-0 grid grid-cols-2 gap-px md:grid-cols-4">
            {tiles.map((t) => (
              <div key={t.k} className="bg-surface px-6 py-5.5">
                <dt className="lbl mb-2.5">{t.k}</dt>
                <dd className="mono m-0 text-[26px] tracking-[-0.01em]">{t.v}</dd>
              </div>
            ))}
          </dl>
        </Frame>
      </section>

      <section aria-label="Receipts" className="mx-auto max-w-[1240px] px-6 pb-24">
        <Frame>
          <div className="flex flex-wrap items-center gap-3 border-b border-line p-4">
            <form onSubmit={onSearch} role="search" className="flex flex-[1_1_320px] gap-2">
              <label htmlFor="explorer-search" className="sr-only">
                Search job ID, requester or tx hash
              </label>
              <div className="inp flex items-center gap-2.5 !py-0">
                <SearchIcon className="flex-none text-faint" />
                <input
                  id="explorer-search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search job ID, requester or tx hash"
                  spellCheck={false}
                  autoComplete="off"
                  className="mono min-h-11 w-full bg-transparent text-[13px] outline-none placeholder:text-muted"
                />
              </div>
              <button
                type="submit"
                className="min-h-11 rounded-md border border-line bg-surface px-4 text-sm hover:border-line-strong"
              >
                Search
              </button>
            </form>
            <div role="group" aria-label="Template" className="flex flex-wrap gap-1.5">
              {(["", ...TEMPLATE_IDS] as const).map((id) => {
                const on = template === id;
                return (
                  <button
                    key={id || "all"}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setFilters({ template: id })}
                    className={`mono min-h-9 cursor-pointer rounded-full border px-3.5 text-[13px] ${
                      on
                        ? "border-ink bg-ink text-surface"
                        : "border-line bg-surface hover:border-line-strong"
                    }`}
                  >
                    {id || "All"}
                  </button>
                );
              })}
            </div>
            <Select
              id="explorer-status"
              label="Status"
              prefix="Status"
              value={status}
              options={STATUS_OPTIONS}
              onChange={(v) => setFilters({ status: v })}
              className="!w-[200px] !bg-surface text-[13px]"
            />
          </div>
          {searchMsg ? (
            <p role="alert" className="m-0 border-b border-line px-4 py-3 text-sm text-red">
              {searchMsg}
            </p>
          ) : null}
          {requester || tx ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-[13px] text-muted">
              <span>Filtered by {requester ? "requester" : "tx"}</span>
              <span className="mono text-ink">{shortHex(requester || tx, 10, 8)}</span>
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setFilters({ requester: "", tx: "" });
                }}
                className="text-green-ink underline underline-offset-2"
              >
                Clear
              </button>
            </div>
          ) : null}

          <div className="overflow-x-auto" aria-busy={q.isFetching}>
            <table className="dt text-sm">
              <caption className="sr-only">On-chain receipts, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Job ID</th>
                  <th scope="col">Template</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="!text-right">
                    Duration
                  </th>
                  <th scope="col" className="!text-right">
                    Cost (USDG)
                  </th>
                  <th scope="col">Requester</th>
                  <th scope="col">Payment tx</th>
                  <th scope="col" className="!text-right">
                    Recorded
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <ReceiptRow key={r.job_id} r={r} />
                ))}
              </tbody>
            </table>
            {rows.length === 0 ? (
              <EmptyState loading={q.isPending} error={q.isError} filtered={filtered} />
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3.5">
            <span className="mono text-[13px] text-muted" aria-live="polite">
              {rows.length
                ? `Page ${page + 1} · rows ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + rows.length}${filtered ? " (filtered)" : ""} · refreshes every 15 s`
                : "—"}
            </span>
            <div className="mono flex items-center gap-1.5">
              <button
                type="button"
                disabled={page === 0}
                onClick={() => setCursors((c) => c.slice(0, -1))}
                className="flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-[13px] disabled:text-faint"
              >
                <PrevIcon /> Prev
              </button>
              <span className="rounded-full border border-ink bg-ink px-3.5 py-1.5 text-[13px] text-surface">
                {page + 1}
              </span>
              <button
                type="button"
                disabled={!q.data?.next_cursor}
                onClick={() => q.data?.next_cursor && setCursors((c) => [...c, q.data!.next_cursor!])}
                className="flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-[13px] disabled:text-faint"
              >
                Next <NextIcon />
              </button>
            </div>
          </div>
        </Frame>
      </section>
    </div>
  );
}

function ReceiptRow({ r }: { r: Receipt }) {
  const tag = r.template_version.includes("@") ? r.template_version.split("@")[1] : r.template_version;
  const payUrl = explorerUrl("tx", r.payment_tx);
  return (
    <tr>
      <td className="mono">
        <span className="flex items-center gap-1">
          <Link
            href={`/receipts/${r.job_id}`}
            className="text-ink underline decoration-line underline-offset-4"
          >
            {shortHex(r.job_id)}
          </Link>
          <CopyIconButton value={r.job_id} what="job ID" />
        </span>
      </td>
      <td className="mono">
        {r.template_id}
        <span className="text-muted">@{tag}</span>
      </td>
      <td>
        <Pill tone={r.status === "completed" ? "green" : "amber"}>{r.status}</Pill>
      </td>
      <td className="mono !text-right">{formatInt(r.duration_ms)} ms</td>
      <td className="mono !text-right">{padUsdg(r.cost_usdg, 6)}</td>
      <td className="mono text-muted">
        <span className="flex items-center gap-1">
          {shortHex(r.requester)}
          <CopyIconButton value={r.requester} what="requester address" />
        </span>
      </td>
      <td className="mono">
        {payUrl ? (
          <a
            href={payUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-green-ink"
          >
            {shortHex(r.payment_tx)} <ExternalIcon />
            <span className="sr-only">(opens Blockscout)</span>
          </a>
        ) : (
          shortHex(r.payment_tx)
        )}
      </td>
      <td className="mono !text-right text-muted">
        <time dateTime={r.recorded_at} title={r.recorded_at}>
          {timeAgo(r.recorded_at)}
        </time>
      </td>
    </tr>
  );
}

function EmptyState({ loading, error, filtered }: { loading: boolean; error: boolean; filtered: boolean }) {
  if (loading)
    return (
      <p className="m-0 px-6 py-12 text-center text-sm text-muted" role="status">
        Loading receipts…
      </p>
    );
  if (error)
    return (
      <div className="px-6 py-12 text-center" role="alert">
        <p className="m-0 mb-1 font-medium">The ExecPod API is unreachable.</p>
        <p className="m-0 text-sm text-muted">
          Receipts are read from the API&apos;s index of on-chain events. Try again shortly.
        </p>
      </div>
    );
  return (
    <div className="px-6 py-12 text-center" data-testid="explorer-empty">
      <p className="m-0 mb-1 font-medium">
        {filtered ? "No receipts match these filters." : "No receipts yet."}
      </p>
      <p className="m-0 text-sm text-muted">
        {filtered ? (
          "Clear a filter to see more."
        ) : (
          <>
            Receipts appear here once a paid job is recorded on-chain.{" "}
            <Link href="/playground" className="text-green-ink underline underline-offset-2">
              Run one in the Playground
            </Link>
            .
          </>
        )}
      </p>
    </div>
  );
}
