import { enabledModels, TEMPLATE_IDS, TEMPLATES } from "@execpod/shared/templates";
import Image from "next/image";
import { HeroPreview } from "@/components/landing/hero-preview";
import { ScrollReveal } from "@/components/landing/scroll-reveal";
import { Telemetry } from "@/components/landing/telemetry";
import { TokenCa } from "@/components/landing/token-ca";
import { VerifyLive } from "@/components/landing/verify-live";
import { LinkButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Frame } from "@/components/ui/frame";
import { NoMark, PlusIcon, YesMark } from "@/components/ui/icons";
import { SectionHeader } from "@/components/ui/section";
import { env, MCP_PACKAGE } from "@/lib/env";
import { EXAMPLE } from "@/lib/examples";
import { formatInt } from "@/lib/format";
import { gpuDetail, gpuLabel } from "@execpod/shared/gpus";

/** Scroll-reveal classes (globals.css, played by ScrollReveal); i staggers cards in the same row. */
const reveal = (i = 0) => `reveal reveal-d${i % 4}`;

// Section 13 copy is used verbatim; numbers come from templates.json and the pricing code.
const CARDS = {
  "batch-inference": {
    img: "/images/template-batch-inference.webp",
    alt: "Paper sheets flowing through a white block",
    input: "JSONL prompt array, model ID (Llama / Qwen / small vision), max_tokens, temperature.",
    output: "JSONL completions + token and item counts.",
  },
  embedding: {
    img: "/images/template-embedding.webp",
    alt: "Clusters of white and green spheres",
    input: "JSON array of texts + embedding model ID (BGE / E5).",
    output: "Vector array (JSON or compressed .npy URL) + vector dimensions.",
  },
  "light-finetune": {
    img: "/images/template-light-finetune.webp",
    alt: "White sculpture on a turntable beside a tuning dial",
    input: "Size-capped JSONL dataset, base model ID, LoRA config (epochs, rank, lr).",
    output: "LoRA adapter weights URL/CID + training loss metrics under strict VRAM and time caps.",
  },
} as const;

const STEPS = [
  {
    n: "01 · FREE",
    t: "Quote",
    d: (
      <>
        Call <C>/v1/quote</C> with a template and payload size to estimate runtime and worst-case USDG cost.
      </>
    ),
  },
  {
    n: "02 · x402",
    t: "Authorize cap",
    d: (
      <>
        Submit <C>/v1/jobs</C> with <C>max_usdg</C>. Your agent wallet authorizes up to that cap in USDG via
        x402.
      </>
    ),
  },
  {
    n: "03 · RUNPOD",
    t: "Serverless run",
    d: (
      <>
        A locked, versioned worker image starts on a Runpod serverless GPU, runs only that template, meters
        exact duration, and scales back to zero.
      </>
    ),
  },
  {
    n: "04 · ON-CHAIN",
    t: "Settle & verify",
    d: (
      <>
        Actual GPU seconds plus a flat {EXAMPLE.jobFeeUsdg} USDG are settled. Infra errors charge $0.
        Input/output hashes and cost are written to ExecPodReceiptRegistry.
      </>
    ),
    hi: true,
  },
];

const COMPARE: [string, string, string][] = [
  ["What you buy", "GPU hours", "A finished job output"],
  ["Idle time", "Billed while the pod is up", "Not billed"],
  ["Setup", "Pods, SSH, images, shutdown", "One API call or MCP tool"],
  ["Spend limit", "Prepaid balance", "Signed USDG cap per job"],
  ["Infra failure", "Depends on provider", "$0, no settlement"],
  ["Proof of run", "Provider dashboard", `Receipt hash on ${env.chainName.replace(" Testnet", "")}`],
];

const FAQ: [string, string][] = [
  [
    "Do I need to manage GPU pods or SSH?",
    "No. You send a template ID, input payload, and max_usdg cap. A Runpod serverless GPU worker starts for the job and scales back to zero when the queue is empty.",
  ],
  [
    "What happens if a job uses less than my max_usdg cap?",
    `You pay for the exact GPU seconds consumed plus a flat ${EXAMPLE.jobFeeUsdg} USDG per job. Unused authorization is never charged.`,
  ],
  ["What if the worker crashes?", "Infrastructure or worker failures settle at $0 USDG."],
  [
    "Is the compute trustless?",
    "No. GPUs run on managed Runpod serverless infrastructure. ExecPod writes verifiable execution receipts (input hash, output hash, duration, cost) to Robinhood Chain.",
  ],
  [
    "Can I test without connecting a wallet?",
    "Yes. Both the Browser Playground (quotes and API/MCP snippets) and the Live Receipt Explorer work in read-only mode without a wallet.",
  ],
  [
    "Does my agent wallet need ETH for gas?",
    "Only for a one-time USDG approval to Permit2, unless gas-sponsored approval is enabled. Job payments themselves are settled by the ExecPod facilitator.",
  ],
  [
    "How do I verify a receipt?",
    "Open /receipts/<job_id>. It compares the API record with ExecPodReceiptRegistry on Robinhood Chain and links the USDG payment transaction.",
  ],
];

function C({ children }: { children: React.ReactNode }) {
  return <span className="mono text-ink">{children}</span>;
}

function MiniPanel({ children }: { children: React.ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className="mono flex h-[132px] flex-col justify-center gap-2.5 rounded-lg border border-line bg-page px-5 py-4 text-xs"
    >
      {children}
    </div>
  );
}
const Row = ({ k, v, tone }: { k: string; v: React.ReactNode; tone?: "green" | "amber" }) => (
  <div className="flex justify-between gap-3">
    <span className="text-muted">{k}</span>
    <span className={tone === "green" ? "text-green-ink" : tone === "amber" ? "text-amber" : "text-ink"}>
      {v}
    </span>
  </div>
);

export default function Landing() {
  const ticker = [
    ...TEMPLATE_IDS.map((id) => ({ a: id, b: gpuLabel(TEMPLATES[id].gpu_type) })),
    ...TEMPLATE_IDS.map((id) => ({ a: enabledModels(TEMPLATES[id])[0]!.split("/")[1]!, b: id })),
    { a: "USDG", b: "6 decimals" },
    { a: "x402", b: "upto scheme" },
    { a: "chainId", b: String(env.chainId) },
  ];
  return (
    <>
      {/* HERO IMAGE */}
      <div className="relative -mb-10 h-[clamp(220px,44vw,620px)] w-full overflow-hidden">
        <Image
          src="/images/hero-mark.webp"
          alt="ExecPod logo as a white and green sculpture in a misty meadow"
          fill
          priority
          fetchPriority="high"
          sizes="100vw"
          className="object-cover [mask-image:linear-gradient(to_bottom,#000_0%,#000_55%,transparent_100%)]"
          style={{ objectPosition: "60% 38%" }}
        />
      </div>

      {/* HERO */}
      <section
        id="top"
        className="relative mx-auto flex max-w-[1240px] flex-wrap items-center gap-14 px-6 pb-22"
      >
        <div className="flex min-w-0 flex-[1.15_1_440px] flex-col gap-6">
          <div className="mono text-xs tracking-[0.12em] text-muted">
            SERVERLESS GPU FOR AI AGENTS · ROBINHOOD CHAIN
          </div>
          <h1 className="h-display m-0 text-[clamp(40px,4.8vw,62px)] leading-[1.02] tracking-[-0.025em]">
            Pay per GPU second.
            <br />
            <span className="text-faint">Never rent idle pods.</span>
          </h1>
          <p className="m-0 max-w-[520px] text-lg leading-relaxed text-muted">
            ExecPod runs locked AI compute templates on Runpod serverless GPUs. Agents authorize a USDG cap
            via x402, pay only for exact seconds used, and get an on-chain receipt hash.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <LinkButton href="/playground">Launch Playground</LinkButton>
            <LinkButton href="/explorer" variant="quiet">
              View Receipt Explorer
            </LinkButton>
          </div>
          <div className="cut-s bg-line p-px max-w-[420px]">
            <div className="cut-s mono flex items-center gap-3 bg-surface py-2 pr-2 pl-4 text-sm">
              <span className="text-green-ink" aria-hidden="true">
                $
              </span>
              <code className="flex-1">npx -y {MCP_PACKAGE}</code>
              <CopyButton value={`npx -y ${MCP_PACKAGE}`} label="Copy install command" />
            </div>
          </div>
        </div>
        <div className="min-w-0 flex-[1_1_520px]">
          <HeroPreview example={EXAMPLE} />
        </div>
      </section>

      {/* TICKER (decorative; the same facts appear in the sections below) */}
      <div className="tick-mask overflow-hidden border-y border-line" aria-hidden="true">
        <div className="mono flex w-max animate-tick text-[13px] text-muted">
          {[...ticker, ...ticker].map((k, i) => (
            <div
              key={i}
              className="flex items-center gap-2.5 border-r border-line px-7 py-4 whitespace-nowrap"
            >
              <span className="text-ink">{k.a}</span>
              <span>{k.b}</span>
            </div>
          ))}
        </div>
      </div>

      <ScrollReveal />

      {/* HOW IT WORKS */}
      <section aria-labelledby="how" className="mx-auto max-w-[1240px] px-6 pt-28">
        <SectionHeader
          id="how"
          eyebrow="FLOW"
          title="How execution works"
          lead="Four steps from request to receipt. Quoting is free, and nothing is charged until a job actually runs."
        />
        <Frame className="!bg-line">
          <ol className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-px p-0">
            {STEPS.map((s, i) => (
              <li
                key={s.n}
                className={`${reveal(i)} flex flex-col gap-3.5 p-7 ${s.hi ? "bg-green-wash" : "bg-surface"}`}
              >
                <div className={`mono text-[13px] ${s.hi ? "text-green-ink" : "text-muted"}`}>{s.n}</div>
                <h3 className="m-0 text-xl font-semibold">{s.t}</h3>
                <p className="m-0 text-[15px] leading-relaxed text-muted">{s.d}</p>
              </li>
            ))}
          </ol>
        </Frame>
      </section>

      {/* PROOF */}
      <section
        id="verify"
        aria-labelledby="verify-title"
        className="reveal mx-auto max-w-[1240px] px-6 pt-28"
      >
        <VerifyLive />
      </section>

      {/* TEMPLATES */}
      <section
        id="templates"
        aria-labelledby="tpl"
        className="mx-auto max-w-[1240px] scroll-mt-20 px-6 pt-28"
      >
        <SectionHeader
          id="tpl"
          eyebrow="TEMPLATES"
          title={
            <>
              Three locked templates.
              <br />
              <span className="text-faint">Zero arbitrary code risk.</span>
            </>
          }
          lead="v1 restricts execution to three locked, versioned worker images to prevent crypto-mining and sandbox abuse."
        />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-4">
          {TEMPLATE_IDS.map((id, i) => {
            const t = TEMPLATES[id];
            const c = CARDS[id];
            return (
              <Frame key={id} outerClassName={reveal(i)} className="flex flex-col gap-5 pb-7">
                <div className="relative aspect-[4/3] w-full border-b border-line">
                  <Image
                    src={c.img}
                    alt={c.alt}
                    fill
                    sizes="(max-width: 700px) 100vw, 400px"
                    className="object-cover"
                  />
                </div>
                <div className="flex items-center justify-between px-7">
                  <h3 className="mono m-0 text-base font-normal">{id}</h3>
                  <span
                    className="mono rounded-full border border-line px-2.5 py-1 text-xs text-muted"
                    title={gpuDetail(t.gpu_type)}
                  >
                    {gpuLabel(t.gpu_type)}
                  </span>
                </div>
                <dl className="m-0 flex flex-col gap-5 px-7">
                  <div className="flex flex-col gap-1.5">
                    <dt className="lbl">Input</dt>
                    <dd className="m-0 text-[15px] leading-normal">{c.input}</dd>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <dt className="lbl">Output</dt>
                    <dd className="m-0 text-[15px] leading-normal">{c.output}</dd>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <dt className="lbl">v1 model</dt>
                    <dd className="mono m-0 text-[13px] break-all">{enabledModels(t).join(", ")}</dd>
                  </div>
                </dl>
                <div className="mono mx-7 mt-auto flex justify-between border-t border-dashed border-line pt-4 text-xs text-muted">
                  <span>hard cap {formatInt(t.hard_cap_sec)} s</span>
                  <span className="text-green-ink">v{t.version}</span>
                </div>
              </Frame>
            );
          })}
        </div>
      </section>

      {/* BILLING */}
      <section aria-labelledby="billing" className="mx-auto max-w-[1240px] px-6 pt-28">
        <SectionHeader
          id="billing"
          eyebrow="BILLING"
          title="Exact per-second metering"
          lead="Billing follows the GPU clock, not the calendar. Every charge is capped by the amount your agent signed."
        />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-4">
          <Frame outerClassName={reveal(0)} className="flex flex-col gap-4 p-6">
            <MiniPanel>
              <div className="flex h-[26px] gap-1">
                <div className="flex-[3] rounded border border-dashed border-line-dashed" />
                <div className="flex-[2] rounded bg-green" />
                <div className="flex-[3] rounded border border-dashed border-line-dashed" />
              </div>
              <div className="flex justify-between text-muted">
                <span>idle</span>
                <span className="text-green-ink">billed</span>
                <span>idle</span>
              </div>
            </MiniPanel>
            <h3 className="mt-2 mb-0 text-[19px] font-semibold">No idle spend</h3>
            <p className="m-0 text-[15px] leading-relaxed text-muted">
              Containers scale to zero between jobs. You pay for started_at to finished_at GPU time and a flat
              fee per job, never for idle time.
            </p>
          </Frame>
          <Frame outerClassName={reveal(1)} className="flex flex-col gap-4 p-6">
            <MiniPanel>
              <Row
                k="status"
                v={
                  <>
                    <span className="text-red">●</span> worker_error
                  </>
                }
              />
              <Row k="settlement" v="skipped" />
              <Row k="charged" v="0 USDG" tone="green" />
            </MiniPanel>
            <h3 className="mt-2 mb-0 text-[19px] font-semibold">Failed infra = $0</h3>
            <p className="m-0 text-[15px] leading-relaxed text-muted">
              If a GPU worker errors or times out due to infrastructure failure, settlement is skipped and $0
              USDG is charged.
            </p>
          </Frame>
          <Frame outerClassName={reveal(2)} className="flex flex-col gap-4 p-6">
            <MiniPanel>
              <Row k="ETH balance" v="0" tone="green" />
              <Row k="USDG balance" v="0" tone="green" />
              <Row k="payable functions" v="0" tone="green" />
            </MiniPanel>
            <h3 className="mt-2 mb-0 text-[19px] font-semibold">Zero fund custody</h3>
            <p className="m-0 text-[15px] leading-relaxed text-muted">
              ExecPodReceiptRegistry stores only job hashes, duration, and settled cost. The contract never
              holds user deposits.
            </p>
          </Frame>
          <Frame outerClassName={reveal(3)} className="flex flex-col gap-4 p-6">
            <MiniPanel>
              <Row k="cap signed" v={`${EXAMPLE.maxUsdg} USDG`} />
              <Row k="used" v={`${EXAMPLE.costUsdg} USDG`} />
              <Row k="charged" v={`${EXAMPLE.costUsdg} USDG`} tone="green" />
            </MiniPanel>
            <h3 className="mt-2 mb-0 text-[19px] font-semibold">Unused cap = $0</h3>
            <p className="m-0 text-[15px] leading-relaxed text-muted">
              The agent signs a ceiling once. ExecPod settles the metered amount, which can never exceed it.
            </p>
          </Frame>
        </div>
        <p className="mono mt-4 text-xs text-muted">
          Example: a {EXAMPLE.durationSec} s {EXAMPLE.templateId} job on {EXAMPLE.gpu} at {EXAMPLE.priceUsdg}{" "}
          USDG/s plus the flat {EXAMPLE.jobFeeUsdg} USDG job fee.
        </p>
      </section>

      {/* COMPARISON */}
      <section aria-labelledby="why" className="mx-auto max-w-[1240px] px-6 pt-28">
        <SectionHeader
          id="why"
          eyebrow="WHY"
          title="Jobs, not servers."
          lead="The same GPU work, compared side by side: renting a pod yourself versus sending a job to ExecPod."
        />
        <Frame outerClassName={reveal()} className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-separate border-spacing-0 text-[15px]">
            <thead>
              <tr>
                <th
                  scope="col"
                  className="mono w-[24%] border-b border-line px-6 py-5 text-left align-bottom text-xs font-medium tracking-[0.1em] text-muted"
                >
                  COMPARED ON
                </th>
                <th scope="col" className="w-[38%] border-b border-line px-6 py-5 text-left align-bottom">
                  <div className="mono mb-1.5 text-xs font-medium tracking-[0.1em] text-muted">
                    TRADITIONAL
                  </div>
                  <div className="text-lg font-semibold text-muted">Renting a GPU pod</div>
                </th>
                <th
                  scope="col"
                  className="w-[38%] border-t-[3px] border-b border-l border-t-green border-b-line border-l-[#BFE3CB] bg-[rgba(34,197,94,0.07)] px-6 py-5 text-left align-bottom"
                >
                  <div className="mono mb-1.5 text-xs font-medium tracking-[0.1em] text-green-ink">
                    PAY PER JOB
                  </div>
                  <div className="flex items-center gap-2.5 text-lg font-semibold">
                    <Image src="/logo-mark.svg" alt="" width={22} height={22} unoptimized />
                    ExecPod
                  </div>
                </th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map(([k, a, b], i) => {
                const last = i === COMPARE.length - 1 ? "" : "border-b border-line";
                return (
                  <tr key={k}>
                    <th scope="row" className={`px-6 py-[18px] text-left align-top font-semibold ${last}`}>
                      {k}
                    </th>
                    <td className={`px-6 py-[18px] align-top text-muted ${last}`}>
                      <div className="flex items-start gap-2.5">
                        <NoMark />
                        <span>{a}</span>
                      </div>
                    </td>
                    <td
                      className={`border-l border-l-[#BFE3CB] bg-[rgba(34,197,94,0.07)] px-6 py-[18px] align-top ${last}`}
                    >
                      <div className="flex items-start gap-2.5 font-medium">
                        <YesMark />
                        <span>{b}</span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Frame>
      </section>

      {/* WIDE IMAGE */}
      <div className="relative mt-18 h-[clamp(280px,38vw,560px)] w-full overflow-hidden">
        <Image
          src="/images/pods.webp"
          alt="Row of white pods with one glowing green"
          fill
          sizes="100vw"
          className="reveal-zoom object-cover [mask-image:linear-gradient(to_bottom,transparent_0%,#000_22%,#000_72%,transparent_100%)]"
        />
      </div>

      {/* TELEMETRY */}
      <section id="receipts" aria-labelledby="telemetry-title" className="mx-auto max-w-[1240px] px-6 pt-10">
        <Frame outerClassName={reveal()} className="px-6 py-10 sm:px-10 sm:py-12">
          <Telemetry />
        </Frame>
      </section>

      {/* TOKEN: hidden until the contract address is set */}
      {env.token ? (
        <section
          id="token"
          aria-labelledby="token-title"
          className="mx-auto max-w-[1240px] scroll-mt-20 px-6 pt-10"
        >
          <Frame outerClassName={reveal()} className="px-6 py-10 sm:px-10 sm:py-12">
            <TokenCa address={env.token} />
          </Frame>
        </section>
      ) : null}

      {/* FAQ */}
      <section
        id="faq"
        aria-labelledby="faq-title"
        className="mx-auto flex max-w-[1240px] flex-wrap gap-12 px-6 pt-28"
      >
        <div className="reveal flex-[1_1_280px]">
          <div className="eyebrow mb-3.5">FAQ</div>
          <h2 id="faq-title" className="h-display m-0 mb-4 text-[clamp(30px,3.4vw,44px)]">
            Questions, answered
          </h2>
          <p className="m-0 max-w-[320px] text-[15px] leading-relaxed text-muted">
            Short answers on payments, failures and trust. The docs cover the details.
          </p>
        </div>
        <div className="min-w-0 flex-[2_1_560px] border-t border-line">
          {FAQ.map(([q, a]) => (
            <details key={q} className="reveal border-b border-line">
              <summary className="flex min-h-11 items-center justify-between gap-6 py-5 text-[17px] font-medium">
                <span>{q}</span>
                <span
                  aria-hidden="true"
                  className="pm flex size-7 flex-none items-center justify-center rounded-full border border-line transition-transform duration-150"
                >
                  <PlusIcon />
                </span>
              </summary>
              <p className="m-0 max-w-[640px] pb-5.5 text-[15px] leading-[1.65] text-muted">{a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-[1240px] px-6 py-28">
        <Frame
          outerClassName={reveal()}
          className="flex flex-wrap items-center justify-between gap-10 px-6 py-14 sm:px-10 sm:py-16"
        >
          <div className="flex flex-wrap items-center gap-7">
            <Image src="/logo-mark.svg" alt="" width={96} height={96} unoptimized />
            <div>
              <h2 className="h-display m-0 mb-2.5 text-[clamp(28px,3vw,40px)]">
                Give your agent a GPU and a cap.
              </h2>
              <p className="m-0 text-base text-muted">
                Quote for free. No wallet needed to try the Playground.
              </p>
            </div>
          </div>
          <LinkButton href="/playground">Launch Playground</LinkButton>
        </Frame>
      </section>
    </>
  );
}
