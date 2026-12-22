import type { Metadata } from "next";
import { Suspense } from "react";
import { Explorer } from "@/components/explorer/explorer";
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
      <Suspense>
        <Explorer />
      </Suspense>
    </>
  );
}
