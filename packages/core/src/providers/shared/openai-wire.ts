/**
 * OpenAI Chat Completions wire format, shared by every OpenAI-shaped adapter (OpenAI itself and
 * the OpenAI-compatible base used for free providers, Ignis and custom providers) and by the
 * server, which speaks this format to clients.
 * Reference: https://platform.openai.com/docs/api-reference/chat/create and
 * https://platform.openai.com/docs/api-reference/chat-streaming
 */
import type {
  ChatMessage,
  ContentPart,
  FinishReason,
  NormalizedChatRequest,
  NormalizedChunk,
  QuotaSnapshot,
  ToolCall,
  ToolDefinition,
} from "../../contracts/index.js";
import { parseDuration } from "../../resilience/backoff.js";
import { quotaResetAt } from "../../resilience/quota.js";

// ---------------------------------------------------------------------------
// Wire types (only the fields OpenMesh reads or writes)
// ---------------------------------------------------------------------------

export type OpenAIContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } }
  | { type: "input_audio"; input_audio: { data: string; format: "wav" | "mp3" } };

export interface OpenAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface OpenAIMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | OpenAIContentPart[] | null;
  name?: string;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
  /** Non-standard, sent by reasoning models on several OpenAI-compatible servers (Ignis, vLLM). */
  reasoning_content?: string;
}

export interface OpenAITool {
  type: "function";
  function: { name: string; description?: string; parameters?: Record<string, unknown>; strict?: boolean };
}

export type OpenAIToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

export interface OpenAIChatBody {
  model: string;
  messages: OpenAIMessage[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  tools?: OpenAITool[];
  tool_choice?: OpenAIToolChoice;
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string | string[];
  response_format?:
    | { type: "text" }
    | { type: "json_object" }
    | {
        type: "json_schema";
        json_schema: { name: string; schema?: unknown; strict?: boolean; description?: string };
      };
  reasoning_effort?: string;
  [extra: string]: unknown;
}

export interface OpenAIUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

export interface OpenAIStreamChunk {
  id?: string;
  object?: string;
  created?: number;
  model?: string;
  choices?: {
    index?: number;
    delta?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: {
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: OpenAIUsage | null;
  error?: { message?: string; code?: string | number; type?: string };
}

// ---------------------------------------------------------------------------
// Normalized -> wire
// ---------------------------------------------------------------------------

function partToWire(part: ContentPart): OpenAIContentPart {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image":
      return {
        type: "image_url",
        image_url: part.detail ? { url: part.url, detail: part.detail } : { url: part.url },
      };
    case "audio":
      return { type: "input_audio", input_audio: { data: part.data, format: part.format } };
  }
}

export function messageToWire(message: ChatMessage): OpenAIMessage {
  const content =
    message.content === null || typeof message.content === "string"
      ? message.content
      : message.content.map(partToWire);
  const out: OpenAIMessage = { role: message.role, content };
  if (message.name) out.name = message.name;
  if (message.role === "assistant" && message.toolCalls?.length) {
    out.tool_calls = message.toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.arguments },
    }));
  }
  if (message.role === "tool" && message.toolCallId) out.tool_call_id = message.toolCallId;
  return out;
}

export function toolsToWire(tools: readonly ToolDefinition[]): OpenAITool[] {
  return tools.map((tool) => {
    const fn: OpenAITool["function"] = { name: tool.name, parameters: tool.parameters };
    if (tool.description) fn.description = tool.description;
    return { type: "function", function: fn };
  });
}

export interface ToWireOptions {
  stream?: boolean;
  /** OpenAI's own API wants `max_completion_tokens`; most compatible servers still want `max_tokens`. */
  maxTokensField?: "max_tokens" | "max_completion_tokens";
}

/** Builds an OpenAI Chat Completions body from a normalized request. `extra` fields pass through. */
export function toOpenAIChatBody(req: NormalizedChatRequest, options: ToWireOptions = {}): OpenAIChatBody {
  const body: OpenAIChatBody = {
    ...(req.extra ?? {}),
    model: req.model,
    messages: req.messages.map(messageToWire),
  };
  if (options.stream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }
  if (req.tools?.length) body.tools = toolsToWire(req.tools);
  if (req.toolChoice !== undefined) {
    body.tool_choice =
      typeof req.toolChoice === "string"
        ? req.toolChoice
        : { type: "function", function: { name: req.toolChoice.name } };
  }
  if (req.maxTokens !== undefined) body[options.maxTokensField ?? "max_tokens"] = req.maxTokens;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.topP !== undefined) body.top_p = req.topP;
  if (req.stop?.length) body.stop = req.stop;
  if (req.responseFormat?.type === "json_schema") {
    // Keep what the client asked for (name, strict, description) when the request came in OpenAI format.
    const original = (req.extra?.response_format as { json_schema?: Record<string, unknown> } | undefined)
      ?.json_schema;
    const jsonSchema: { name: string; schema?: unknown; strict?: boolean; description?: string } = {
      name: typeof original?.name === "string" ? original.name : "response",
      schema: req.responseFormat.schema,
    };
    if (typeof original?.strict === "boolean") jsonSchema.strict = original.strict;
    if (typeof original?.description === "string") jsonSchema.description = original.description;
    body.response_format = { type: "json_schema", json_schema: jsonSchema };
  } else if (req.responseFormat) {
    body.response_format = req.responseFormat;
  }
  return body;
}

// ---------------------------------------------------------------------------
// Wire -> normalized (requests, used by the server)
// ---------------------------------------------------------------------------

function partFromWire(part: OpenAIContentPart): ContentPart {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image_url": {
      const out: ContentPart = { type: "image", url: part.image_url.url };
      if (part.image_url.detail) out.detail = part.image_url.detail;
      return out;
    }
    case "input_audio":
      return { type: "audio", data: part.input_audio.data, format: part.input_audio.format };
  }
}

export function messageFromWire(message: OpenAIMessage): ChatMessage {
  const role = message.role === "developer" ? "system" : message.role;
  const content =
    message.content === undefined || message.content === null
      ? null
      : typeof message.content === "string"
        ? message.content
        : message.content.map(partFromWire);
  const out: ChatMessage = { role, content };
  if (message.name) out.name = message.name;
  if (message.tool_calls?.length) {
    out.toolCalls = message.tool_calls.map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: tc.function.arguments,
    }));
  }
  if (message.tool_call_id) out.toolCallId = message.tool_call_id;
  if (message.reasoning_content) out.reasoning = message.reasoning_content;
  return out;
}

// ---------------------------------------------------------------------------
// Stream parsing (wire chunks -> normalized chunks)
// ---------------------------------------------------------------------------

export function finishReasonFromWire(reason: string | null | undefined): FinishReason | undefined {
  switch (reason) {
    case null:
    case undefined:
    case "":
      return undefined;
    case "stop":
    case "end_turn":
      return "stop";
    case "length":
    case "max_tokens":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return "stop";
  }
}

export function usageFromWire(usage: OpenAIUsage): NormalizedChunk {
  const out: NormalizedChunk = {
    type: "usage",
    usage: { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 },
  };
  const cached = usage.prompt_tokens_details?.cached_tokens;
  if (cached !== undefined) out.usage.cachedInputTokens = cached;
  return out;
}

/**
 * Turns OpenAI stream chunks into normalized chunks. Keeps the finish reason until the stream
 * ends, because the usage chunk arrives after it; call `finish()` once the stream is over.
 */
export class OpenAIStreamParser {
  private finishReason: FinishReason | undefined;

  push(chunk: OpenAIStreamChunk): NormalizedChunk[] {
    const out: NormalizedChunk[] = [];
    const choice = chunk.choices?.[0];
    const delta = choice?.delta;
    if (delta) {
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) out.push({ type: "reasoning", text: reasoning });
      if (delta.content) out.push({ type: "text", text: delta.content });
      for (const [i, tc] of (delta.tool_calls ?? []).entries()) {
        const piece: NormalizedChunk = {
          type: "tool_call",
          index: tc.index ?? i,
          argumentsDelta: tc.function?.arguments ?? "",
        };
        if (tc.id) piece.id = tc.id;
        if (tc.function?.name) piece.name = tc.function.name;
        out.push(piece);
      }
    }
    const finish = finishReasonFromWire(choice?.finish_reason);
    if (finish) this.finishReason = finish;
    if (chunk.usage) out.push(usageFromWire(chunk.usage));
    return out;
  }

  get finished(): boolean {
    return this.finishReason !== undefined;
  }

  /** The final `done` chunk, or undefined when the provider never sent a finish reason. */
  finish(): NormalizedChunk | undefined {
    return this.finishReason ? { type: "done", finishReason: this.finishReason } : undefined;
  }
}

/** Collects streamed tool call pieces into whole tool calls (used for non-streaming responses). */
export class ToolCallAccumulator {
  private readonly calls = new Map<number, ToolCall>();

  push(chunk: Extract<NormalizedChunk, { type: "tool_call" }>): void {
    const current = this.calls.get(chunk.index) ?? { id: "", name: "", arguments: "" };
    if (chunk.id) current.id = chunk.id;
    if (chunk.name) current.name = chunk.name;
    current.arguments += chunk.argumentsDelta;
    this.calls.set(chunk.index, current);
  }

  list(): ToolCall[] {
    return [...this.calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
  }
}

// ---------------------------------------------------------------------------
// Rate-limit headers
// ---------------------------------------------------------------------------

function num(headers: Headers, name: string): number | undefined {
  const v = headers.get(name);
  if (v === null || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Reads `x-ratelimit-*` headers (OpenAI, Groq and most compatible providers).
 * https://platform.openai.com/docs/guides/rate-limits#rate-limits-in-headers
 */
export function readOpenAIRateLimitHeaders(
  headers: Headers,
  now: number = Date.now(),
): QuotaSnapshot | undefined {
  const snap: QuotaSnapshot = {};
  const requestsLimit = num(headers, "x-ratelimit-limit-requests");
  const requestsRemaining = num(headers, "x-ratelimit-remaining-requests");
  const tokensLimit = num(headers, "x-ratelimit-limit-tokens");
  const tokensRemaining = num(headers, "x-ratelimit-remaining-tokens");
  if (requestsLimit !== undefined) snap.requestsLimit = requestsLimit;
  if (requestsRemaining !== undefined) snap.requestsRemaining = requestsRemaining;
  if (tokensLimit !== undefined) snap.tokensLimit = tokensLimit;
  if (tokensRemaining !== undefined) snap.tokensRemaining = tokensRemaining;
  const requestsResetMs = parseDuration(headers.get("x-ratelimit-reset-requests"));
  const tokensResetMs = parseDuration(headers.get("x-ratelimit-reset-tokens"));
  const resetAt = quotaResetAt({
    requestsRemaining,
    tokensRemaining,
    requestsResetAt: requestsResetMs === undefined ? undefined : now + requestsResetMs,
    tokensResetAt: tokensResetMs === undefined ? undefined : now + tokensResetMs,
  });
  if (resetAt !== undefined) snap.resetAt = resetAt;
  return Object.keys(snap).length > 0 ? snap : undefined;
}
