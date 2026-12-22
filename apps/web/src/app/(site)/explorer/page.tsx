import type { Metadata } from "next";
import { Suspense } from "react";
import { EXPLORER_MIN_H, Explorer } from "@/components/explorer/explorer";
import { Pill } from "@/components/ui/pill";
import { PageIntro } from "@/components/ui/section";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "Receipt Explorer",
  description: "Every ExecPod job receipt recorded in ExecPodReceiptRegistry on Robinhood Chain.",
};

export default function ExplorerPage() {
  return (
    <>
      <PageIntro
        eyebrow="RECEIPT EXPLORER"
        title="Every job, on the record."
        lead="Read from ExecPodReceiptRegistry on Robinhood Chain. Status, cost and hashes are public. Outputs stay private."
        aside={
          <>
            <Pill tone={env.isTestnet ? "amber" : "green"}>
              {env.chainName} · {env.chainId}
            </Pill>
            <Pill>No wallet needed</Pill>
          </>
        }
      />
      {/* The explorer reads the URL (useSearchParams), so it renders only on the client; the fallback
          reserves its height so the footer does not jump when it appears (CLS). */}
      <Suspense fallback={<div className={EXPLORER_MIN_H} aria-busy="true" />}>
        <Explorer />
      </Suspense>
    </>
  );
}
