import { z } from "zod";
import { createDocument } from "zod-openapi";
import { apiErrorSchema } from "./schemas/errors.js";
import {
  createJobRequestSchema,
  createJobResponseSchema,
  jobResponseSchema,
  quoteRequestSchema,
  quoteResponseSchema,
  receiptItemSchema,
  receiptsQuerySchema,
  receiptsResponseSchema,
  statsResponseSchema,
  templatesResponseSchema,
  uploadRequestSchema,
  uploadResponseSchema,
} from "./schemas/api.js";

const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const error = (description: string) => ({ description, content: json(apiErrorSchema) });
const jobIdParam = z.object({
  job_id: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .meta({ description: "bytes32 job id (0x + 64 hex)." }),
});

/**
 * OpenAPI 3.1 for the public REST API, generated from the same Zod schemas the API validates with.
 * Served at GET /v1/openapi.json and rendered on /docs/rest.
 */
/** The subset of an OpenAPI 3.1 document the docs renderer reads (the full object is plain JSON). */
export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers?: { url: string }[];
  paths: Record<string, Record<string, OpenApiOperation>>;
  components?: { schemas?: Record<string, unknown> };
}
export interface OpenApiOperation {
  summary?: string;
  tags?: string[];
  parameters?: { name: string; in: string; required?: boolean; description?: string; schema?: unknown }[];
  requestBody?: { content: Record<string, { schema: unknown }> };
  responses: Record<string, { description: string; content?: Record<string, { schema: unknown }> }>;
}

export function buildOpenApiDocument(serverUrl?: string): OpenApiDocument {
  const doc = createDocument({
    openapi: "3.1.0",
    info: {
      title: "ExecPod API",
      version: "1.0.0",
      description:
        "Serverless GPU jobs paid per second in USDG, plus a flat fee per charged job, via x402 `upto`. Free endpoints need no wallet. " +
        "Smart contracts are unaudited.",
    },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    tags: [
      { name: "free", description: "No wallet or payment needed. 60 requests/min/IP." },
      { name: "paid", description: "x402 `upto` payment via Permit2." },
      { name: "receipts", description: "Indexed from ExecPodReceiptRegistry events." },
    ],
    paths: {
      "/v1/health": {
        get: {
          tags: ["free"],
          summary: "Liveness and whether new jobs are accepted.",
          responses: {
            "200": {
              description: "OK",
              content: json(
                z.object({ ok: z.boolean(), chain_id: z.number().int(), jobs_enabled: z.boolean() }),
              ),
            },
          },
        },
      },
      "/v1/templates": {
        get: {
          tags: ["free"],
          summary: "The three locked templates with GPU, price per second, caps and allowlisted models.",
          responses: { "200": { description: "OK", content: json(templatesResponseSchema) } },
        },
      },
      "/v1/quote": {
        post: {
          tags: ["free"],
          summary: "Estimate runtime and worst-case USDG cost. Validates the request exactly like /v1/jobs.",
          requestBody: { content: json(quoteRequestSchema) },
          responses: {
            "200": { description: "Quote", content: json(quoteResponseSchema) },
            "400": error("Invalid request, unknown template, model not allowed or param out of range."),
            "413": error("Input exceeds the template's size or item cap."),
          },
        },
      },
      "/v1/uploads": {
        post: {
          tags: ["free"],
          summary: "Get a pre-signed PUT URL for inputs larger than 256 KB; pass the input_ref to /v1/jobs.",
          requestBody: { content: json(uploadRequestSchema) },
          responses: {
            "200": { description: "Upload slot and its expiry", content: json(uploadResponseSchema) },
            "413": error("Declared size exceeds the template limit."),
          },
        },
      },
      "/v1/jobs": {
        post: {
          tags: ["paid"],
          summary:
            "Submit a job. Without PAYMENT-SIGNATURE the API answers 402 with x402 `upto` requirements " +
            "(header PAYMENT-REQUIRED) for exactly max_usdg. Retry with the signed payload to get 202.",
          requestParams: {
            header: z.object({
              "payment-signature": z
                .string()
                .optional()
                .meta({ description: "x402 v2 payment payload (base64 JSON). Omit to receive the 402." }),
            }),
          },
          requestBody: { content: json(createJobRequestSchema) },
          responses: {
            "202": { description: "Payment verified, job queued", content: json(createJobResponseSchema) },
            "400": error("Invalid request (nothing is charged)."),
            "402": {
              description:
                "Payment required. Body and PAYMENT-REQUIRED header carry the x402 PaymentRequired object.",
            },
            "412": error("USDG allowance to Permit2 is missing: approve Permit2 once, then retry."),
            "413": error("Input too large."),
            "429": error("Rate limited."),
            "503": error("Jobs are paused or GPU capacity is unavailable (before any payment)."),
          },
        },
      },
      "/v1/jobs/{job_id}": {
        get: {
          tags: ["paid"],
          summary:
            "Job status, settlement and receipt. Output fields appear only with the access token " +
            "(Authorization: Bearer) or an EIP-191 signature from the requester.",
          requestParams: {
            path: jobIdParam,
            header: z.object({
              authorization: z
                .string()
                .optional()
                .meta({ description: "Bearer <access_token> from the 202." }),
              "x-execpod-signature": z
                .string()
                .optional()
                .meta({
                  description: 'Requester signature of "ExecPod output access <job_id> <timestamp>".',
                }),
              "x-execpod-timestamp": z
                .string()
                .optional()
                .meta({ description: "Unix seconds used in the signed message (±5 min)." }),
            }),
          },
          responses: {
            "200": { description: "Job", content: json(jobResponseSchema) },
            "404": error("Unknown job."),
          },
        },
      },
      "/v1/receipts": {
        get: {
          tags: ["receipts"],
          summary: "On-chain receipts, newest first, cursor-paginated.",
          requestParams: { query: receiptsQuerySchema },
          responses: { "200": { description: "Page of receipts", content: json(receiptsResponseSchema) } },
        },
      },
      "/v1/receipts/{job_id}": {
        get: {
          tags: ["receipts"],
          summary: "One indexed receipt.",
          requestParams: { path: jobIdParam },
          responses: {
            "200": { description: "Receipt", content: json(receiptItemSchema) },
            "404": error("Not recorded (or not indexed yet)."),
          },
        },
      },
      "/v1/stats": {
        get: {
          tags: ["receipts"],
          summary: "Telemetry computed from indexed receipt events.",
          responses: { "200": { description: "Stats", content: json(statsResponseSchema) } },
        },
      },
      "/v1/openapi.json": {
        get: {
          tags: ["free"],
          summary: "This document.",
          responses: { "200": { description: "OpenAPI 3.1 document" } },
        },
      },
    },
  });
  return doc as unknown as OpenApiDocument;
}
