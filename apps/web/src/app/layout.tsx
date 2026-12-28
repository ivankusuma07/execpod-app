import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { QueryProvider } from "@/components/providers";
import { env } from "@/lib/env";
import "./globals.css";

// Latin subsets of the three OFL families, bundled so builds need no network.
const instrument = localFont({
  src: "../fonts/InstrumentSans-latin.woff2",
  variable: "--font-instrument",
  weight: "400 700",
  display: "swap",
});
const newsreader = localFont({
  src: "../fonts/Newsreader-latin.woff2",
  variable: "--font-newsreader",
  weight: "400 500",
  display: "swap",
});
const jetbrains = localFont({
  src: "../fonts/JetBrainsMono-latin.woff2",
  variable: "--font-jetbrains",
  weight: "400 500",
  display: "swap",
  preload: false,
});

const DESCRIPTION =
  "ExecPod runs locked AI compute templates on Runpod serverless GPUs. Agents authorize a USDG cap via x402, pay only for exact seconds used, and get an on-chain receipt hash.";

/** "@name" from the X profile link, for the link preview tags. */
const xName = env.xUrl ? new URL(env.xUrl).pathname.split("/")[1] : undefined;
const X_HANDLE = xName ? `@${xName}` : undefined;

export const metadata: Metadata = {
  metadataBase: new URL(env.siteUrl),
  title: { default: "ExecPod: pay per GPU second", template: "%s · ExecPod" },
  description: DESCRIPTION,
  openGraph: {
    type: "website",
    siteName: "ExecPod",
    title: "ExecPod: pay per GPU second",
    description: DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    ...(X_HANDLE ? { site: X_HANDLE, creator: X_HANDLE } : {}),
    title: "ExecPod: pay per GPU second",
    description: DESCRIPTION,
  },
};

export const viewport: Viewport = { themeColor: "#F3F5F1", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${instrument.variable} ${newsreader.variable} ${jetbrains.variable}`}>
      <body className="min-h-screen">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-ink focus:px-3 focus:py-2 focus:text-surface"
        >
          Skip to content
        </a>
        <QueryProvider>{children}</QueryProvider>
      </body>
    </html>
  );
}
