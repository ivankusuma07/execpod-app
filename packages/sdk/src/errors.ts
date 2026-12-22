import type { JobResponse } from "@execpod/shared";

/** An error response from the ExecPod API (`{ error: { code, message, details } }`). */
export class ExecPodApiError extends Error {
  override readonly name = "ExecPodApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** The client refused to proceed to protect the caller (e.g. a 402 asking for more than max_usdg). */
export class ExecPodSafetyError extends Error {
  override readonly name = "ExecPodSafetyError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class ExecPodTimeoutError extends Error {
  override readonly name = "ExecPodTimeoutError";
  constructor(
    message: string,
    readonly lastJob: JobResponse | null,
  ) {
    super(message);
  }
}
