/**
 * Anthropic Messages API adapter, built on the official SDK (@anthropic-ai/sdk).
 * References (checked 2026-12): https://platform.claude.com/docs/en/api/messages ,
 * https://platform.claude.com/docs/en/build-with-claude/streaming ,
 * https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking ,
 * https://platform.claude.com/docs/en/api/rate-limits ,
 * https://platform.claude.com/docs/en/build-with-claude/effort ,
 * https://platform.claude.com/docs/en/build-with-claude/pdf-support ,
 * https://platform.claude.com/docs/en/build-with-claude/structured-outputs
 */
import Anthropic from "@anthropic-ai/sdk";
import type {
  ChatMessage,
  ContentPart,
  Credential,
  Effort,
  FinishReason,
  NormalizedChatRequest,
  NormalizedChunk,
  ProviderAdapter,
  ProviderFailure,
  QuotaSnapshot,
  RealModel,
} from "../../contracts/index.js";
import { quotaResetAt } from "../../resilience/quota.js";
import {
  type DocumentPart,
  documentFallbackText,
  documentText,
  isPdf,
  omittedContentNote,
} from "../shared/content.js";
import {
  classifyCommonError,
  type FetchLike,
  failureFromStatus,
  ProviderHttpError,
  ProviderStreamError,
  safeDetail,
} from "../shared/http.js";
import type { ResponseObserver } from "../shared/openai-wire-adapter.js";
import { LruCache } from "../shared/signature-cache.js";

export const ANTHROPIC_DEFAULT_MAX_TOKENS = 16_000;

/** Models that use adaptive thinking: Claude 4.6+ generations, Claude 5 family, Fable and Mythos. */
const MODERN_MODEL =
  /claude-(?:opus|sonnet|haiku)-(?:4-[6-9]|[5-9])|claude-(?:fable|mythos)|^claude-[a-z]+-5/;

export function isModernClaudeModel(model: string): boolean {
  return MODERN_MODEL.test(model);
}

/** Claude Opus 4.5 takes `effort` too, but not its `max` level. Older models have no effort control. */
const OPUS_4_5 = /claude-opus-4-5/;

const ANTHROPIC_EFFORT: Readonly<Record<Effort, NonNullable<Anthropic.OutputConfig["effort"]>>> = {
  instant: "low",
  balanced: "medium",
  deep: "high",
  max: "max",
};

/** The `output_config.effort` to send for this model and OpenMesh effort, or undefined. */
export function anthropicEffort(model: string, effort: Effort): Anthropic.OutputConfig["effort"] | undefined {
  if (isModernClaudeModel(model)) return ANTHROPIC_EFFORT[effort];
  if (OPUS_4_5.test(model)) return effort === "max" ? "high" : ANTHROPIC_EFFORT[effort];
  return undefined;
}

type ThinkingBlocks = (Anthropic.ThinkingBlockParam | Anthropic.RedactedThinkingBlockParam)[];

export interface AnthropicAdapterOptions {
  fetch?: FetchLike;
  onResponse?: ResponseObserver;
  /** Shared cache of thinking blocks per tool call id (tests may inject one). */
  thinkingCache?: LruCache<ThinkingBlocks>;
}

/** Thrown for inputs this provider cannot take (e.g. audio parts). Classified as bad_request. */
class UnsupportedInputError extends Error {
  override readonly name = "UnsupportedInputError";
}

function parseArgs(json: string): Record<string, unknown> {
  if (json.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(json);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

function imageBlock(part: Extract<ContentPart, { type: "image" }>): Anthropic.ImageBlockParam {
  const match = DATA_URL.exec(part.url);
  if (match?.[1] && match[2] !== undefined) {
    if (!IMAGE_TYPES.has(match[1])) throw new UnsupportedInputError(`image type ${match[1]}`);
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: match[1] as Anthropic.Base64ImageSource["media_type"],
        data: match[2],
      },
    };
  }
  return { type: "image", source: { type: "url", url: part.url } };
}

/** PDFs and text documents go as document blocks; other types become a note for the model. */
function documentBlock(part: DocumentPart): Anthropic.DocumentBlockParam | Anthropic.TextBlockParam {
  let block: Anthropic.DocumentBlockParam;
  if (isPdf(part)) {
    block = { type: "document", source: { type: "base64", media_type: "application/pdf", data: part.data } };
  } else {
    const text = documentText(part);
    if (text === undefined) return { type: "text", text: omittedContentNote(`document ${part.mediaType}`) };
    block = { type: "document", source: { type: "text", media_type: "text/plain", data: text } };
  }
  if (part.name) block.title = part.name;
  return block;
}

function userBlocks(content: ChatMessage["content"]): Anthropic.ContentBlockParam[] {
  if (content === null) return [];
  if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }];
  return content.map((part): Anthropic.ContentBlockParam => {
    if (part.type === "text") return { type: "text", text: part.text };
    if (part.type === "image") return imageBlock(part);
    if (part.type === "document") return documentBlock(part);
    // Audio must be transcribed first (chaining rule, docs/SPEC.md section 5).
    throw new UnsupportedInputError("audio input");
  });
}

type ToolResultContent = Exclude<Anthropic.ToolResultBlockParam["content"], string | undefined>;

/** Tool results keep their images and documents (a PDF Claude Code read with its Read tool). */
function toolResultContent(content: ChatMessage["content"]): string | ToolResultContent {
  if (content === null || typeof content === "string") return content ?? "";
  if (content.every((p) => p.type === "text")) return textOf(content);
  return content.map((part): ToolResultContent[number] => {
    if (part.type === "text") return { type: "text", text: part.text };
    if (part.type === "document") return documentBlock(part);
    if (part.type === "image") {
      try {
        return imageBlock(part);
      } catch {
        return { type: "text", text: omittedContentNote("image") };
      }
    }
    return { type: "text", text: omittedContentNote(part.type) };
  });
}

function textOf(content: ChatMessage["content"]): string {
  if (content === null) return "";
  if (typeof content === "string") return content;
  return content
    .map((p) => (p.type === "text" ? p.text : p.type === "document" ? documentFallbackText(p) : ""))
    .join("");
}

export interface AnthropicRequestParts {
  system?: Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
}

/** Converts normalized messages to Anthropic `system` + `messages`, merging same-role turns. */
export function toAnthropicMessages(
  messages: readonly ChatMessage[],
  thinkingCache?: LruCache<ThinkingBlocks>,
): AnthropicRequestParts {
  const system: Anthropic.TextBlockParam[] = [];
  const out: Anthropic.MessageParam[] = [];

  const push = (role: "user" | "assistant", blocks: Anthropic.ContentBlockParam[]): void => {
    if (blocks.length === 0) return;
    const last = out.at(-1);
    if (last && last.role === role && Array.isArray(last.content)) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };

  for (const message of messages) {
    switch (message.role) {
      case "system": {
        const text = textOf(message.content);
        if (text) {
          const block: Anthropic.TextBlockParam = { type: "text", text };
          if (message.cacheHint) block.cache_control = { type: "ephemeral" };
          system.push(block);
        }
        break;
      }
      case "user": {
        const blocks = userBlocks(message.content);
        const lastBlock = blocks.at(-1);
        if (message.cacheHint && lastBlock && lastBlock.type === "text")
          lastBlock.cache_control = { type: "ephemeral" };
        push("user", blocks);
        break;
      }
      case "assistant": {
        const blocks: Anthropic.ContentBlockParam[] = [];
        const firstCall = message.toolCalls?.[0];
        const thinking = firstCall ? thinkingCache?.get(firstCall.id) : undefined;
        if (thinking) blocks.push(...thinking);
        const text = textOf(message.content);
        if (text) blocks.push({ type: "text", text });
        for (const call of message.toolCalls ?? []) {
          blocks.push({ type: "tool_use", id: call.id, name: call.name, input: parseArgs(call.arguments) });
        }
        push("assistant", blocks);
        break;
      }
      case "tool": {
        const result: Anthropic.ToolResultBlockParam = {
          type: "tool_result",
          tool_use_id: message.toolCallId ?? "",
          content: toolResultContent(message.content),
        };
        push("user", [result]);
        break;
      }
    }
  }
  return system.length > 0 ? { system, messages: out } : { messages: out };
}

/** Smallest manual thinking budget Anthropic accepts. */
const MIN_THINKING_BUDGET = 1024;

/** Builds the full streaming request body for `messages.create`. */
export function toAnthropicRequest(
  req: NormalizedChatRequest,
  thinkingCache?: LruCache<ThinkingBlocks>,
): Anthropic.MessageCreateParamsStreaming {
  const { system, messages } = toAnthropicMessages(req.messages, thinkingCache);
  const modern = isModernClaudeModel(req.model);
  const maxTokens = req.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS;
  const body: Anthropic.MessageCreateParamsStreaming = {
    model: req.model,
    max_tokens: maxTokens,
    messages,
    stream: true,
  };
  if (system) body.system = system;
  if (req.stop?.length) body.stop_sequences = req.stop;
  if (req.tools?.length) {
    body.tools = req.tools.map((tool) => {
      const def: Anthropic.Tool = {
        name: tool.name,
        input_schema: { type: "object", ...tool.parameters } as Anthropic.Tool.InputSchema,
      };
      if (tool.description) def.description = tool.description;
      // Strict tool use: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
      if (tool.strict !== undefined) def.strict = tool.strict;
      return def;
    });
  }
  if (req.toolChoice !== undefined) {
    body.tool_choice =
      req.toolChoice === "auto"
        ? { type: "auto" }
        : req.toolChoice === "none"
          ? { type: "none" }
          : req.toolChoice === "required"
            ? { type: "any" }
            : { type: "tool", name: req.toolChoice.name };
  }
  // temperature/top_p are not sent: current models reject them and the SDK no longer types them.
  // Thinking only works with tool_choice auto/none; a forced tool call wins over reasoning.
  // https://platform.claude.com/docs/en/build-with-claude/extended-thinking
  const forcesTool = req.toolChoice === "required" || typeof req.toolChoice === "object";
  if (req.reasoning === true && !forcesTool) {
    if (modern) body.thinking = { type: "adaptive", display: "summarized" };
    // Manual thinking needs budget_tokens >= 1024 and strictly below max_tokens; a shorter output
    // limit cannot hold it, so thinking stays off instead of sending a request Anthropic rejects.
    // https://platform.claude.com/docs/en/build-with-claude/extended-thinking#budget-rules-and-tuning
    else if (maxTokens > MIN_THINKING_BUDGET) {
      body.thinking = { type: "enabled", budget_tokens: Math.min(8000, maxTokens - 1) };
    }
  }
  const outputConfig: Anthropic.OutputConfig = {};
  const effort = req.effort ? anthropicEffort(req.model, req.effort) : undefined;
  if (effort) outputConfig.effort = effort;
  if (req.responseFormat?.type === "json_schema") {
    outputConfig.format = {
      type: "json_schema",
      schema: req.responseFormat.schema as Record<string, unknown>,
    };
  }
  if (Object.keys(outputConfig).length > 0) body.output_config = outputConfig;
  return body;
}

export function finishReasonFromAnthropic(reason: string | null | undefined): FinishReason {
  switch (reason) {
    case "max_tokens":
    case "model_context_window_exceeded":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "refusal":
      return "content_filter";
    default:
      return "stop";
  }
}

/** Converts Anthropic raw stream events into normalized chunks. */
export class AnthropicStreamParser {
  private readonly blocks = new Map<
    number,
    { kind: string; toolIndex?: number; thinking?: string; signature?: string }
  >();
  private nextToolIndex = 0;
  private inputTokens = 0;
  private cachedTokens: number | undefined;
  private outputTokens = 0;
  private stopReason: string | null | undefined;
  private stopped = false;
  private readonly thinkingBlocks: ThinkingBlocks = [];
  private readonly toolIds: string[] = [];

  push(event: Anthropic.RawMessageStreamEvent): NormalizedChunk[] {
    switch (event.type) {
      case "message_start": {
        const u = event.message.usage;
        const cacheRead = u.cache_read_input_tokens ?? 0;
        this.inputTokens = u.input_tokens + cacheRead + (u.cache_creation_input_tokens ?? 0);
        if (u.cache_read_input_tokens !== null && u.cache_read_input_tokens !== undefined)
          this.cachedTokens = cacheRead;
        this.outputTokens = u.output_tokens;
        return [];
      }
      case "content_block_start": {
        const block = event.content_block;
        if (block.type === "tool_use") {
          const toolIndex = this.nextToolIndex++;
          this.blocks.set(event.index, { kind: "tool_use", toolIndex });
          this.toolIds.push(block.id);
          return [
            { type: "tool_call", index: toolIndex, id: block.id, name: block.name, argumentsDelta: "" },
          ];
        }
        if (block.type === "thinking") {
          this.blocks.set(event.index, {
            kind: "thinking",
            thinking: block.thinking,
            signature: block.signature,
          });
          return block.thinking ? [{ type: "reasoning", text: block.thinking }] : [];
        }
        if (block.type === "redacted_thinking") {
          this.thinkingBlocks.push({ type: "redacted_thinking", data: block.data });
          this.blocks.set(event.index, { kind: "redacted_thinking" });
          return [];
        }
        this.blocks.set(event.index, { kind: block.type });
        return block.type === "text" && block.text ? [{ type: "text", text: block.text }] : [];
      }
      case "content_block_delta": {
        const state = this.blocks.get(event.index);
        const delta = event.delta;
        if (delta.type === "text_delta") return [{ type: "text", text: delta.text }];
        if (delta.type === "thinking_delta") {
          if (state) state.thinking = (state.thinking ?? "") + delta.thinking;
          return [{ type: "reasoning", text: delta.thinking }];
        }
        if (delta.type === "signature_delta") {
          if (state) state.signature = (state.signature ?? "") + delta.signature;
          return [];
        }
        if (delta.type === "input_json_delta" && state?.toolIndex !== undefined) {
          return [{ type: "tool_call", index: state.toolIndex, argumentsDelta: delta.partial_json }];
        }
        return [];
      }
      case "content_block_stop": {
        const state = this.blocks.get(event.index);
        if (state?.kind === "thinking" && state.signature) {
          this.thinkingBlocks.push({
            type: "thinking",
            thinking: state.thinking ?? "",
            signature: state.signature,
          });
        }
        return [];
      }
      case "message_delta": {
        this.stopReason = event.delta.stop_reason;
        if (event.usage.output_tokens !== null && event.usage.output_tokens !== undefined) {
          this.outputTokens = event.usage.output_tokens;
        }
        return [];
      }
      case "message_stop": {
        this.stopped = true;
        const usage: NormalizedChunk = {
          type: "usage",
          usage: { inputTokens: this.inputTokens, outputTokens: this.outputTokens },
        };
        if (this.cachedTokens !== undefined) usage.usage.cachedInputTokens = this.cachedTokens;
        return [usage, { type: "done", finishReason: finishReasonFromAnthropic(this.stopReason) }];
      }
      default:
        return [];
    }
  }

  get finished(): boolean {
    return this.stopped;
  }

  /** Thinking blocks to replay with the tool calls of this turn, keyed by the first tool call id. */
  thinkingForTools(): { toolId: string; blocks: ThinkingBlocks } | undefined {
    const toolId = this.toolIds[0];
    return toolId && this.thinkingBlocks.length > 0 ? { toolId, blocks: this.thinkingBlocks } : undefined;
  }
}

/** Reads `anthropic-ratelimit-*` headers. */
export function readAnthropicRateLimitHeaders(headers: Headers): QuotaSnapshot | undefined {
  const num = (name: string): number | undefined => {
    const v = headers.get(name);
    if (v === null || v.trim() === "") return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const snap: QuotaSnapshot = { window: "minute" };
  const fields: [keyof QuotaSnapshot, string][] = [
    ["requestsLimit", "anthropic-ratelimit-requests-limit"],
    ["requestsRemaining", "anthropic-ratelimit-requests-remaining"],
    ["tokensLimit", "anthropic-ratelimit-tokens-limit"],
    ["tokensRemaining", "anthropic-ratelimit-tokens-remaining"],
  ];
  let found = false;
  for (const [key, header] of fields) {
    const value = num(header);
    if (value !== undefined) {
      (snap as Record<string, number | string>)[key] = value;
      found = true;
    }
  }
  const dateOf = (name: string): number | undefined => {
    const at = Date.parse(headers.get(name) ?? "");
    return Number.isNaN(at) ? undefined : at;
  };
  const resetAt = quotaResetAt({
    requestsRemaining: snap.requestsRemaining,
    tokensRemaining: snap.tokensRemaining,
    requestsResetAt: dateOf("anthropic-ratelimit-requests-reset"),
    tokensResetAt: dateOf("anthropic-ratelimit-tokens-reset"),
  });
  if (resetAt !== undefined) snap.resetAt = resetAt;
  return found ? snap : undefined;
}

/** Native list of models: https://platform.claude.com/docs/en/api/models-list */
function toRealModel(model: Anthropic.ModelInfo): RealModel {
  return {
    id: model.id,
    provider: "anthropic",
    displayName: model.display_name,
    supportsTools: true,
    supportsVision: true,
  };
}

export function createAnthropicAdapter(options: AnthropicAdapterOptions = {}): ProviderAdapter {
  const thinkingCache = options.thinkingCache ?? new LruCache<ThinkingBlocks>();

  const clientFor = async (cred: Credential): Promise<Anthropic> => {
    const apiKey = cred.getSecret ? await cred.getSecret() : undefined;
    if (!apiKey) throw new ProviderHttpError(401, "", new Headers(), "missing_api_key");
    const clientOptions: ConstructorParameters<typeof Anthropic>[0] = {
      apiKey,
      // The router does retries and failover itself.
      maxRetries: 0,
    };
    if (cred.baseUrl) clientOptions.baseURL = cred.baseUrl;
    if (options.fetch) clientOptions.fetch = options.fetch as NonNullable<typeof clientOptions>["fetch"];
    return new Anthropic(clientOptions);
  };

  return {
    id: "anthropic",
    kind: "text",
    tier: "paid",

    restoredInputBytes(req) {
      // Mirrors toAnthropicMessages: an assistant turn with tool calls gets its cached thinking back.
      let bytes = 0;
      for (const m of req.messages) {
        const first = m.role === "assistant" ? m.toolCalls?.[0] : undefined;
        for (const b of (first && thinkingCache.get(first.id)) || [])
          bytes += Buffer.byteLength(b.type === "thinking" ? b.thinking + b.signature : b.data, "utf8");
      }
      return bytes;
    },

    async listModels(cred, signal) {
      const client = await clientFor(cred);
      const models: RealModel[] = [];
      for await (const model of client.models.list(
        { limit: 100 },
        { fetchOptions: { redirect: "error" }, ...(signal && { signal }) },
      )) {
        models.push(toRealModel(model));
      }
      return models;
    },

    async *chat(req, cred, signal): AsyncGenerator<NormalizedChunk> {
      const client = await clientFor(cred);
      const body = toAnthropicRequest(req, thinkingCache);
      const { data: stream, response } = await client.messages.create(body, { signal }).withResponse();
      if (options.onResponse) {
        const quota = readAnthropicRateLimitHeaders(response.headers);
        options.onResponse(
          quota
            ? { credential: cred, headers: response.headers, quota }
            : { credential: cred, headers: response.headers },
        );
      }
      const parser = new AnthropicStreamParser();
      for await (const event of stream) {
        for (const piece of parser.push(event)) yield piece;
      }
      if (!parser.finished) throw new ProviderStreamError("stream ended without message_stop");
      const thinking = parser.thinkingForTools();
      if (thinking) thinkingCache.set(thinking.toolId, thinking.blocks);
    },

    classifyError(err): ProviderFailure {
      if (err instanceof UnsupportedInputError)
        return { kind: "bad_request", code: "unsupported_input", detail: err.message };
      if (err instanceof Anthropic.APIUserAbortError) return { kind: "cancelled" };
      if (err instanceof Anthropic.APIConnectionTimeoutError) return { kind: "timeout" };
      if (err instanceof Anthropic.APIConnectionError) return { kind: "unavailable", code: "network" };
      if (err instanceof Anthropic.APIError && typeof err.status === "number") {
        const code = err.type ?? err.errorCode ?? undefined;
        if (code === "billing_error") {
          return { kind: "no_credit", httpStatus: err.status, code, detail: safeDetail(err.message) };
        }
        const opts: { body?: string; code?: string; headers?: Headers } = { body: safeDetail(err.message) };
        if (code) opts.code = code;
        if (err.headers) opts.headers = err.headers;
        return failureFromStatus(err.status, opts);
      }
      return classifyCommonError(err);
    },

    readQuota: readAnthropicRateLimitHeaders,
  };
}
