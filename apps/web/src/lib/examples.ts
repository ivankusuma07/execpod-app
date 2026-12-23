import {
  DEFAULT_JOB_FEE_BASE,
  effectiveTimeoutSec,
  estimateDurationMs,
  meteredCostBase,
  pricePerSecBase,
} from "@execpod/shared/pricing";
import { enabledModels, TEMPLATES, templateVersionTag } from "@execpod/shared/templates";
import { formatUsdg, parseUsdg } from "@execpod/shared/money";

/**
 * Illustrative numbers for the landing page, computed with the real pricing code and template
 * spec so they stay consistent with what the API would charge. Always labelled as examples.
 */
const t = TEMPLATES["batch-inference"];
const price = pricePerSecBase(t.gpu_type);
const maxUsdg = "0.50";
const ceiling = parseUsdg(maxUsdg);
const durationMs = 12_400;
const billing = { pricePerSecBase: price, ceilingBase: ceiling, minJobFeeBase: DEFAULT_JOB_FEE_BASE };
const cost = meteredCostBase({ durationMs, ...billing });

const items = 100;
const estTokens = 6_000;
const est = estimateDurationMs(t, items, estTokens);
const maxSeconds = 120;
const timeout = effectiveTimeoutSec({
  maxSeconds,
  hardCapSec: t.hard_cap_sec,
  maxUsdgBase: ceiling,
  pricePerSecBase: price,
  minJobFeeBase: DEFAULT_JOB_FEE_BASE,
});

export const EXAMPLE = {
  templateId: t.template_id,
  tag: templateVersionTag(t),
  model: enabledModels(t)[0]!,
  gpu: t.gpu_type,
  priceUsdg: formatUsdg(price),
  jobFeeUsdg: formatUsdg(DEFAULT_JOB_FEE_BASE),
  maxUsdg,
  durationMs,
  durationSec: durationMs / 1000,
  costUsdg: formatUsdg(cost),
  capUsedPct: Number((cost * 10_000n) / ceiling) / 100,
  quote: {
    items,
    maxSeconds,
    estSec: est.estimatedMs / 1000,
    loadSec: est.loadMs / 1000,
    worstUsdg: formatUsdg(meteredCostBase({ durationMs: timeout * 1000, ...billing })),
  },
} as const;
export type Example = typeof EXAMPLE;
