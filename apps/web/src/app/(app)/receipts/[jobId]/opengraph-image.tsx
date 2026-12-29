import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getReceipt, type Receipt } from "@/lib/api";
import { env } from "@/lib/env";
import { shortHex } from "@/lib/format";
import { gpuSeconds } from "@/lib/receipt-share";
import { readClient } from "@/lib/sdk";

export const alt = "ExecPod job receipt: template, GPU seconds, USDG paid and the on-chain record";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const C = {
  page: "#f3f5f1",
  surface: "#fafbf9",
  line: "#dfe4dc",
  ink: "#0b0f0c",
  muted: "#5e665f",
  green: "#22c55e",
  greenInk: "#15803d",
  greenWash: "#e3f5e8",
};

// Literal paths, so the build can see which files to ship with this route.
const loadAssets = () =>
  Promise.all([
    readFile(join(process.cwd(), "public/logo-mark.svg")),
    readFile(join(process.cwd(), "src/fonts/card/InstrumentSans-600.woff")),
    readFile(join(process.cwd(), "src/fonts/card/Newsreader-400.woff")),
    readFile(join(process.cwd(), "src/fonts/card/JetBrainsMono-400.woff")),
  ]);

/**
 * What the card may claim: "Verified" only after the same checks as the receipt page pass (API record,
 * registry and USDG transfer agree), "Recorded" when the chain could not be read in time, and nothing at
 * all when a check fails.
 */
async function claim(jobId: string): Promise<"Verified" | "Recorded" | null> {
  try {
    const timeout = new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), 5_000));
    return (await Promise.race([readClient.verifyReceipt(jobId), timeout])).verified ? "Verified" : null;
  } catch {
    return "Recorded";
  }
}

/** The job ID drawn as an 8 x 8 grid, one cell per hex digit, so every receipt looks different. */
function Fingerprint({ jobId }: { jobId: string }) {
  const digits = [...jobId.slice(2).toLowerCase()].map((c) => parseInt(c, 16));
  return (
    <div style={{ display: "flex", flexWrap: "wrap", width: 320, height: 320 }}>
      {digits.map((d, i) => (
        <div
          key={i}
          style={{
            width: 34,
            height: 34,
            margin: 3,
            borderRadius: 6,
            background: d > 12 ? C.ink : C.green,
            opacity: d > 12 ? 1 : 0.08 + (d / 12) * 0.92,
          }}
        />
      ))}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", marginRight: 56 }}>
      <div style={{ fontFamily: "Mono", fontSize: 20, letterSpacing: 2, color: C.muted }}>{label}</div>
      <div style={{ fontFamily: "Mono", fontSize: 46, marginTop: 6 }}>{value}</div>
    </div>
  );
}

export default async function Image({ params }: { params: Promise<{ jobId: string }> }) {
  const jobId = (await params).jobId.toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(jobId)) return new Response("Not found", { status: 404 });

  const [receipt, status, [logo, sans, serif, mono]] = await Promise.all([
    getReceipt(jobId).catch((): Receipt | null => null),
    claim(jobId),
    loadAssets(),
  ]);
  const r = status ? receipt : null;

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "52px 64px",
        background: C.page,
        color: C.ink,
        fontFamily: "Sans",
        borderBottom: `14px solid ${C.green}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 36 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a picture, not a page */}
          <img
            src={`data:image/svg+xml;base64,${logo.toString("base64")}`}
            width={60}
            height={60}
            alt=""
            style={{ marginRight: 14 }}
          />
          ExecPod
        </div>
        <div style={{ fontFamily: "Mono", fontSize: 22, color: C.muted }}>{shortHex(jobId, 10, 8)}</div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontFamily: "Serif", fontSize: 84, letterSpacing: -2, lineHeight: 1 }}>
            {r ? r.template_id : "Job receipt"}
          </div>
          {r ? (
            <div style={{ display: "flex", marginTop: 44 }}>
              <Fact label="GPU SECONDS" value={gpuSeconds(r.duration_ms)} />
              <Fact label="USDG PAID" value={r.cost_usdg} />
            </div>
          ) : (
            <div style={{ marginTop: 28, fontSize: 32, color: C.muted }}>
              Pay per GPU second. Check it on-chain.
            </div>
          )}
        </div>
        <div
          style={{
            display: "flex",
            padding: 18,
            background: C.surface,
            border: `2px solid ${C.line}`,
            borderRadius: 20,
          }}
        >
          <Fingerprint jobId={jobId} />
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: 56 }}>
        {r ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              padding: "12px 24px 12px 16px",
              borderRadius: 999,
              background: C.greenWash,
              color: C.greenInk,
              fontSize: 26,
            }}
          >
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" style={{ marginRight: 10 }}>
              <path d="M20 6 9 17l-5-5" stroke={C.greenInk} strokeWidth="3" strokeLinecap="round" />
            </svg>
            {`${status} on ${env.chainName}`}
          </div>
        ) : (
          <div style={{ display: "flex" }} />
        )}
        <div style={{ fontFamily: "Mono", fontSize: 22, color: C.muted }}>
          {r ? `block ${r.block_number.toLocaleString("en-US")}` : new URL(env.siteUrl).host}
        </div>
      </div>
    </div>,
    {
      ...size,
      fonts: [
        { name: "Sans", data: sans, weight: 600 },
        { name: "Serif", data: serif, weight: 400 },
        { name: "Mono", data: mono, weight: 400 },
      ],
      headers: {
        // A verified receipt never changes. Anything less is retried soon: the receipt may still be on its way.
        "cache-control":
          r && status === "Verified"
            ? "public, max-age=86400, s-maxage=2592000"
            : "public, max-age=60, s-maxage=60",
      },
    },
  );
}
