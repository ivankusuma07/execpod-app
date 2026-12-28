/**
 * Runpod Serverless GPU pools (an endpoint's gpuIds). A job runs on any card in its template's pool,
 * so the pool id, not a card name, is what receipts record as gpuType. No zod: safe for client bundles.
 */
export const GPU_TYPES = ["AMPERE_24", "ADA_24", "ADA_48_PRO"] as const;

/** What a pool means to a person: shown in the UI and docs next to the pool id. */
export const GPU_INFO: Readonly<
  Record<(typeof GPU_TYPES)[number], { label: string; vramGb: number; cards: string }>
> = {
  AMPERE_24: {
    label: "24 GB GPU",
    vramGb: 24,
    cards: "L4, RTX A5000, RTX 3090 or a slice of an RTX PRO 6000",
  },
  ADA_24: { label: "24 GB GPU", vramGb: 24, cards: "RTX 4090" },
  ADA_48_PRO: { label: "48 GB GPU", vramGb: 48, cards: "L40, L40S or RTX 6000 Ada" },
};

/** "24 GB GPU" for a known pool id, otherwise the raw value. */
export function gpuLabel(gpuType: string | null | undefined): string {
  if (!gpuType) return "—";
  return (GPU_INFO as Record<string, { label: string }>)[gpuType]?.label ?? gpuType;
}

/** Tooltip text: the pool id and the cards it may run on. */
export function gpuDetail(gpuType: string | null | undefined): string | undefined {
  const g = gpuType ? (GPU_INFO as Record<string, { cards: string }>)[gpuType] : undefined;
  return g ? `Runpod pool ${gpuType}: ${g.cards}` : undefined;
}
