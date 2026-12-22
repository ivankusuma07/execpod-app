import { env } from "./env";

export interface Stats {
  completed_jobs: number;
  total_gpu_seconds: number;
  total_usdg_settled: string;
  active_templates: number;
}

const USDG_RE = /^\d+(\.\d{1,6})?$/;

/**
 * GET /v1/stats for the landing telemetry, validated by hand rather than with Zod: this is the only
 * API call on the landing page, and Zod would add ~400 KB of JavaScript to it (Lighthouse, Section 19).
 * Same rules as statsResponseSchema in packages/shared; anything else is treated as no data ("—").
 */
export function parseStats(v: unknown): Stats {
  const o = v as Record<string, unknown> | null;
  const int = (x: unknown) => typeof x === "number" && Number.isInteger(x) && x >= 0;
  if (
    !o ||
    !int(o.completed_jobs) ||
    typeof o.total_gpu_seconds !== "number" ||
    !(o.total_gpu_seconds >= 0) ||
    typeof o.total_usdg_settled !== "string" ||
    !USDG_RE.test(o.total_usdg_settled) ||
    !int(o.active_templates)
  ) {
    throw new Error("Unexpected /v1/stats response");
  }
  return {
    completed_jobs: o.completed_jobs as number,
    total_gpu_seconds: o.total_gpu_seconds,
    total_usdg_settled: o.total_usdg_settled,
    active_templates: o.active_templates as number,
  };
}

export async function fetchStats(signal?: AbortSignal): Promise<Stats> {
  const res = await fetch(`${env.apiBaseUrl}/v1/stats`, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`stats ${res.status}`);
  return parseStats(await res.json());
}
