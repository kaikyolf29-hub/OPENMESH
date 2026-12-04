import type { ProApiError } from "@openmesh/core";

/** An error the Inspector API turns into an HTTP response (see `ProApiError`). */
export class ProError extends Error implements ProApiError {
  constructor(
    readonly status: ProApiError["status"],
    readonly code: string,
    readonly messageKey: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(code);
  }
}
