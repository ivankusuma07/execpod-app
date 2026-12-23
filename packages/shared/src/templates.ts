import { z } from "zod";
import raw from "./templates.json" with { type: "json" };
import { GPU_TYPES } from "./gpus.js";

export { GPU_INFO, GPU_TYPES, gpuDetail, gpuLabel } from "./gpus.js";

export const TEMPLATE_IDS = ["batch-inference", "embedding", "light-finetune"] as const;
export const templateIdSchema = z.enum(TEMPLATE_IDS);
export type TemplateId = z.infer<typeof templateIdSchema>;

export const gpuTypeSchema = z.enum(GPU_TYPES);
export type GpuType = z.infer<typeof gpuTypeSchema>;

const paramSpecSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("integer"),
    minimum: z.number(),
    maximum: z.number(),
    default: z.number().int(),
  }),
  z.object({
    type: z.literal("number"),
    minimum: z.number().optional(),
    exclusiveMinimum: z.number().optional(),
    maximum: z.number(),
    default: z.number(),
  }),
  z.object({ type: z.literal("boolean"), default: z.boolean() }),
  z.object({ type: z.literal("string"), enum: z.array(z.string()).min(1), default: z.string() }),
]);
export type ParamSpec = z.infer<typeof paramSpecSchema>;

const templateSpecSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  gpu_type: gpuTypeSchema,
  hard_cap_sec: z.number().int().positive(),
  min_timeout_sec: z.number().int().positive(),
  input_format: z.enum(["jsonl", "json_texts"]),
  max_input_bytes: z.number().int().positive(),
  max_items: z.number().int().positive(),
  limits: z.record(z.string(), z.number().int().positive()),
  models: z
    .array(z.object({ id: z.string(), revision: z.string().regex(/^[0-9a-f]{40}$/), enabled: z.boolean() }))
    .min(1),
  params: z.record(z.string(), paramSpecSchema),
  quote: z.object({
    measured: z.boolean(),
    load_ms: z.number().nonnegative(),
    /** Fixed work per run besides the model load (trainer setup, engine warm-up). */
    overhead_ms: z.number().nonnegative(),
    per_item_ms: z.number().nonnegative(),
    per_token_ms: z.number().nonnegative(),
  }),
});
export type TemplateSpec = z.infer<typeof templateSpecSchema> & { template_id: TemplateId };

const templatesFileSchema = z.object({
  gpu_rates: z.object({
    AMPERE_24: z.number().int().positive(),
    ADA_24: z.number().int().positive(),
    ADA_48_PRO: z.number().int().positive(),
  }),
  templates: z.object({
    "batch-inference": templateSpecSchema,
    embedding: templateSpecSchema,
    "light-finetune": templateSpecSchema,
  }),
});

const parsed = templatesFileSchema.parse(raw);

/** Runpod Serverless price per GPU second, in micro-USD (= USDG base units before markup). */
export const GPU_RATES_MICRO: Readonly<Record<GpuType, number>> = parsed.gpu_rates;

export const TEMPLATES: Readonly<Record<TemplateId, TemplateSpec>> = Object.fromEntries(
  TEMPLATE_IDS.map((id) => [id, { ...parsed.templates[id], template_id: id }]),
) as Record<TemplateId, TemplateSpec>;

export function getTemplate(id: string): TemplateSpec | undefined {
  return templateIdSchema.safeParse(id).success ? TEMPLATES[id as TemplateId] : undefined;
}

/** `batch-inference@1.0.0` — the string hashed into the on-chain `templateId`. */
export function templateVersionTag(t: Pick<TemplateSpec, "template_id" | "version">): string {
  return `${t.template_id}@${t.version}`;
}

export function enabledModels(t: TemplateSpec): string[] {
  return t.models.filter((m) => m.enabled).map((m) => m.id);
}

/** JSON Schema (draft 2020-12) for a template's params, as published by GET /v1/templates. */
export function paramsJsonSchema(t: TemplateSpec): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties: t.params,
  };
}

/** Zod validator for a template's params; fills defaults and rejects unknown keys. */
export function paramsSchema(t: TemplateSpec) {
  const shape: Record<string, z.ZodType> = {};
  for (const [name, spec] of Object.entries(t.params)) {
    switch (spec.type) {
      case "integer":
        shape[name] = z.number().int().min(spec.minimum).max(spec.maximum).default(spec.default);
        break;
      case "number": {
        let n = z.number().max(spec.maximum);
        if (spec.minimum !== undefined) n = n.min(spec.minimum);
        if (spec.exclusiveMinimum !== undefined) n = n.gt(spec.exclusiveMinimum);
        shape[name] = n.default(spec.default);
        break;
      }
      case "boolean":
        shape[name] = z.boolean().default(spec.default);
        break;
      case "string":
        shape[name] = z.enum(spec.enum as [string, ...string[]]).default(spec.default);
        break;
    }
  }
  return z.strictObject(shape);
}
