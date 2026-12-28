import { CopyButton } from "@/components/ui/copy-button";
import { ExternalIcon } from "@/components/ui/icons";
import { Pill } from "@/components/ui/pill";
import { env, explorerUrl } from "@/lib/env";

/**
 * The official token contract address (CA). The landing page renders it only when NEXT_PUBLIC_TOKEN_ADDRESS
 * is set. No price, chart or buy link: the token has no role in the product.
 */
export function TokenCa({ address }: { address: string }) {
  const url = explorerUrl("address", address);
  const name = env.tokenSymbol ? `$${env.tokenSymbol}` : null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-12 gap-y-7">
      <div className="min-w-0 flex-[1_1_320px]">
        <div className="eyebrow mb-3.5">TOKEN</div>
        <h2 id="token-title" className="h-display m-0 mb-3 text-[clamp(28px,3vw,40px)] leading-[1.08]">
          {name ?? "Token"} contract address
        </h2>
        <p className="m-0 max-w-[460px] text-[15px] leading-relaxed text-muted">
          You do not need {name ?? "the token"} to use ExecPod. Jobs are paid in USDG only.
        </p>
      </div>
      <div className="min-w-0 flex-[1.2_1_420px]">
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="lbl">{env.chainName}</span>
          <Pill tone="green">official CA</Pill>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-page px-4 py-3">
          <span className="mono min-w-0 text-sm break-all">{address}</span>
          <span className="flex items-center gap-3">
            <CopyButton value={address} />
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-green-ink underline underline-offset-2"
              >
                Explorer <ExternalIcon />
              </a>
            ) : null}
          </span>
        </div>
        <p className="mt-3 mb-0 text-[13px] leading-relaxed text-muted">
          This is the only official address. Check every character before you use it.
        </p>
      </div>
    </div>
  );
}
