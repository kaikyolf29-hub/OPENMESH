import type { ProviderFailure } from "../../contracts/index.js";
import { redactString } from "../../logging/redact.js";
import { parseRetryAfter } from "../../resilience/backoff.js";

/** `fetch` signature adapters accept, so tests can inject a fake. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const MAX_DETAIL = 500;

/** A provider answered with a non-2xx status (or an error event inside a stream). */
export class ProviderHttpError extends Error {
  override readonly name = "ProviderHttpError";
  constructor(
    readonly status: number,
    /** Response body, truncated and redacted. Debug only. */
    readonly body: string,
    readonly headers: Headers = new Headers(),
    /** Provider error code/type when the body had one (e.g. `rate_limit_error`, `sem_modelo`). */
    readonly code?: string,
  ) {
    super(`HTTP ${status}${code ? ` (${code})` : ""}`);
  }
}

/** The stream ended or broke before the provider said it was done. */
export class ProviderStreamError extends Error {
  override readonly name = "ProviderStreamError";
}

/**
 * Redacts and then truncates provider text before it goes into an error or a log. Redacting first
 * matters: a cut through the middle of a key would leave a fragment the redactor can't recognize.
 */
export function safeDetail(text: string): string {
  const clean = redactString(text);
  return clean.length > MAX_DETAIL ? `${clean.slice(0, MAX_DETAIL)}...` : clean;
}

function errorCodeFrom(body: string): string | undefined {
  try {
    const json = JSON.parse(body) as {
      error?: { code?: unknown; type?: unknown; status?: unknown } | string;
    };
    const err = json.error;
    if (typeof err === "string") return err;
    const code = err?.code ?? err?.type ?? err?.status;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Builds a ProviderHttpError from a failed response, reading (and redacting) its body. */
export async function httpErrorFrom(res: Response): Promise<ProviderHttpError> {
  let body = "";
  try {
    body = await res.text();
  } catch {
    // Body unreadable: the status alone is enough to classify.
  }
  return new ProviderHttpError(res.status, safeDetail(body), res.headers, errorCodeFrom(body));
}

/**
 * Evidence that the account ran out of money, as opposed to a temporary RPM/TPM/daily quota.
 * Generic wording such as "quota exceeded" or "check your plan and billing details" is left out on
 * purpose: Gemini uses it for plain rate limits (https://ai.google.dev/gemini-api/docs/rate-limits).
 */
const BILLING_WORDS =
  /insufficient[_ ]quota|insufficient[_ ]balance|credit[_ ]balance|out of (funds|credits?)|no credits? (left|remaining)|credits? (are |is |have been )?(depleted|exhausted|used up)|billing[_ ]hard[_ ]limit|billing hard limit|payment[_ ]required|add (more )?credits?/i;

function retryAfterFrom(headers: Headers): number | undefined {
  const ms = headers.get("retry-after-ms");
  if (ms && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.round(Number(ms));
  return parseRetryAfter(headers.get("retry-after"));
}

/** Retry hints some providers put only in the body (Gemini: RetryInfo.retryDelay, "Please retry in 41.2s"). */
function retryAfterFromBody(body: string | undefined): number | undefined {
  const match = body?.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"|retry in (\d+(?:\.\d+)?)\s*s\b/i);
  const seconds = match?.[1] ?? match?.[2];
  return seconds === undefined ? undefined : Math.round(Number(seconds) * 1000);
}

/** Maps an HTTP status (plus body hints) to the router's failure kinds. */
export function failureFromStatus(
  status: number,
  options: { body?: string; code?: string; headers?: Headers } = {},
): ProviderFailure {
  const text = `${options.code ?? ""} ${options.body ?? ""}`;
  const failure = (kind: ProviderFailure["kind"]): ProviderFailure => {
    const f: ProviderFailure = { kind, httpStatus: status };
    if (options.code) f.code = options.code;
    if (options.body) f.detail = options.body;
    const retryAfterMs =
      (options.headers ? retryAfterFrom(options.headers) : undefined) ??
      (kind === "rate_limit" ? retryAfterFromBody(options.body) : undefined);
    if (retryAfterMs !== undefined) f.retryAfterMs = retryAfterMs;
    return f;
  };
  if (status === 401) return failure("auth");
  if (status === 402) return failure("no_credit");
  if (status === 403) return failure(BILLING_WORDS.test(text) ? "no_credit" : "auth");
  if (status === 408) return failure("timeout");
  if (status === 409) return failure("busy");
  if (status === 429) return failure(BILLING_WORDS.test(text) ? "no_credit" : "rate_limit");
  if (status === 499) return failure("cancelled");
  if (status === 504) return failure("timeout");
  if (status >= 500) return failure("server");
  return failure("bad_request");
}

function isAbortLike(err: unknown): err is Error {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
}

/**
 * Generic classification shared by HTTP adapters: HTTP errors by status, aborts as cancelled or
 * timeout, network errors (connection refused, DNS) as unavailable, broken streams as server.
 */
export function classifyCommonError(err: unknown, signal?: AbortSignal): ProviderFailure {
  if (err instanceof ProviderHttpError) {
    const opts: { body?: string; code?: string; headers?: Headers } = {
      body: err.body,
      headers: err.headers,
    };
    if (err.code) opts.code = err.code;
    return failureFromStatus(err.status, opts);
  }
  if (err instanceof ProviderStreamError) return { kind: "server", detail: safeDetail(err.message) };
  if (isAbortLike(err)) {
    const reason: unknown = signal?.reason;
    const timedOut =
      err.name === "TimeoutError" || (reason instanceof Error && reason.name === "TimeoutError");
    return { kind: timedOut ? "timeout" : "cancelled", detail: safeDetail(err.message) };
  }
  if (err instanceof TypeError || (err instanceof Error && "code" in err)) {
    // fetch() network failures surface as TypeError("fetch failed") with a system error cause.
    return { kind: "unavailable", code: "network", detail: safeDetail(String((err as Error).message)) };
  }
  return { kind: "server", detail: safeDetail(err instanceof Error ? err.message : String(err)) };
}

/** Joins a base URL and a path without doubling or dropping slashes. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}
