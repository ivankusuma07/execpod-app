import { z } from "zod";

export const ERROR_CODES = [
  "INVALID_REQUEST",
  "UNKNOWN_TEMPLATE",
  "MODEL_NOT_ALLOWED",
  "INPUT_TOO_LARGE",
  "PARAM_OUT_OF_RANGE",
  "MAX_USDG_TOO_LOW",
  "PAYMENT_REQUIRED",
  "PAYMENT_INVALID",
  "INSUFFICIENT_USDG",
  "PERMIT2_ALLOWANCE_REQUIRED",
  "RATE_LIMITED",
  "JOB_NOT_FOUND",
  "CAPACITY_UNAVAILABLE",
  "INTERNAL",
] as const;
export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const ERROR_HTTP_STATUS: Readonly<Record<ErrorCode, number>> = {
  INVALID_REQUEST: 400,
  UNKNOWN_TEMPLATE: 400,
  MODEL_NOT_ALLOWED: 400,
  INPUT_TOO_LARGE: 413,
  PARAM_OUT_OF_RANGE: 400,
  MAX_USDG_TOO_LOW: 400,
  PAYMENT_REQUIRED: 402,
  PAYMENT_INVALID: 402,
  INSUFFICIENT_USDG: 402,
  PERMIT2_ALLOWANCE_REQUIRED: 412,
  RATE_LIMITED: 429,
  JOB_NOT_FOUND: 404,
  CAPACITY_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export const apiErrorSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).default({}),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export class ExecPodError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ExecPodError";
  }
  get status(): number {
    return ERROR_HTTP_STATUS[this.code];
  }
  toJSON(): ApiError {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}
