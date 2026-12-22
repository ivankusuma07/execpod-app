"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "./icons";

export function CopyButton({
  value,
  label = "Copy",
  className = "",
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard blocked: nothing to do */
        }
      }}
      className={`mono inline-flex min-h-8 items-center gap-1.5 rounded px-1.5 text-xs text-muted hover:text-ink ${className}`}
      aria-label={copied ? "Copied" : `${label}: ${value.length > 80 ? value.slice(0, 77) + "…" : value}`}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span aria-hidden="true">{copied ? "Copied" : label === "Copy" ? "Copy" : ""}</span>
    </button>
  );
}

/** Icon-only copy for hashes and addresses inside tables. */
export function CopyIconButton({ value, what }: { value: string; what: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* ignore */
        }
      }}
      className="inline-flex size-7 items-center justify-center rounded text-faint hover:bg-wash hover:text-ink"
      aria-label={copied ? `${what} copied` : `Copy ${what}`}
      title={copied ? "Copied" : `Copy ${what}`}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}
