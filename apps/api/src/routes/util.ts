import type { Context } from "hono";
import type { z } from "zod";
import { ExecPodError } from "@execpod/shared";

/** Max JSON body: 256 KB inline input + envelope. */
export const MAX_BODY_BYTES = 300 * 1024;

export async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const len = Number(c.req.header("content-length") ?? "0");
  if (len > MAX_BODY_BYTES)
    throw new ExecPodError("INPUT_TOO_LARGE", "Request body exceeds 300 KB; use POST /v1/uploads.");
  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) throw new ExecPodError("INPUT_TOO_LARGE", "Request body exceeds 300 KB.");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ExecPodError("INVALID_REQUEST", "Body must be JSON.");
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new ExecPodError("INVALID_REQUEST", `${i.path.join(".") || "body"}: ${i.message}`, {
      issues: r.error.issues.map((x) => ({ path: x.path.join("."), message: x.message })),
    });
  }
  return r.data;
}

/** Client IP: first X-Forwarded-For hop (set by Caddy), else a fixed bucket. */
export function clientIp(c: Context): string {
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "direct";
}
