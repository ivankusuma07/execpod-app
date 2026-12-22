import {
  effectiveTimeoutSec,
  enabledModels,
  ExecPodError,
  getTemplate,
  MAX_INLINE_INPUT_BYTES,
  paramsSchema,
  pricePerSecBase,
  type TemplateSpec,
} from "@execpod/shared";

export interface InputStats {
  items: number;
  estTokens: number;
}

/** ~4 bytes per token is a conservative English estimate; the worker enforces exact token caps. */
const BYTES_PER_TOKEN = 4;

export function resolveTemplate(templateId: string, model: string): TemplateSpec {
  const t = getTemplate(templateId);
  if (!t) throw new ExecPodError("UNKNOWN_TEMPLATE", `Unknown template ${JSON.stringify(templateId)}.`);
  if (!enabledModels(t).includes(model)) {
    throw new ExecPodError(
      "MODEL_NOT_ALLOWED",
      `Model ${JSON.stringify(model)} is not allowed for ${templateId}.`,
      {
        allowed: enabledModels(t),
      },
    );
  }
  return t;
}

export function validateParams(t: TemplateSpec, params: Record<string, unknown>): Record<string, unknown> {
  const r = paramsSchema(t).safeParse(params);
  if (!r.success) {
    const issue = r.error.issues[0]!;
    throw new ExecPodError("PARAM_OUT_OF_RANGE", `params.${issue.path.join(".") || "?"}: ${issue.message}`, {
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data as Record<string, unknown>;
}

function tooLarge(t: TemplateSpec, size: number): ExecPodError {
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  return new ExecPodError(
    "INPUT_TOO_LARGE",
    `Input is ${mb(size)}; ${t.template_id} allows ${mb(t.max_input_bytes)}.`,
    {
      size_bytes: size,
      max_input_bytes: t.max_input_bytes,
    },
  );
}

function invalid(message: string): ExecPodError {
  return new ExecPodError("INVALID_REQUEST", message);
}

function nonEmptyStrings(obj: unknown, fields: string[], where: string): void {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj))
    throw invalid(`${where}: expected a JSON object`);
  for (const f of fields) {
    const v = (obj as Record<string, unknown>)[f];
    if (typeof v !== "string" || v.length === 0)
      throw invalid(`${where}: field "${f}" must be a non-empty string`);
  }
}

/** Mirrors workers/common/inputs.py so bad inputs are rejected before any payment is requested. */
export function inspectInput(t: TemplateSpec, bytes: Uint8Array): InputStats {
  if (bytes.length > t.max_input_bytes) throw tooLarge(t, bytes.length);
  if (bytes.length === 0) throw invalid("Input is empty.");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    throw invalid("Input is not valid UTF-8.");
  }
  const estTokens = Math.ceil(bytes.length / BYTES_PER_TOKEN);

  if (t.input_format === "json_texts") {
    let obj: unknown;
    try {
      obj = JSON.parse(text);
    } catch {
      throw invalid("Input is not valid JSON.");
    }
    const texts = (obj as { texts?: unknown } | null)?.texts;
    if (!Array.isArray(texts) || texts.length === 0)
      throw invalid('Expected {"texts": [non-empty list of strings]}.');
    if (texts.length > t.max_items)
      throw new ExecPodError("INPUT_TOO_LARGE", `More than ${t.max_items} texts.`);
    texts.forEach((s, i) => {
      if (typeof s !== "string" || s.length === 0) throw invalid(`texts[${i}] must be a non-empty string`);
    });
    return { items: texts.length, estTokens };
  }

  const fields = t.template_id === "batch-inference" ? ["id", "prompt"] : ["prompt", "completion"];
  const ids = new Set<string>();
  let items = 0;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (++items > t.max_items) throw new ExecPodError("INPUT_TOO_LARGE", `More than ${t.max_items} items.`);
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      throw invalid(`Line ${i + 1}: invalid JSON.`);
    }
    nonEmptyStrings(obj, fields, `Line ${i + 1}`);
    if (t.template_id === "batch-inference") {
      const id = (obj as { id: string }).id;
      if (id.length > 128) throw invalid(`Line ${i + 1}: id longer than 128 chars.`);
      if (ids.has(id)) throw invalid(`Line ${i + 1}: duplicate id.`);
      ids.add(id);
    }
  }
  if (items === 0) throw invalid("Input has no records.");
  return { items, estTokens };
}

export function checkInlineSize(t: TemplateSpec, size: number): void {
  if (size > t.max_input_bytes) throw tooLarge(t, size);
  if (size > MAX_INLINE_INPUT_BYTES) {
    throw new ExecPodError(
      "INPUT_TOO_LARGE",
      `Inline input is limited to 256 KB; upload larger inputs with POST /v1/uploads and pass input_ref.`,
      { size_bytes: size, max_inline_bytes: MAX_INLINE_INPUT_BYTES },
    );
  }
}

export interface Budget {
  pricePerSecBase: bigint;
  effectiveTimeoutSec: number;
}

/** Decision 5 + min runtime: reject budgets that cannot even cover model load. */
export function budgetFor(
  t: TemplateSpec,
  o: { maxSeconds: number; maxUsdgBase: bigint | null; markupBps: number; minJobFeeBase: bigint },
): Budget {
  const price = pricePerSecBase(t.gpu_type, o.markupBps);
  if (o.maxSeconds < t.min_timeout_sec) {
    throw new ExecPodError(
      "PARAM_OUT_OF_RANGE",
      `max_seconds must be at least ${t.min_timeout_sec} for ${t.template_id}.`,
      {
        min_timeout_sec: t.min_timeout_sec,
      },
    );
  }
  const eff = effectiveTimeoutSec({
    maxSeconds: o.maxSeconds,
    hardCapSec: t.hard_cap_sec,
    maxUsdgBase: o.maxUsdgBase ?? price * BigInt(t.hard_cap_sec) + o.minJobFeeBase,
    pricePerSecBase: price,
    minJobFeeBase: o.minJobFeeBase,
  });
  if (eff < t.min_timeout_sec) {
    const need = price * BigInt(t.min_timeout_sec) + o.minJobFeeBase;
    throw new ExecPodError(
      "MAX_USDG_TOO_LOW",
      `max_usdg buys ${eff}s on ${t.gpu_type}; ${t.template_id} needs at least ${t.min_timeout_sec}s.`,
      { min_max_usdg_base_units: need.toString() },
    );
  }
  return { pricePerSecBase: price, effectiveTimeoutSec: eff };
}
