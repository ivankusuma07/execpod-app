import { ImageResponse } from "next/og";

export const alt = "ExecPod: serverless GPU jobs paid per second in USDG";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Plain typographic OG image: no fake numbers, no screenshots. */
export default function OgImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: "#F3F5F1",
        color: "#0B0F0C",
        padding: "72px 80px",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 34, fontWeight: 600 }}>
        <div style={{ width: 40, height: 40, background: "#22C55E", borderRadius: 8 }} />
        ExecPod
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div style={{ fontSize: 76, lineHeight: 1.05, letterSpacing: -2, maxWidth: 940 }}>
          Serverless GPU jobs, paid per second in USDG.
        </div>
        <div style={{ fontSize: 30, color: "#5E665F" }}>
          x402 upto ceilings · receipts on Robinhood Chain · contracts unaudited
        </div>
      </div>
      <div style={{ display: "flex", gap: 16, fontSize: 24, color: "#15803D" }}>
        batch-inference · embedding · light-finetune
      </div>
    </div>,
    size,
  );
}
