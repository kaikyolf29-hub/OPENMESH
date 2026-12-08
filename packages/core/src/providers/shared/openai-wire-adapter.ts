import type {
  Credential,
  Effort,
  NormalizedChatRequest,
  NormalizedChunk,
  ProviderAdapter,
  ProviderFailure,
  ProviderTier,
  QuotaSnapshot,
  RealModel,
} from "../../contracts/index.js";
import {
  classifyCommonError,
  type FetchLike,
  httpErrorFrom,
  joinUrl,
  ProviderHttpError,
  ProviderStreamError,
  safeDetail,
} from "./http.js";
import {
  type OpenAIStreamChunk,
  OpenAIStreamParser,
  readOpenAIRateLimitHeaders,
  toOpenAIChatBody,
} from "./openai-wire.js";
import { parseSse } from "./sse.js";

/** Called after every successful response, so the router can feed its quota tracker. */
export type ResponseObserver = (info: {
  credential: Credential;
  headers: Headers;
  quota?: QuotaSnapshot;
}) => void;

export interface OpenAIWireAdapterOptions {
  id: string;
  tier: ProviderTier;
  /** Used when the credential has no `baseUrl`. Must include the version prefix, e.g. `.../v1`. */
  defaultBaseUrl?: string;
  fetch?: FetchLike;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  /** The server reads PDFs as `file` parts, for every model or per model (see `ToWireOptions`). */
  documents?: boolean | ((model: string) => boolean);
  /** Maps the OpenMesh effort to `reasoning_effort` for one model; undefined leaves it out. */
  reasoningEffort?: (model: string, effort: Effort) => string | undefined;
  /** Builds auth headers. Default: `Authorization: Bearer <secret>` when there is a secret. */
  authHeaders?: (secret: string | undefined) => Record<string, string>;
  /** Last chance to adjust the body for one provider (e.g. Ignis `chat_template_kwargs`). */
  transformBody?: (
    body: Record<string, unknown>,
    req: NormalizedChatRequest,
    cred: Credential,
  ) => Record<string, unknown>;
  /** Maps one entry of `GET /models` to a RealModel. Return undefined to hide it. */
  mapModel?: (entry: { id: string; [k: string]: unknown }, adapterId: string) => RealModel | undefined;
  onResponse?: ResponseObserver;
}

/**
 * Generic adapter for any server speaking the OpenAI Chat Completions format. The OpenAI preset
 * uses it directly; the OpenAI-compatible base for free providers, Ignis and custom providers
 * (Codex package #57) can build on it too.
 */
export function createOpenAIWireAdapter(options: OpenAIWireAdapterOptions): ProviderAdapter {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const authHeaders =
    options.authHeaders ??
    ((secret: string | undefined): Record<string, string> =>
      secret ? { authorization: `Bearer ${secret}` } : {});

  const baseUrl = (cred: Credential): string => {
    const base = cred.baseUrl ?? options.defaultBaseUrl;
    if (!base) throw new ProviderHttpError(400, "", new Headers(), "missing_base_url");
    return base;
  };

  const headersFor = async (cred: Credential): Promise<Record<string, string>> => {
    const secret = cred.getSecret ? await cred.getSecret() : undefined;
    return { "content-type": "application/json", accept: "application/json", ...authHeaders(secret) };
  };

  return {
    id: options.id,
    kind: "text",
    tier: options.tier,

    async listModels(cred, signal) {
      const init: RequestInit = { headers: await headersFor(cred), redirect: "error" };
      if (signal) init.signal = signal;
      const res = await doFetch(joinUrl(baseUrl(cred), "models"), init);
      if (!res.ok) throw await httpErrorFrom(res);
      const json = (await res.json()) as { data?: { id: string; [k: string]: unknown }[] };
      const models: RealModel[] = [];
      for (const entry of json.data ?? []) {
        const model = options.mapModel
          ? options.mapModel(entry, options.id)
          : { id: entry.id, provider: options.id };
        if (model) models.push(model);
      }
      return models;
    },

    async *chat(req, cred, signal): AsyncGenerator<NormalizedChunk> {
      const wire = toOpenAIChatBody(req, {
        stream: true,
        ...(options.maxTokensField ? { maxTokensField: options.maxTokensField } : {}),
        ...(options.documents ? { documents: options.documents } : {}),
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      }) as Record<string, unknown>;
      const body = options.transformBody ? options.transformBody(wire, req, cred) : wire;
      const res = await doFetch(joinUrl(baseUrl(cred), "chat/completions"), {
        method: "POST",
        headers: { ...(await headersFor(cred)), accept: "text/event-stream" },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw await httpErrorFrom(res);
      if (options.onResponse) {
        const quota = readOpenAIRateLimitHeaders(res.headers);
        options.onResponse(
          quota
            ? { credential: cred, headers: res.headers, quota }
            : { credential: cred, headers: res.headers },
        );
      }
      if (!res.body) throw new ProviderStreamError("empty response body");

      const parser = new OpenAIStreamParser();
      for await (const event of parseSse(res.body)) {
        if (event.data === "[DONE]") break;
        let chunk: OpenAIStreamChunk;
        try {
          chunk = JSON.parse(event.data) as OpenAIStreamChunk;
        } catch {
          throw new ProviderStreamError("invalid JSON in stream");
        }
        if (chunk.error) {
          const status = typeof chunk.error.code === "number" ? chunk.error.code : 500;
          const code = typeof chunk.error.code === "string" ? chunk.error.code : chunk.error.type;
          throw new ProviderHttpError(status, safeDetail(JSON.stringify(chunk.error)), new Headers(), code);
        }
        for (const piece of parser.push(chunk)) yield piece;
      }
      const done = parser.finish();
      if (!done) throw new ProviderStreamError("stream ended without a finish reason");
      yield done;
    },

    classifyError(err): ProviderFailure {
      return classifyCommonError(err);
    },

    readQuota(headers) {
      return readOpenAIRateLimitHeaders(headers);
    },
  };
}
