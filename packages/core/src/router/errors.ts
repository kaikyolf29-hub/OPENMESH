import type { MessageKey, MessageParams } from "@openmesh/i18n";
import type { ProviderFailure } from "../contracts/index.js";

export type RouterErrorCode =
  /** No candidate is configured, or all are skipped (circuit open, no quota). */
  | "no_candidates"
  /** Every candidate failed before the first token. */
  | "all_failed"
  /** A hook (spending cap) refused the request. */
  | "blocked"
  /** The client went away or aborted. */
  | "cancelled"
  /** The stream broke after tokens were sent and no failover plan was available. */
  | "stream_interrupted"
  /** Every candidate rejected the request itself (bad request / unsupported input). */
  | "bad_request";

/** A routing failure, carrying the i18n key of the message shown to the user. */
export class RouterError extends Error {
  override readonly name = "RouterError";
  constructor(
    readonly code: RouterErrorCode,
    readonly messageKey: MessageKey,
    readonly params: MessageParams = {},
    readonly extra: { lastFailure?: ProviderFailure; retryAfterMs?: number } = {},
  ) {
    super(`${code}: ${messageKey}`);
  }
}
