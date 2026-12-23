import { enabledModels, TEMPLATE_IDS, TEMPLATES } from "@execpod/shared/templates";
import { formatUsdg } from "@execpod/shared/money";
import { DEFAULT_JOB_FEE_BASE, pricePerSecBase } from "@execpod/shared/pricing";
import { receiptRegistryAbi } from "@execpod/shared/abi.generated";
import { PERMIT2_ADDRESS } from "@execpod/sdk";
import type { ReactNode } from "react";
import { env, explorerUrl } from "@/lib/env";
import { formatInt } from "@/lib/format";
import { fmtBytes } from "@/lib/input-check";
import { CopyIconButton } from "../ui/copy-button";
import { gpuLabel } from "@execpod/shared/gpus";

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="cut-s mb-6 bg-line p-px">
      <div className="cut-s overflow-x-auto bg-surface">
        <table className="dt text-sm [&_td]:whitespace-normal">
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  );
}

export function Unaudited() {
  return (
    <p className="mt-0 mb-5 rounded-md border border-amber-line bg-amber-wash px-5 py-4 text-[15px] leading-relaxed text-amber">
      <b className="font-semibold">Unaudited.</b> ExecPodReceiptRegistry has not been audited. It holds zero
      user funds: it has no payable functions and never moves tokens. Payments go from your wallet to the
      ExecPod revenue wallet through Permit2.
    </p>
  );
}

function Addr({ label, value }: { label: string; value: string | null }) {
  const url = value ? explorerUrl("address", value) : null;
  return (
    <tr>
      <td>{label}</td>
      <td className="mono">
        {value && url ? (
          <span className="inline-flex flex-wrap items-center gap-1.5 break-all">
            <a href={url} target="_blank" rel="noopener noreferrer" className="text-green-ink">
              {value}
            </a>
            <CopyIconButton value={value} what={label} />
          </span>
        ) : (
          <span className="text-muted">[CONTRACT_ADDRESS] (not deployed on this network yet)</span>
        )}
      </td>
    </tr>
  );
}

export function ContractAddresses() {
  return (
    <Table head={["Contract", `${env.chainName} (${env.chainId})`]}>
      <Addr label="ExecPodReceiptRegistry" value={env.registry} />
      <Addr label={env.isTestnet ? "USDG (MockUSDG, test only, no value)" : "USDG"} value={env.usdg} />
      <Addr label="Permit2" value={PERMIT2_ADDRESS} />
    </Table>
  );
}

/** Functions and events of the registry ABI, from the compiled artifact. */
export function AbiSummary() {
  const items = receiptRegistryAbi.filter(
    (i) => i.type === "function" || i.type === "event" || i.type === "error",
  );
  const sig = (i: (typeof items)[number]) =>
    `${i.name}(${("inputs" in i ? i.inputs : []).map((p) => `${p.type}${p.name ? ` ${p.name}` : ""}`).join(", ")})`;
  return (
    <>
      <Table head={["Kind", "Signature", ""]}>
        {items.map((i) => (
          <tr key={`${i.type}-${sig(i)}`}>
            <td className="mono text-muted">{i.type === "function" ? i.stateMutability : i.type}</td>
            <td className="mono text-[13px]">{sig(i)}</td>
            <td className="mono text-muted text-[13px]">
              {i.type === "function" && "outputs" in i && i.outputs.length
                ? `→ ${i.outputs.map((o) => o.type).join(", ")}`
                : ""}
            </td>
          </tr>
        ))}
      </Table>
      <details className="mb-6">
        <summary className="cursor-pointer text-sm text-green-ink">Full ABI (JSON)</summary>
        <div className="relative mt-3">
          <div className="absolute top-2 right-2">
            <CopyIconButton value={JSON.stringify(receiptRegistryAbi)} what="ABI" />
          </div>
          <pre className="mono max-h-96 overflow-auto rounded-md border border-line bg-page px-5 py-4 text-xs leading-[1.6]">
            {JSON.stringify(receiptRegistryAbi, null, 2)}
          </pre>
        </div>
      </details>
    </>
  );
}

const PARAM_NOTE = (s: {
  type: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  enum?: string[];
  default?: unknown;
}) => {
  const range =
    s.enum?.join(" | ") ??
    (s.minimum !== undefined || s.maximum !== undefined || s.exclusiveMinimum !== undefined
      ? `${s.minimum ?? `>${s.exclusiveMinimum}`} – ${s.maximum ?? "∞"}`
      : s.type);
  return `${range} (default ${JSON.stringify(s.default)})`;
};

/** Template caps from packages/shared/src/templates.json, the file the API and the workers both read. */
export function LimitsTable() {
  return (
    <>
      <Table head={["", ...TEMPLATE_IDS]}>
        {(
          [
            ["Version", (id) => TEMPLATES[id].version],
            ["GPU", (id) => `${gpuLabel(TEMPLATES[id].gpu_type)} (${TEMPLATES[id].gpu_type})`],
            ["Price per second", (id) => `${formatUsdg(pricePerSecBase(TEMPLATES[id].gpu_type))} USDG`],
            ["Flat fee per charged job", () => `${formatUsdg(DEFAULT_JOB_FEE_BASE)} USDG`],
            ["Model", (id) => enabledModels(TEMPLATES[id]).join(", ")],
            ["Max input", (id) => fmtBytes(TEMPLATES[id].max_input_bytes)],
            ["Max items", (id) => formatInt(TEMPLATES[id].max_items)],
            [
              "max_seconds range",
              (id) => `${TEMPLATES[id].min_timeout_sec} – ${formatInt(TEMPLATES[id].hard_cap_sec)} s`,
            ],
            [
              "Token limits",
              (id) =>
                Object.entries(TEMPLATES[id].limits ?? {})
                  .map(([k, v]) => `${k} ${formatInt(Number(v))}`)
                  .join(", ") || "—",
            ],
          ] as const satisfies readonly (readonly [string, (id: (typeof TEMPLATE_IDS)[number]) => string])[]
        ).map(([k, f]) => (
          <tr key={k}>
            <td className="text-muted">{k}</td>
            {TEMPLATE_IDS.map((id) => (
              <td key={id} className="mono text-[13px]">
                {f(id)}
              </td>
            ))}
          </tr>
        ))}
      </Table>
      {TEMPLATE_IDS.map((id) => (
        <div key={id}>
          <h3 id={`params-${id}`} className="mt-8 mb-3 scroll-mt-24 text-lg font-semibold">
            <code className="mono">{id}</code> params
          </h3>
          <Table head={["Param", "Allowed values"]}>
            {Object.entries(TEMPLATES[id].params).map(([k, s]) => (
              <tr key={k}>
                <td className="mono">{k}</td>
                <td className="mono text-[13px] text-muted">
                  {PARAM_NOTE(s as Parameters<typeof PARAM_NOTE>[0])}
                </td>
              </tr>
            ))}
          </Table>
        </div>
      ))}
    </>
  );
}
