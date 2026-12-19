import { type MessageKey, type MessageParams, t } from "@openmesh/i18n";
import type { RouterError } from "../router/index.js";
import { isPromptTooLong } from "./routing.js";

type ErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "insufficient_quota"
  | "server_error"
  | "service_unavailable";

/** OpenAI-shaped error body: https://platform.openai.com/docs/guides/error-codes */
export function errorBody(
  key: MessageKey,
  params: MessageParams,
  type: ErrorType,
  code: string | null,
  param: string | null = null,
) {
  return { error: { message: t(key, params), type, param, code } };
}

export function routerErrorResponse(err: RouterError): {
  status: number;
  body: ReturnType<typeof errorBody>;
  retryAfterMs?: number;
} {
  const last = err.extra.lastFailure;
  if (last?.code === "invalid_provider_output")
    return {
      status: 502,
      body: errorBody(err.messageKey, err.params, "server_error", "invalid_provider_output"),
    };
  switch (err.code) {
    case "blocked":
      return {
        status: 402,
        body: errorBody(err.messageKey, err.params, "insufficient_quota", "budget_blocked"),
      };
    case "bad_request":
      if (isPromptTooLong(last)) {
        return {
          status: 400,
          body: errorBody(
            "server.error.promptTooLong",
            err.params,
            "invalid_request_error",
            "context_length_exceeded",
          ),
        };
      }
      return {
        status: 400,
        body: errorBody(err.messageKey, err.params, "invalid_request_error", "upstream_rejected"),
      };
    case "cancelled":
      return {
        status: 499,
        body: errorBody(err.messageKey, err.params, "invalid_request_error", "cancelled"),
      };
    case "all_failed":
    case "no_candidates": {
      const rateLimited = last?.kind === "rate_limit";
      const out: { status: number; body: ReturnType<typeof errorBody>; retryAfterMs?: number } = {
        status: rateLimited ? 429 : 503,
        body: errorBody(
          err.messageKey,
          err.params,
          rateLimited ? "rate_limit_error" : "service_unavailable",
          err.code,
        ),
      };
      if (err.extra.retryAfterMs !== undefined) out.retryAfterMs = err.extra.retryAfterMs;
      return out;
    }
    default:
      return { status: 502, body: errorBody(err.messageKey, err.params, "server_error", err.code) };
  }
}
