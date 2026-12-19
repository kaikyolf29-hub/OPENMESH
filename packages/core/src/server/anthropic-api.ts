/**
 * Translation between the Anthropic Messages API that clients such as Claude Code and the Anthropic
 * SDK speak and the router's normalized format.
 * Messages API: https://platform.claude.com/docs/en/api/messages
 * Gateway rules followed here: https://code.claude.com/docs/en/llm-gateway-protocol
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  ChatMessage,
  ContentPart,
  Effort,
  FinishReason,
  NormalizedChunk,
  TokenUsage,
  ToolDefinition,
} from "../contracts/index.js";
import { omittedContentNote } from "../providers/shared/content.js";
import type { RouteRequest } from "../router/index.js";

const cacheControl = z.unknown().optional();

const textBlock = z
  .object({ type: z.literal("text"), text: z.string(), cache_control: cacheControl })
  .loose();

const imageBlock = z
  .object({
    type: z.literal("image"),
    source: z.union([
      z.object({ type: z.literal("base64"), media_type: z.string(), data: z.string() }).loose(),
      z.object({ type: z.literal("url"), url: z.string() }).loose(),
    ]),
    cache_control: cacheControl,
  })
  .loose();

const documentBlock = z
  .object({
    type: z.literal("document"),
    source: z.object({ type: z.string() }).loose(),
    cache_control: cacheControl,
  })
  .loose();

const toolUseBlock = z
  .object({
    type: z.literal("tool_use"),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
    cache_control: cacheControl,
  })
  .loose();

const toolResultBlock = z
  .object({
    type: z.literal("tool_result"),
    tool_use_id: z.string(),
    content: z.union([z.string(), z.array(z.union([textBlock, imageBlock, documentBlock]))]).optional(),
    is_error: z.boolean().optional(),
    cache_control: cacheControl,
  })
  .loose();

/** Thinking blocks the client sends back. Signatures belong to the provider that made them, so they are dropped. */
const thinkingBlock = z.object({ type: z.enum(["thinking", "redacted_thinking"]) }).loose();

/** Block types with their own schema above: a malformed one must fail validation, not fall through. */
const KNOWN_BLOCK_TYPES: readonly string[] = [
  "text",
  "image",
  "document",
  "tool_use",
  "tool_result",
  "thinking",
  "redacted_thinking",
];

/** Any block type this server does not know yet: it becomes a note for the model. */
const unknownBlock = z
  .object({ type: z.string().refine((type) => !KNOWN_BLOCK_TYPES.includes(type)) })
  .loose();

const block = z.union([
  textBlock,
  imageBlock,
  documentBlock,
  toolUseBlock,
  toolResultBlock,
  thinkingBlock,
  unknownBlock,
]);

const message = z.object({
  // Claude Code sends mid-conversation `system` entries to newer and unrecognized models.
  role: z.enum(["user", "assistant", "system"]),
  content: z.union([z.string(), z.array(block)]),
});

const tool = z
  .object({
    name: z.string().min(1),
    description: z.string().optional(),
    // Server tools (web search, code execution...) have a `type` and no `input_schema`.
    input_schema: z.record(z.string(), z.unknown()).optional(),
    type: z.string().optional(),
    strict: z.boolean().optional(),
  })
  .loose();

export const messagesBodySchema = z
  .object({
    model: z.string().min(1),
    max_tokens: z.number().int().positive().optional(),
    messages: z.array(message).min(1),
    system: z.union([z.string(), z.array(textBlock)]).optional(),
    stream: z.boolean().optional(),
    stop_sequences: z.array(z.string()).optional(),
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    tools: z.array(tool).optional(),
    tool_choice: z
      .object({ type: z.enum(["auto", "any", "tool", "none"]), name: z.string().optional() })
      .loose()
      .optional(),
    thinking: z.object({ type: z.string() }).loose().optional(),
    output_config: z
      .object({
        effort: z.string().optional(),
        format: z.object({ type: z.string(), schema: z.unknown().optional() }).loose().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

export type MessagesBody = z.output<typeof messagesBodySchema>;

/** `count_tokens` takes the same fields minus generation settings. */
export const countTokensBodySchema = messagesBodySchema.partial({ max_tokens: true });

type Block = z.output<typeof block>;

function hasCache(blocks: readonly { cache_control?: unknown }[]): boolean {
  return blocks.some((b) => b.cache_control !== undefined && b.cache_control !== null);
}

function imagePart(b: z.output<typeof imageBlock>): ContentPart {
  const url =
    b.source.type === "base64" ? `data:${b.source.media_type};base64,${b.source.data}` : b.source.url;
  return { type: "image", url };
}

/**
 * Base64 documents (PDFs...) travel as document parts, which each adapter sends the way its provider
 * reads them; plain-text sources become text. URL and Files API sources point to storage other
 * providers cannot reach, so they become a note for the model.
 */
function documentPart(b: z.output<typeof documentBlock>): ContentPart {
  const source = b.source as { type: string; data?: unknown; media_type?: unknown };
  if (source.type === "text" && typeof source.data === "string") return { type: "text", text: source.data };
  if (source.type === "base64" && typeof source.data === "string" && typeof source.media_type === "string") {
    const part: ContentPart = { type: "document", mediaType: source.media_type, data: source.data };
    const title = (b as { title?: unknown }).title;
    if (typeof title === "string" && title !== "") part.name = title;
    return part;
  }
  const media = typeof source.media_type === "string" ? source.media_type : source.type;
  return { type: "text", text: omittedContentNote(`document ${media}`) };
}

function partsOf(blocks: readonly Block[]): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const b of blocks) {
    if (b.type === "text") parts.push({ type: "text", text: (b as { text: string }).text });
    else if (b.type === "image") parts.push(imagePart(b as z.output<typeof imageBlock>));
    else if (b.type === "document") parts.push(documentPart(b as z.output<typeof documentBlock>));
    else parts.push({ type: "text", text: omittedContentNote(b.type) });
  }
  return parts;
}

/** Collapses text-only parts to a string, which every provider accepts. */
function simplify(parts: ContentPart[]): string | ContentPart[] {
  return parts.every((p) => p.type === "text")
    ? parts.map((p) => (p as { text: string }).text).join("")
    : parts;
}

function toolResultContent(b: z.output<typeof toolResultBlock>): string | ContentPart[] {
  const content =
    b.content === undefined ? "" : typeof b.content === "string" ? b.content : simplify(partsOf(b.content));
  if (!b.is_error) return content;
  // The normalized format has no error flag: say it in the text so every provider sees it.
  return typeof content === "string" ? `[error] ${content}` : [{ type: "text", text: "[error]" }, ...content];
}

function userMessages(content: string | Block[]): ChatMessage[] {
  if (typeof content === "string") return [{ role: "user", content }];
  const out: ChatMessage[] = [];
  let pending: Block[] = [];
  const flush = (): void => {
    if (pending.length === 0) return;
    const msg: ChatMessage = { role: "user", content: simplify(partsOf(pending)) };
    if (hasCache(pending as { cache_control?: unknown }[])) msg.cacheHint = true;
    out.push(msg);
    pending = [];
  };
  for (const b of content) {
    if (b.type === "tool_result") {
      flush();
      const result = b as z.output<typeof toolResultBlock>;
      const msg: ChatMessage = {
        role: "tool",
        toolCallId: result.tool_use_id,
        content: toolResultContent(result),
      };
      if (hasCache([result])) msg.cacheHint = true;
      out.push(msg);
    } else if (b.type === "thinking" || b.type === "redacted_thinking") {
      // Not meaningful on user turns.
    } else {
      pending.push(b);
    }
  }
  flush();
  return out;
}

function assistantMessage(content: string | Block[]): ChatMessage {
  if (typeof content === "string") return { role: "assistant", content };
  let text = "";
  const toolCalls: NonNullable<ChatMessage["toolCalls"]> = [];
  for (const b of content) {
    if (b.type === "text") text += (b as { text: string }).text;
    else if (b.type === "tool_use") {
      const use = b as z.output<typeof toolUseBlock>;
      toolCalls.push({ id: use.id, name: use.name, arguments: JSON.stringify(use.input) });
    }
    // Everything else is dropped: thinking (its signature only works with the provider that made
    // it) and server-side tool blocks (web search...), whose outcome is already in the text.
  }
  const msg: ChatMessage = { role: "assistant", content: text === "" && toolCalls.length ? null : text };
  if (toolCalls.length) msg.toolCalls = toolCalls;
  if (hasCache(content as { cache_control?: unknown }[])) msg.cacheHint = true;
  return msg;
}

function systemMessages(system: MessagesBody["system"]): ChatMessage[] {
  if (system === undefined) return [];
  if (typeof system === "string") return system ? [{ role: "system", content: system }] : [];
  // Each block stays its own message so order and cache hints survive (Claude Code puts an
  // attribution block first).
  return system.map((b) => {
    const msg: ChatMessage = { role: "system", content: b.text };
    if (hasCache([b])) msg.cacheHint = true;
    return msg;
  });
}

/**
 * Converts a validated Messages body to the router's request (model is chosen by the router).
 * `effort` is the resolved effort: a request for thinking is honored except at `instant`, where
 * OpenMesh picks fast models without it.
 */
export function toRouteRequestFromMessages(body: MessagesBody, effort?: Effort): RouteRequest {
  const messages: ChatMessage[] = [...systemMessages(body.system)];
  for (const m of body.messages) {
    if (m.role === "user") messages.push(...userMessages(m.content as string | Block[]));
    else if (m.role === "assistant") messages.push(assistantMessage(m.content as string | Block[]));
    else {
      const text = typeof m.content === "string" ? m.content : simplify(partsOf(m.content as Block[]));
      messages.push({ role: "system", content: text });
    }
  }
  const req: RouteRequest = { messages };
  const tools: ToolDefinition[] = [];
  for (const t of body.tools ?? []) {
    // Server tools run inside Anthropic's API and cannot be routed to other providers.
    if (!t.input_schema) continue;
    const def: ToolDefinition = { name: t.name, parameters: t.input_schema };
    if (t.description) def.description = t.description;
    if (t.strict !== undefined) def.strict = t.strict;
    tools.push(def);
  }
  if (tools.length) req.tools = tools;
  if (body.tool_choice && tools.length) {
    const choice = body.tool_choice;
    req.toolChoice =
      choice.type === "auto"
        ? "auto"
        : choice.type === "any"
          ? "required"
          : choice.type === "none"
            ? "none"
            : { name: choice.name ?? "" };
  }
  if (body.max_tokens !== undefined) req.maxTokens = body.max_tokens;
  if (body.temperature !== undefined) req.temperature = body.temperature;
  if (body.top_p !== undefined) req.topP = body.top_p;
  if (body.stop_sequences?.length) req.stop = body.stop_sequences;
  const thinking = body.thinking?.type;
  if (thinking === "disabled") req.reasoning = false;
  else if ((thinking === "enabled" || thinking === "adaptive") && effort !== "instant") req.reasoning = true;
  const format = body.output_config?.format;
  if (format?.type === "json_schema") req.responseFormat = { type: "json_schema", schema: format.schema };
  return req;
}

/**
 * Effort hint carried by a Messages body: `output_config.effort` (low/medium/high/max) or, when
 * thinking is turned off, `none` (which resolves to instant).
 */
export function effortHintFromMessages(body: MessagesBody): string | undefined {
  if (body.output_config?.effort) return body.output_config.effort;
  if (body.thinking?.type === "disabled") return "none";
  return undefined;
}

/** Rough token estimate for `count_tokens` (about 4 characters per token, images as a flat cost). */
export function estimateInputTokens(body: Pick<MessagesBody, "messages" | "system" | "tools">): number {
  const IMAGE_TOKENS = 1600;
  let chars = 0;
  let images = 0;
  const visit = (value: unknown): void => {
    if (typeof value === "string") chars += value.length;
    else if (Array.isArray(value)) for (const v of value) visit(v);
    else if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      if (obj.type === "image") {
        images += 1;
        return;
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === "cache_control") continue;
        visit(v);
      }
    }
  };
  visit(body.system);
  visit(body.messages);
  visit(body.tools);
  return Math.ceil(chars / 4) + images * IMAGE_TOKENS;
}

// ---------------------------------------------------------------------------
// Normalized -> Messages API (responses)
// ---------------------------------------------------------------------------

export type StopReason = "end_turn" | "max_tokens" | "tool_use" | "refusal";

export function stopReasonFor(reason: FinishReason): StopReason {
  switch (reason) {
    case "length":
      return "max_tokens";
    case "tool_calls":
      return "tool_use";
    case "content_filter":
      return "refusal";
    default:
      return "end_turn";
  }
}

export function usageToMessages(usage: TokenUsage | undefined): Record<string, number> {
  // Normalized input counts include cache reads; Anthropic reports them apart from input_tokens.
  const cached = usage?.cachedInputTokens;
  const out: Record<string, number> = {
    input_tokens: Math.max(0, (usage?.inputTokens ?? 0) - (cached ?? 0)),
    output_tokens: usage?.outputTokens ?? 0,
  };
  if (cached !== undefined) out.cache_read_input_tokens = cached;
  return out;
}

export type ContentBlockOut =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "tool_use"; id: string; name: string; input: unknown };

export interface MessagesSseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseInput(json: string): unknown {
  if (json.trim() === "") return {};
  try {
    return JSON.parse(json);
  } catch {
    // Malformed arguments from the model: hand them over as-is rather than losing them.
    return { _raw: json };
  }
}

/** A tool call of the current tool phase that is not streamed live yet. */
interface PendingTool {
  id: string | undefined;
  name: string;
  json: string;
}

/**
 * Turns normalized chunks into Messages API content blocks. It emits the streaming events
 * (`content_block_start` / `_delta` / `_stop`) and also keeps the finished blocks for the
 * non-streaming response.
 *
 * Messages API blocks never interleave, but providers may interleave the fragments of parallel
 * tool calls (indices 0, 1, 0, 1...). So one tool call streams live at a time; fragments of the
 * others are accumulated per index and each is sent whole when the tool phase ends (the next
 * text or thinking chunk, or `close()`). A call opens only once its name is known.
 */
export class MessagesBlockBuilder {
  readonly blocks: ContentBlockOut[] = [];
  finishReason: FinishReason = "stop";
  usage: TokenUsage | undefined;
  private open: { kind: "text" | "thinking" } | { kind: "tool"; toolIndex: number; json: string } | undefined;
  private readonly pending = new Map<number, PendingTool>();

  /** Events to stream for one chunk (usage and done only update state). */
  push(chunk: NormalizedChunk): MessagesSseEvent[] {
    const events: MessagesSseEvent[] = [];
    switch (chunk.type) {
      case "text":
        if (chunk.text === "") break;
        if (this.open?.kind !== "text") {
          this.endBlocks(events);
          this.start(events, { type: "text", text: "" });
        }
        (this.blocks.at(-1) as { text: string }).text += chunk.text;
        events.push(this.delta({ type: "text_delta", text: chunk.text }));
        break;
      case "reasoning":
        if (chunk.text === "") break;
        if (this.open?.kind !== "thinking") {
          this.endBlocks(events);
          this.start(events, { type: "thinking", thinking: "", signature: "" });
        }
        (this.blocks.at(-1) as { thinking: string }).thinking += chunk.text;
        events.push(this.delta({ type: "thinking_delta", thinking: chunk.text }));
        break;
      case "tool_call":
        this.pushTool(events, chunk);
        break;
      case "usage":
        this.usage = chunk.usage;
        break;
      case "done":
        this.finishReason = chunk.finishReason;
        break;
    }
    return events;
  }

  /** Closes the open block and sends any tool call still waiting. */
  close(): MessagesSseEvent[] {
    const events: MessagesSseEvent[] = [];
    this.endBlocks(events);
    return events;
  }

  private pushTool(events: MessagesSseEvent[], chunk: Extract<NormalizedChunk, { type: "tool_call" }>): void {
    const open = this.open;
    if (open?.kind === "tool" && open.toolIndex === chunk.index) {
      if (chunk.argumentsDelta) {
        open.json += chunk.argumentsDelta;
        events.push(this.delta({ type: "input_json_delta", partial_json: chunk.argumentsDelta }));
      }
      return;
    }
    // A tool call ends a text or thinking block.
    if (open && open.kind !== "tool") this.closeOpen(events);
    let tool = this.pending.get(chunk.index);
    if (!tool) {
      tool = { id: undefined, name: "", json: "" };
      this.pending.set(chunk.index, tool);
    }
    if (chunk.id && !tool.id) tool.id = chunk.id;
    if (chunk.name && !tool.name) tool.name = chunk.name;
    tool.json += chunk.argumentsDelta;
    // Go live when nothing else is open; otherwise wait for the end of the tool phase.
    if (this.open === undefined && tool.name) {
      this.pending.delete(chunk.index);
      this.startTool(events, tool, chunk.index);
    }
  }

  private startTool(events: MessagesSseEvent[], tool: PendingTool, toolIndex: number): void {
    const id = tool.id ?? `toolu_${randomUUID().replace(/-/g, "")}`;
    this.start(events, { type: "tool_use", id, name: tool.name, input: {} }, toolIndex);
    (this.open as { json: string }).json = tool.json;
    if (tool.json) events.push(this.delta({ type: "input_json_delta", partial_json: tool.json }));
  }

  /** Closes the open block, then sends the tool calls that waited, each as one whole block. */
  private endBlocks(events: MessagesSseEvent[]): void {
    this.closeOpen(events);
    for (const [toolIndex, tool] of this.pending) {
      this.startTool(events, tool, toolIndex);
      this.closeOpen(events);
    }
    this.pending.clear();
  }

  private get index(): number {
    return this.blocks.length - 1;
  }

  private delta(delta: Record<string, unknown>): MessagesSseEvent {
    return { event: "content_block_delta", data: { type: "content_block_delta", index: this.index, delta } };
  }

  /** Opens a block. The caller has closed the previous one. */
  private start(events: MessagesSseEvent[], content: ContentBlockOut, toolIndex?: number): void {
    this.blocks.push(content);
    this.open =
      content.type === "tool_use"
        ? { kind: "tool", toolIndex: toolIndex ?? 0, json: "" }
        : { kind: content.type === "text" ? "text" : "thinking" };
    events.push({
      event: "content_block_start",
      data: { type: "content_block_start", index: this.index, content_block: { ...content } },
    });
  }

  private closeOpen(events: MessagesSseEvent[]): void {
    if (!this.open) return;
    if (this.open.kind === "tool")
      (this.blocks.at(-1) as { input: unknown }).input = parseInput(this.open.json);
    events.push({ event: "content_block_stop", data: { type: "content_block_stop", index: this.index } });
    this.open = undefined;
  }
}

export function messageId(requestId: string): string {
  return `msg_${requestId.replace(/-/g, "")}`;
}

/** The `message` object without content, as sent in `message_start`. */
export function messageShell(id: string, model: string): Record<string, unknown> {
  return {
    id,
    type: "message",
    role: "assistant",
    model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: usageToMessages(undefined),
  };
}

/** The full non-streaming response. */
export function messagesResponse(
  id: string,
  model: string,
  builder: MessagesBlockBuilder,
  usage: TokenUsage | undefined,
): Record<string, unknown> {
  builder.close();
  return {
    ...messageShell(id, model),
    content: builder.blocks,
    stop_reason: stopReasonFor(builder.finishReason),
    usage: usageToMessages(usage ?? builder.usage),
  };
}

export type MessagesErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "billing_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "api_error"
  | "overloaded_error";

/** Anthropic-shaped error body: https://platform.claude.com/docs/en/api/errors */
export function messagesErrorBody(type: MessagesErrorType, message: string): Record<string, unknown> {
  return { type: "error", error: { type, message } };
}
