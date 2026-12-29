import type { Metadata } from "next";
import Link from "next/link";
import { ReceiptVerifier } from "@/components/receipt/verifier";
import { Frame } from "@/components/ui/frame";
import { getReceipt } from "@/lib/api";
import { CARD_ALT, CARD_SIZE, cardPath, shareText, X_CREDIT } from "@/lib/receipt-share";

const JOB_ID = /^0x[0-9a-fA-F]{64}$/;

type Props = { params: Promise<{ jobId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { jobId } = await params;
  const title = `Receipt ${jobId.slice(0, 10)}…`;
  const r = JOB_ID.test(jobId) ? await getReceipt(jobId.toLowerCase(), 3_000).catch(() => null) : null;
  // The link preview; its picture is card.png/route.tsx in this folder.
  const card = {
    title: r ? `${r.template_id} job receipt · ExecPod` : "Job receipt · ExecPod",
    description: r ? shareText(r) : "A GPU job paid per second in USDG, with a receipt on-chain.",
    ...(JOB_ID.test(jobId)
      ? { images: [{ url: cardPath(jobId), alt: CARD_ALT, type: "image/png", ...CARD_SIZE }] }
      : {}),
  };
  return {
    title,
    description: card.description,
    robots: { index: false },
    openGraph: { type: "website", siteName: "ExecPod", ...card },
    twitter: { card: "summary_large_image", ...X_CREDIT, ...card },
  };
}

export default async function ReceiptPage({ params }: Props) {
  const { jobId } = await params;
  if (!JOB_ID.test(jobId)) {
    return (
      <section className="mx-auto max-w-[1240px] px-6 py-16">
        <Frame className="p-6" role="alert">
          <h1 className="m-0 mb-1 text-lg font-semibold">Not a job ID</h1>
          <p className="m-0 text-sm text-muted">
            Job IDs are 0x followed by 64 hex characters.{" "}
            <Link href="/explorer" className="text-green-ink underline underline-offset-2">
              Search the explorer
            </Link>
          </p>
        </Frame>
      </section>
    );
  }
  return <ReceiptVerifier jobId={jobId} />;
}
