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

/** Truncates and redacts provider text before it goes into an error or a log. */
export function safeDetail(text: string): string {
  const cut = text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}...` : text;
  return redactString(cut);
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

const BILLING_WORDS =
  /insufficient[_ ]quota|credit|billing|balance|payment|exceeded your current quota|quota exceeded|out of funds/i;

function retryAfterFrom(headers: Headers): number | undefined {
  const ms = headers.get("retry-after-ms");
  if (ms && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.round(Number(ms));
  return parseRetryAfter(headers.get("retry-after"));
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
    const retryAfterMs = options.headers ? retryAfterFrom(options.headers) : undefined;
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
