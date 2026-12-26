import type {
  Credential,
  FinishReason,
  NormalizedChatRequest,
  NormalizedChunk,
  ProviderAdapter,
  ProviderFailure,
  ProviderTier,
  RealModel,
} from "../../contracts/index.js";
import type { FetchLike } from "../shared/http.js";
import { type ToWireOptions, toOpenAIChatBody } from "../shared/openai-wire.js";
import type { ResponseObserver } from "../shared/openai-wire-adapter.js";
import { parseSse } from "../shared/sse.js";
import { readOpenAIQuota, readRetryAfter } from "./quota.js";
import { asRecord, decodeChat, tokenCount } from "./wire.js";

export interface OpenAICompatibleOptions {
  id?: string;
  tier?: ProviderTier;
  baseUrl?: string;
  suggestedModels?: readonly string[];
  fetch?: FetchLike;
  onResponse?: ResponseObserver;
}

export class ProviderRequestError extends Error {
  constructor(readonly failure: ProviderFailure) {
    super(failure.code ?? failure.kind);
  }
}

function classifyStatus(status: number): ProviderFailure["kind"] {
  if (status === 429) return "rate_limit";
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "no_credit";
  if (status === 408 || status === 504) return "timeout";
  if (status === 499) return "cancelled";
  if (status >= 500) return "server";
  return "bad_request";
}

export async function readProviderErrorCode(response: Response): Promise<unknown> {
  const payload = asRecord(await response.json().catch(() => undefined));
  return asRecord(payload?.error)?.code ?? payload?.code;
}

export function providerEndpoint(baseUrl: string | undefined, path: string): URL {
  const url = URL.parse(baseUrl ?? "");
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new ProviderRequestError({ kind: "bad_request", code: "invalid_provider_url" });
  }
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "") + path;
  return url;
}

export class OpenAICompatibleAdapter implements ProviderAdapter {
  readonly id: string;
  readonly kind = "text";
  readonly tier: ProviderTier;
  readonly suggestedModels: readonly string[];
  private readonly fetcher: FetchLike;

  constructor(private readonly options: OpenAICompatibleOptions = {}) {
    this.id = options.id ?? "openai-compatible";
    this.tier = options.tier ?? "paid";
    this.suggestedModels = options.suggestedModels ?? [];
    this.fetcher = options.fetch ?? globalThis.fetch;
  }

  classifyError(err: unknown): ProviderFailure {
    if (err instanceof ProviderRequestError) return err.failure;
    if (err instanceof Error && err.name === "AbortError") return { kind: "cancelled" };
    if (err instanceof Error && err.name === "TimeoutError") return { kind: "timeout" };
    const status = tokenCount(asRecord(err)?.status);
    if (status !== undefined) return { kind: classifyStatus(status), httpStatus: status };
    return { kind: "server" };
  }

  private requestError(error: unknown, signal?: AbortSignal): ProviderRequestError {
    if (!signal?.aborted) return new ProviderRequestError(this.classifyError(error));
    const reason: unknown = signal.reason;
    const timedOut = reason instanceof Error && reason.name === "TimeoutError";
    return new ProviderRequestError({ kind: timedOut ? "timeout" : "cancelled" });
  }

  readQuota = readOpenAIQuota;

  protected async baseUrl(credential: Credential): Promise<string | undefined> {
    return credential.baseUrl ?? this.options.baseUrl;
  }

  protected async request(
    credential: Credential,
    url: URL,
    signal: AbortSignal | undefined,
    body?: Record<string, unknown>,
  ): Promise<Response> {
    const headers = new Headers({
      accept: body ? "text/event-stream, application/json" : "application/json",
    });
    if (body) headers.set("content-type", "application/json");
    if (credential.getSecret) {
      try {
        const secret = await credential.getSecret();
        if (!secret) throw new Error();
        headers.set("authorization", `Bearer ${secret}`);
      } catch {
        throw new ProviderRequestError({ kind: "auth", code: "missing_provider_secret" });
      }
    }
    const response = await this.fetcher(url, {
      headers,
      ...(signal && { signal }),
      redirect: "error",
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    this.options.onResponse?.({ credential, headers: response.headers });
    if (!response.ok) throw new ProviderRequestError(await this.responseFailure(response));
    return response;
  }

  protected async responseFailure(response: Response): Promise<ProviderFailure> {
    if (response.status === 400) return this.httpFailure(response, await readProviderErrorCode(response));
    await response.body?.cancel().catch(() => {});
    return this.httpFailure(response);
  }

  protected httpFailure(response: Response, providerCode?: unknown): ProviderFailure {
    const retryAfterMs = readRetryAfter(response.headers);
    return {
      kind: classifyStatus(response.status),
      httpStatus: response.status,
      // Forward the routing hint only. The rest of the upstream error may contain secrets.
      ...(providerCode === "context_length_exceeded" && { code: providerCode }),
      ...(retryAfterMs !== undefined && { retryAfterMs }),
    };
  }

  protected mapModel(model: Record<string, unknown>): RealModel | undefined {
    if (typeof model.id === "string" && model.id) return { id: model.id, provider: this.id };
  }

  async listModels(credential: Credential, signal?: AbortSignal): Promise<RealModel[]> {
    try {
      signal?.throwIfAborted();
      const url = providerEndpoint(await this.baseUrl(credential), "/models");
      const response = await this.request(credential, url, signal);
      const payload = asRecord(await response.json());
      signal?.throwIfAborted();
      if (!Array.isArray(payload?.data)) {
        throw new ProviderRequestError({ kind: "server", code: "invalid_model_catalog" });
      }
      return payload.data.flatMap((entry) => {
        const record = asRecord(entry);
        const model = record && this.mapModel(record);
        return model ? [model] : [];
      });
    } catch (error) {
      throw this.requestError(error, signal);
    }
  }

  protected requestBody(req: NormalizedChatRequest, options?: ToWireOptions): Record<string, unknown> {
    // Some compatible providers reject stream_options (including include_usage).
    return { ...toOpenAIChatBody(req, options), stream: true };
  }

  async *chat(
    req: NormalizedChatRequest,
    credential: Credential,
    signal: AbortSignal,
  ): AsyncGenerator<NormalizedChunk> {
    try {
      signal.throwIfAborted();
      const url = providerEndpoint(await this.baseUrl(credential), "/chat/completions");
      const response = await this.request(credential, url, signal, this.requestBody(req));
      if (response.headers.get("content-type")?.includes("application/json")) {
        const result = this.decodePayload(await response.json());
        signal.throwIfAborted();
        if (!result.finish) throw new ProviderRequestError({ kind: "server", code: "incomplete_response" });
        yield* result.chunks;
        yield { type: "done", finishReason: result.finish };
        return;
      }
      const body = response.body;
      if (!body) throw new ProviderRequestError({ kind: "server", code: "missing_response_body" });
      let finish: FinishReason | undefined;
      let terminated = false;
      try {
        for await (const { data } of parseSse(body)) {
          signal.throwIfAborted();
          if (data === "[DONE]") {
            terminated = true;
            break;
          }
          const decoded = this.decodePayload(JSON.parse(data));
          yield* decoded.chunks;
          finish = decoded.finish ?? finish;
        }
      } finally {
        await body.cancel().catch(() => {});
      }
      signal.throwIfAborted();
      if (!terminated && !finish)
        throw new ProviderRequestError({ kind: "server", code: "incomplete_stream" });
      yield { type: "done", finishReason: finish ?? "stop" };
    } catch (err) {
      throw this.requestError(err, signal);
    }
  }

  private decodePayload(payload: unknown) {
    const record = asRecord(payload);
    if (!record || record.error) {
      throw new ProviderRequestError({ kind: "server", code: "invalid_chat_response" });
    }
    return decodeChat(record);
  }
}
