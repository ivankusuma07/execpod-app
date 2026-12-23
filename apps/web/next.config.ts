import createMDX from "@next/mdx";
import type { NextConfig } from "next";

const apiOrigin = originOf(process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8787");
const rpcOrigin = originOf(process.env.NEXT_PUBLIC_RPC_URL ?? "");
// May list several, separated by commas, so files stay reachable while storage moves between hosts.
const filesOrigins = (process.env.NEXT_PUBLIC_FILES_ORIGIN ?? "").split(",").map((o) => originOf(o.trim()));
const dev = process.env.NODE_ENV !== "production";

function originOf(url: string): string {
  try {
    return url ? new URL(url).origin : "";
  } catch {
    return "";
  }
}

/**
 * Section 15: CSP. Scripts are same-origin; Next's inline bootstrap needs 'unsafe-inline' without a
 * per-request nonce (which would force dynamic rendering). Outputs are always rendered as text.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.walletconnect.com https://*.walletconnect.org",
  "font-src 'self'",
  [
    "connect-src 'self'",
    apiOrigin,
    rpcOrigin,
    ...filesOrigins,
    "https://rpc.mainnet.chain.robinhood.com",
    "https://rpc.testnet.chain.robinhood.com",
    "https://*.walletconnect.com",
    "https://*.walletconnect.org",
    "wss://*.walletconnect.com",
    "wss://*.walletconnect.org",
    "https://*.reown.com",
    "wss://*.reown.com",
    dev ? "ws://localhost:*" : "",
  ]
    .filter(Boolean)
    .join(" "),
  "frame-src https://verify.walletconnect.com https://verify.walletconnect.org https://*.reown.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  pageExtensions: ["ts", "tsx", "mdx"],
  reactStrictMode: true,
  poweredByHeader: false,
  typedRoutes: false,
  images: { formats: ["image/avif", "image/webp"] },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

const withMDX = createMDX({
  // Plugin names as strings so the config stays serializable for Turbopack.
  options: { remarkPlugins: [["remark-gfm", {}]] },
});

export default withMDX(nextConfig);
