import type { Receipt } from "./api";
import { env } from "./env";

/** GPU seconds with one decimal ("10.1"), the figure people compare. */
export const gpuSeconds = (ms: number) => (ms / 1000).toFixed(1);

/** The X account name from the profile link. */
const xName = env.xUrl ? new URL(env.xUrl).pathname.split("/")[1] : undefined;
/** X handle for the link preview tags. */
export const X_CREDIT = xName ? { site: `@${xName}`, creator: `@${xName}` } : {};

export const CARD_SIZE = { width: 1200, height: 630 };
export const CARD_ALT = "ExecPod job receipt: template, GPU seconds, USDG paid and the on-chain record";
export const cardPath = (jobId: string) => `/receipts/${jobId.toLowerCase()}/card.png`;

type Shared = Pick<Receipt, "job_id" | "template_id" | "duration_ms" | "cost_usdg">;

export const shareText = (r: Omit<Shared, "job_id">) =>
  `${gpuSeconds(r.duration_ms)} GPU seconds for ${r.cost_usdg} USDG. This ${r.template_id} job has a receipt on ${env.chainName} that anyone can verify.`;

/** Opens X's composer with the text and link filled in; nothing is posted until the person presses Post. */
export function shareOnXUrl(r: Shared) {
  const p = new URLSearchParams({ text: shareText(r), url: `${env.siteUrl}/receipts/${r.job_id}` });
  if (xName) p.set("via", xName);
  return `https://x.com/intent/post?${p}`;
}
