"use client";

import { enabledModels, TEMPLATE_IDS, TEMPLATES, type TemplateId } from "@execpod/shared/templates";
import { formatUsdg, isUsdgString, parseUsdg } from "@execpod/shared/money";
import { DEFAULT_JOB_FEE_BASE, pricePerSecBase } from "@execpod/shared/pricing";
import { quoteResponseSchema } from "@execpod/shared/schemas/api";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useQuery } from "@tanstack/react-query";
import { Suspense, useEffect, useMemo, useState, type ChangeEvent } from "react";
import type { Address } from "viem";
import { useSwitchChain } from "wagmi";
import { apiJson, getTemplates, type TemplateInfo } from "@/lib/api";
import { env } from "@/lib/env";
import { formatInt } from "@/lib/format";
import { checkInput, fmtBytes } from "@/lib/input-check";
import { SAMPLES } from "@/lib/samples";
import { curlSnippet, mcpSnippet, sdkSnippet } from "@/lib/snippets";
import { CopyButton } from "../ui/copy-button";
import { Frame, PanelHeader } from "../ui/frame";
import { Select } from "../ui/select";
import { Dot } from "../ui/pill";
import { TabList } from "../ui/tabs";
import { ResultPanel } from "./result";
import { RunPanel } from "./run-panel";
import { usePaidRun } from "./use-paid-run";
import { gpuDetail, gpuLabel } from "@execpod/shared/gpus";

type ParamSpec = {
  type: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  default?: unknown;
  enum?: string[];
};
const DEFAULT_MAX_SECONDS: Record<TemplateId, number> = {
  // Loading the 7B model alone takes 93 to 109 s, and a job that hits its limit is still charged.
  "batch-inference": 300,
  embedding: 60,
  "light-finetune": 600,
};
const MODES = [
  { id: "sample", label: "Sample" },
  { id: "paste", label: "Paste" },
  { id: "upload", label: "Upload file" },
] as const;
const CODE_TABS = [
  { id: "curl", label: "cURL" },
  { id: "sdk", label: "SDK (TS)" },
  { id: "mcp", label: "MCP tool" },
] as const;
const PLACEHOLDER: Record<TemplateId, string> = {
  "batch-inference": '{"id": "q1", "prompt": "…"}',
  embedding: '{"texts": ["first text", "second text"]}',
  "light-finetune": '{"prompt": "…", "completion": "…"}',
};

/** Template info from the API; while it is unreachable, the same spec from templates.json (quotes need the API). */
function localInfo(id: TemplateId): TemplateInfo {
  const t = TEMPLATES[id];
  const p = pricePerSecBase(t.gpu_type);
  return {
    template_id: id,
    version: t.version,
    gpu_type: t.gpu_type,
    price_per_sec_usdg: formatUsdg(p),
    price_per_sec_base_units: p.toString(),
    job_fee_usdg: formatUsdg(DEFAULT_JOB_FEE_BASE),
    hard_cap_sec: t.hard_cap_sec,
    min_timeout_sec: t.min_timeout_sec,
    max_input_bytes: t.max_input_bytes,
    max_items: t.max_items,
    models: enabledModels(t),
    params_schema: { type: "object", properties: t.params },
  };
}

const specsOf = (info: TemplateInfo) => (info.params_schema.properties ?? {}) as Record<string, ParamSpec>;
const defaults = (info: TemplateInfo) =>
  Object.fromEntries(Object.entries(specsOf(info)).map(([k, s]) => [k, s.default]));

function paramError(s: ParamSpec, v: unknown): string | null {
  if (s.type !== "integer" && s.type !== "number") return null;
  if (typeof v !== "number" || Number.isNaN(v)) return "required";
  if (s.type === "integer" && !Number.isInteger(v)) return "whole number";
  if (s.minimum !== undefined && v < s.minimum) return `min ${s.minimum}`;
  if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) return `> ${s.exclusiveMinimum}`;
  if (s.maximum !== undefined && v > s.maximum) return `max ${s.maximum}`;
  return null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function Playground() {
  const templates = useQuery({ queryKey: ["templates"], queryFn: getTemplates, retry: 1 });
  const apiDown = templates.isError;
  const infoFor = (id: TemplateId) =>
    templates.data?.templates.find((t) => t.template_id === id) ?? localInfo(id);

  const [tpl, setTpl] = useState<TemplateId>("batch-inference");
  const info = infoFor(tpl);
  const [model, setModel] = useState(info.models[0] ?? "");
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("sample");
  const [pasted, setPasted] = useState("");
  const [uploaded, setUploaded] = useState<{ name: string; text: string; tooBig: boolean } | null>(null);
  const [params, setParams] = useState<Record<string, unknown>>(() => defaults(localInfo("batch-inference")));
  const [maxUsdg, setMaxUsdg] = useState("0.50");
  const [maxSeconds, setMaxSeconds] = useState(DEFAULT_MAX_SECONDS["batch-inference"]);
  const [codeTab, setCodeTab] = useState<(typeof CODE_TABS)[number]["id"]>("curl");

  const pick = (id: TemplateId) => {
    const next = infoFor(id);
    setTpl(id);
    setModel(next.models[0] ?? "");
    setParams(defaults(next));
    setMaxSeconds(DEFAULT_MAX_SECONDS[id]);
    setUploaded(null);
    setPasted("");
  };
  // When the API answers with its own allowlist, keep the selected model valid.
  const activeModel = info.models.includes(model) ? model : (info.models[0] ?? "");

  const input = mode === "sample" ? SAMPLES[tpl] : mode === "paste" ? pasted : (uploaded?.text ?? "");
  const check = useMemo(
    () =>
      uploaded?.tooBig && mode === "upload"
        ? { bytes: 0, items: 0, error: `File is larger than ${fmtBytes(info.max_input_bytes)}.` }
        : checkInput(tpl, input, { maxBytes: info.max_input_bytes, maxItems: info.max_items }),
    [tpl, input, info.max_input_bytes, info.max_items, uploaded, mode],
  );

  const specs = specsOf(info);
  const paramErrors = Object.fromEntries(
    Object.entries(specs).map(([k, s]) => [k, paramError(s, params[k])]),
  );
  const usdgError = !isUsdgString(maxUsdg)
    ? "USDG amount, up to 6 decimals"
    : parseUsdg(maxUsdg) === 0n
      ? "must be above 0"
      : null;
  const secondsError =
    !Number.isInteger(maxSeconds) || maxSeconds < info.min_timeout_sec
      ? `min ${info.min_timeout_sec}`
      : maxSeconds > info.hard_cap_sec
        ? `hard cap ${info.hard_cap_sec}`
        : null;
  const formOk =
    !check.error &&
    !usdgError &&
    !secondsError &&
    Object.values(paramErrors).every((e) => !e) &&
    Boolean(activeModel);

  const req = { templateId: tpl, model: activeModel, params, maxUsdg, maxSeconds };
  const live = JSON.stringify({ ...req, input });
  const quoteKey = useDebounced(live, 400);
  const quote = useQuery({
    queryKey: ["quote", quoteKey],
    enabled: formOk && !apiDown,
    retry: 0,
    queryFn: () => {
      const q = JSON.parse(quoteKey) as typeof req & { input: string };
      const bytes = new TextEncoder().encode(q.input).length;
      const items = checkInput(q.templateId, q.input, { maxBytes: Infinity, maxItems: Infinity }).items;
      return apiJson("/v1/quote", quoteResponseSchema, {
        method: "POST",
        body: JSON.stringify({
          template_id: q.templateId,
          model: q.model,
          params: q.params,
          max_seconds: q.maxSeconds,
          max_usdg: q.maxUsdg,
          ...(bytes <= 256 * 1024 ? { input: q.input } : { input_size_bytes: bytes, item_count: items }),
        }),
      });
    },
  });
  const stale = quoteKey !== live;
  const jobFee = quote.data?.job_fee_usdg ?? info.job_fee_usdg ?? "0";
  const hasFee = Number(jobFee) > 0;
  const q = formOk && !stale ? quote.data : quote.data && formOk ? quote.data : undefined;

  const usdg = (templates.data?.usdg_address as Address | null | undefined) ?? env.usdg;
  const paid = usePaidRun(usdg, maxUsdg);
  const { openConnectModal } = useConnectModal();
  const { switchChain, isPending: switching } = useSwitchChain();

  const snippet =
    codeTab === "curl" ? curlSnippet(req) : codeTab === "sdk" ? sdkSnippet(req) : mcpSnippet(req);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > info.max_input_bytes) return setUploaded({ name: f.name, text: "", tooBig: true });
    setUploaded({ name: f.name, text: await f.text(), tooBig: false });
  }

  const capNum = Number(maxUsdg) || 0;
  const pct = (v?: string) =>
    v && capNum ? `${Math.min(100, (Number(v) / capNum) * 100).toFixed(1)}%` : "0%";
  const quoteStatus = apiDown
    ? "API unreachable"
    : !formOk
      ? "fix the input"
      : stale || quote.isFetching
        ? "updating…"
        : quote.isError
          ? "quote failed"
          : q
            ? "up to date"
            : "—";

  return (
    <section className="mx-auto grid max-w-[1240px] grid-cols-1 items-start gap-6 px-6 pb-24 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      {/* ------------------------------------------------------------ configure */}
      {/* Separate Suspense boundaries let React hydrate panel by panel and yield in between (TBT). */}
      <Suspense>
        <Frame>
          <PanelHeader title="Configure job" aside={<span className="lbl">Step 1 of 2</span>} />
          <div className="flex flex-col gap-7 p-6">
            <fieldset className="m-0 border-0 p-0">
              <legend className="lbl mb-3">Template</legend>
              <div
                role="radiogroup"
                aria-label="Template"
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
              >
                {TEMPLATE_IDS.map((id) => {
                  const t = infoFor(id);
                  const on = id === tpl;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => pick(id)}
                      className={`flex min-h-24 cursor-pointer flex-col gap-2.5 rounded-lg border p-3.5 text-left ${
                        on ? "border-green bg-green-wash" : "border-line bg-surface hover:border-line-strong"
                      }`}
                    >
                      <span className="mono text-sm font-medium">{id}</span>
                      <span className="mono flex w-full justify-between text-xs text-muted">
                        <span title={gpuDetail(t.gpu_type)}>{gpuLabel(t.gpu_type)}</span>
                        <span>{t.price_per_sec_usdg}/s</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="flex flex-col gap-2">
              <label className="lbl" htmlFor="model">
                Model
              </label>
              {info.models.length > 1 ? (
                <Select
                  id="model"
                  label="Model"
                  value={activeModel}
                  options={info.models.map((m) => ({ value: m }))}
                  onChange={setModel}
                />
              ) : (
                <input id="model" readOnly className="inp mono" value={activeModel} />
              )}
              <span className="text-[13px] text-muted">
                One approved model per template in v1. Others are rejected before payment.
              </span>
            </div>

            <div>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
                <span className="lbl" id="input-label">
                  Input
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby="input-label"
                  className="flex gap-1 rounded-lg bg-wash p-[3px]"
                >
                  {MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={mode === m.id}
                      onClick={() => setMode(m.id)}
                      className={`min-h-8 rounded-md px-3 text-[13px] ${
                        mode === m.id ? "bg-surface font-medium" : "text-muted hover:text-ink"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              {mode === "sample" ? (
                <pre
                  tabIndex={0}
                  aria-label="Sample input"
                  className="mono inp max-h-56 overflow-auto !p-3.5 text-[13px] leading-[1.7] whitespace-pre-wrap"
                >
                  {SAMPLES[tpl]}
                </pre>
              ) : mode === "paste" ? (
                <textarea
                  aria-label="Paste input"
                  aria-invalid={Boolean(check.error) && pasted.length > 0}
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  placeholder={PLACEHOLDER[tpl]}
                  spellCheck={false}
                  className="mono inp min-h-40 !p-3.5 text-[13px] leading-[1.7]"
                />
              ) : (
                <label className="inp flex min-h-32 cursor-pointer flex-col items-center justify-center gap-1.5 border-dashed text-center text-sm text-muted">
                  <input
                    type="file"
                    accept={tpl === "embedding" ? ".json,application/json" : ".jsonl,.json"}
                    className="sr-only"
                    onChange={onFile}
                  />
                  <span className="text-ink">{uploaded ? uploaded.name : "Choose a file"}</span>
                  <span className="mono text-xs">
                    {tpl === "embedding" ? "JSON" : "JSONL"} · up to {fmtBytes(info.max_input_bytes)} ·
                    checked in your browser first
                  </span>
                </label>
              )}
              <div
                className={`mono mt-2.5 text-xs ${check.error && input ? "text-red" : "text-muted"}`}
                role={check.error && input ? "alert" : undefined}
                data-testid="input-meta"
              >
                {check.error && (input || uploaded?.tooBig)
                  ? check.error
                  : `${formatInt(check.items)} ${tpl === "embedding" ? "texts" : "rows"} · ${fmtBytes(check.bytes)} · limit ${fmtBytes(info.max_input_bytes)} / ${formatInt(info.max_items)} items`}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              {Object.entries(specs).map(([k, s]) => (
                <div key={k} className="flex flex-col gap-2">
                  <label className="lbl" htmlFor={`p-${k}`}>
                    {k}
                  </label>
                  {s.type === "boolean" || s.enum ? (
                    <Select
                      id={`p-${k}`}
                      label={k}
                      value={String(params[k])}
                      options={(s.enum ?? ["true", "false"]).map((o) => ({ value: String(o) }))}
                      onChange={(v) => setParams({ ...params, [k]: s.type === "boolean" ? v === "true" : v })}
                    />
                  ) : (
                    <input
                      id={`p-${k}`}
                      type="number"
                      inputMode="decimal"
                      className="inp mono"
                      aria-invalid={Boolean(paramErrors[k])}
                      aria-describedby={`p-${k}-hint`}
                      min={s.minimum}
                      max={s.maximum}
                      step={s.type === "integer" ? 1 : "any"}
                      value={
                        typeof params[k] === "number" && !Number.isNaN(params[k]) ? String(params[k]) : ""
                      }
                      onChange={(e) =>
                        setParams({
                          ...params,
                          [k]: e.target.value === "" ? Number.NaN : Number(e.target.value),
                        })
                      }
                    />
                  )}
                  <span
                    id={`p-${k}-hint`}
                    className={`mono text-[11px] ${paramErrors[k] ? "text-red" : "text-muted"}`}
                  >
                    {paramErrors[k] ??
                      (s.minimum !== undefined || s.maximum !== undefined
                        ? `${s.minimum ?? s.exclusiveMinimum ?? ""}–${s.maximum ?? ""}`
                        : "\u00a0")}
                  </span>
                </div>
              ))}
              <div className="flex flex-col gap-2">
                <label className="lbl" htmlFor="max-usdg">
                  max_usdg
                </label>
                <div className="relative">
                  <input
                    id="max-usdg"
                    inputMode="decimal"
                    className="inp mono !border-green !bg-surface pr-14"
                    aria-invalid={Boolean(usdgError)}
                    aria-describedby="max-usdg-hint"
                    value={maxUsdg}
                    onChange={(e) => setMaxUsdg(e.target.value.trim())}
                  />
                  <span className="mono pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted">
                    USDG
                  </span>
                </div>
                <span
                  id="max-usdg-hint"
                  className={`mono text-[11px] ${usdgError ? "text-red" : "text-muted"}`}
                >
                  {usdgError ?? "signed ceiling"}
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <label className="lbl" htmlFor="max-seconds">
                  max_seconds
                </label>
                <div className="relative">
                  <input
                    id="max-seconds"
                    type="number"
                    className="inp mono !border-green !bg-surface pr-12"
                    aria-invalid={Boolean(secondsError)}
                    aria-describedby="max-seconds-hint"
                    min={info.min_timeout_sec}
                    max={info.hard_cap_sec}
                    value={Number.isNaN(maxSeconds) ? "" : maxSeconds}
                    onChange={(e) =>
                      setMaxSeconds(e.target.value === "" ? Number.NaN : Number(e.target.value))
                    }
                  />
                  <span className="mono pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted">
                    sec
                  </span>
                </div>
                <span
                  id="max-seconds-hint"
                  className={`mono text-[11px] ${secondsError ? "text-red" : "text-muted"}`}
                >
                  {secondsError ?? `${info.min_timeout_sec}–${formatInt(info.hard_cap_sec)}`}
                </span>
              </div>
            </div>
            <p className="m-0 -mt-3 text-[13px] leading-normal text-muted">
              Your wallet signs <b className="font-semibold text-ink">max_usdg</b> as a ceiling. You are
              charged for metered seconds{hasFee ? ` plus a flat ${jobFee} USDG per job` : ""}, and the unused
              amount is never charged. Failed jobs cost nothing.
            </p>
            {/* At the bottom so that, when it appears after the templates request fails, nothing above it moves (CLS). */}
            {apiDown ? (
              <p
                role="alert"
                className="m-0 rounded-md border border-amber-line bg-amber-wash px-4 py-3 text-sm text-amber"
              >
                The ExecPod API is unreachable. Showing the template spec from templates.json; quotes and runs
                need the API.
              </p>
            ) : null}
          </div>
        </Frame>
      </Suspense>

      {/* ------------------------------------------------------------ right column */}
      <div className="flex min-w-0 flex-col gap-6">
        <Suspense>
          <Frame>
            <PanelHeader
              title="Live quote"
              aside={
                <span className="mono flex items-center gap-1.5 text-xs text-muted" aria-live="polite">
                  <Dot tone={quote.isError ? "red" : quoteStatus === "up to date" ? "green" : "neutral"} />
                  {quoteStatus}
                </span>
              }
            />
            <div className="p-6" data-testid="quote">
              {quote.isError && formOk ? (
                <p role="alert" className="m-0 mb-4 text-sm text-red">
                  {quote.error.message}
                </p>
              ) : null}
              <div className="mb-1.5 flex items-baseline gap-2.5">
                <span className="mono text-4xl tracking-[-0.02em]" data-testid="quote-est">
                  {q ? `≈ ${q.estimated_cost_usdg}` : "—"}
                </span>
                <span className="mono text-muted">USDG</span>
              </div>
              <div className="mb-5 text-sm text-muted">
                {q
                  ? `Estimated for this input. Worst case is capped at ${q.worst_case_cost_usdg} USDG.`
                  : "Free. No wallet needed."}
                {q && !q.estimate_measured ? " Estimate coefficients are not benchmarked yet." : ""}
              </div>
              <div className="relative mb-2 h-2 rounded bg-wash" aria-hidden="true">
                <div
                  className="absolute inset-y-0 left-0 rounded bg-green"
                  style={{ width: pct(q?.estimated_cost_usdg) }}
                />
                <div
                  className="absolute -inset-y-1 w-0.5 bg-amber"
                  style={{ left: pct(q?.worst_case_cost_usdg) }}
                />
              </div>
              <div className="mono mb-5 flex justify-between text-xs text-muted">
                <span>0</span>
                <span className="text-amber">worst case</span>
                <span>cap {maxUsdg}</span>
              </div>
              <dl className="mono m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-y-2.5 border-t border-dashed border-line pt-4.5 text-[13px]">
                {(
                  [
                    ["GPU", gpuLabel(info.gpu_type)],
                    ["Price per second", `${q?.price_per_sec_usdg ?? info.price_per_sec_usdg} USDG`],
                    ...(hasFee ? [["Flat fee per job", `${jobFee} USDG`] as const] : []),
                    ["Model load (billed)", q ? `${q.estimated_load_sec} s` : "—"],
                    ["Run", q ? `${q.estimated_run_sec} s` : "—"],
                    ["Effective timeout", q ? `${q.effective_timeout_sec} s` : "—"],
                    ["Quote expires", q ? new Date(q.expires_at).toLocaleTimeString() : "—"],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted">{k}</dt>
                    <dd className="m-0 text-right">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </Frame>
        </Suspense>

        <Suspense>
          <Frame>
            <div className="flex items-center justify-between gap-2 border-b border-line py-2 pr-2 pl-4">
              <TabList
                tabs={CODE_TABS}
                value={codeTab}
                onChange={setCodeTab}
                label="Code snippets"
                idPrefix="code"
              />
              <CopyButton value={snippet} label="Copy snippet" />
            </div>
            <pre
              id="code-panel"
              role="tabpanel"
              tabIndex={0}
              aria-labelledby={`code-tab-${codeTab}`}
              className="mono min-h-44 overflow-x-auto px-6 py-5 text-[13px] leading-[1.7]"
            >
              {snippet}
            </pre>
          </Frame>
        </Suspense>

        <Suspense>
          <RunPanel
            phase={paid.phase}
            flow={paid.flow}
            maxUsdg={maxUsdg}
            balance={paid.balance}
            readError={paid.readError}
            canRun={formOk && !apiDown}
            switching={switching}
            onConnect={() => openConnectModal?.()}
            onSwitch={() => switchChain({ chainId: env.chainId })}
            onApprove={paid.approve}
            onFaucet={paid.faucet}
            onRun={() =>
              paid.run(
                { ...req, input },
                { perSec: BigInt(info.price_per_sec_base_units), fee: parseUsdg(jobFee) },
              )
            }
            onReset={paid.reset}
          />
        </Suspense>

        {paid.flow.kind === "success" ? <ResultPanel job={paid.flow.job} output={paid.flow.output} /> : null}
      </div>
    </section>
  );
}
