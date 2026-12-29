"use client";

import { useState } from "react";
import type { Receipt } from "@/lib/api";
import { env } from "@/lib/env";
import { cardPath, CARD_ALT, CARD_SIZE, shareOnXUrl } from "@/lib/receipt-share";
import { LinkButton } from "../ui/button";
import { Frame, PanelHeader } from "../ui/frame";
import { CheckIcon, CopyIcon, DownloadIcon, XLogo } from "../ui/icons";

const SMALL =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-line bg-surface px-3 text-sm hover:border-line-strong";

/** The picture people get when they share this receipt. `receipt` is null while the checks still run. */
export function ShareCard({ receipt }: { receipt: Receipt | null }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${env.siteUrl}/receipts/${receipt!.job_id}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  };
  return (
    <Frame data-testid="share-card">
      <PanelHeader title="Share this receipt" />
      <div className="flex flex-col gap-2.5 p-6">
        {/* The box keeps its size from the start, so nothing jumps when the picture arrives. */}
        <div className="mb-1.5 aspect-[1200/630] overflow-hidden rounded-md border border-line bg-wash">
          {receipt ? (
            // eslint-disable-next-line @next/next/no-img-element -- already a finished PNG of the right size
            <img
              src={cardPath(receipt.job_id)}
              alt={CARD_ALT}
              {...CARD_SIZE}
              className="block h-auto w-full"
            />
          ) : null}
        </div>
        {receipt ? (
          <>
            <LinkButton href={shareOnXUrl(receipt)} className="!text-sm">
              <XLogo size={14} /> Share on X
            </LinkButton>
            <div className="grid grid-cols-2 gap-2.5">
              <button type="button" onClick={copy} className={SMALL}>
                {copied ? <CheckIcon /> : <CopyIcon />}
                <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
              </button>
              <a
                href={cardPath(receipt.job_id)}
                download={`execpod-receipt-${receipt.job_id.slice(2, 10)}.png`}
                className={SMALL}
              >
                <DownloadIcon /> Image
                <span className="sr-only">(download)</span>
              </a>
            </div>
          </>
        ) : (
          <p className="m-0 min-h-[98px] text-sm text-muted">Ready once the checks pass.</p>
        )}
      </div>
    </Frame>
  );
}
