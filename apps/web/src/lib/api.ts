import { apiErrorSchema } from "@execpod/shared/schemas/errors";
import {
  receiptItemSchema,
  receiptsResponseSchema,
  statsResponseSchema,
  templatesResponseSchema,
} from "@execpod/shared/schemas/api";
import type { z } from "zod";
import { env } from "./env";

export type Stats = z.infer<typeof statsResponseSchema>;
export type Templates = z.infer<typeof templatesResponseSchema>;
export type TemplateInfo = Templates["templates"][number];
export type Receipt = z.infer<typeof receiptItemSchema>;
export type ReceiptsPage = z.infer<typeof receiptsResponseSchema>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** GET/POST against the ExecPod API with Zod-validated responses (Section 12). */
export async function apiJson<T extends z.ZodType>(
  path: string,
  schema: T,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<z.infer<T>> {
  const { timeoutMs = 10_000, ...rest } = init;
  const res = await fetch(`${env.apiBaseUrl}${path}`, {
    ...rest,
    headers: {
      accept: "application/json",
      ...(rest.body ? { "content-type": "application/json" } : {}),
      ...rest.headers,
    },
    signal: rest.signal ?? AbortSignal.timeout(timeoutMs),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = apiErrorSchema.safeParse(body);
    throw new ApiError(
      res.status,
      e.success ? e.data.error.code : "HTTP_ERROR",
      e.success ? e.data.error.message : `HTTP ${res.status}`,
    );
  }
  return schema.parse(body);
}

export const getStats = () => apiJson("/v1/stats", statsResponseSchema);
export const getTemplates = () => apiJson("/v1/templates", templatesResponseSchema);

export function listReceipts(q: {
  template_id?: string;
  status?: "completed" | "timeout";
  requester?: string;
  tx?: string;
  cursor?: string;
  limit?: number;
}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  const qs = p.toString();
  return apiJson(`/v1/receipts${qs ? `?${qs}` : ""}`, receiptsResponseSchema);
}

export async function getReceipt(jobId: string, timeoutMs?: number): Promise<Receipt | null> {
  try {
    return await apiJson(`/v1/receipts/${jobId}`, receiptItemSchema, { timeoutMs });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}
