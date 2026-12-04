import type {
  ChatMessage,
  ContentPart,
  FinishReason,
  NormalizedChatRequest,
  NormalizedChunk,
} from "../../contracts/index.js";

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

export function tokenCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
}

function encodePart(part: ContentPart) {
  switch (part.type) {
    case "image":
      return { type: "image_url", image_url: { url: part.url, detail: part.detail } };
    case "audio":
      return { type: "input_audio", input_audio: { data: part.data, format: part.format } };
    case "text":
      return part;
  }
}

function encodeMessage(message: ChatMessage) {
  return {
    role: message.role,
    content: Array.isArray(message.content) ? message.content.map(encodePart) : message.content,
    name: message.name,
    tool_call_id: message.toolCallId,
    tool_calls: message.toolCalls?.map(({ id, name, arguments: args }) => ({
      id,
      type: "function",
      function: { name, arguments: args },
    })),
  };
}

export function encodeChat(req: NormalizedChatRequest): Record<string, unknown> {
  const responseFormat = req.responseFormat;
  return {
    ...req.extra,
    model: req.model,
    messages: req.messages.map(encodeMessage),
    stream: true,
    ...(req.maxTokens !== undefined && { max_tokens: req.maxTokens }),
    ...(req.temperature !== undefined && { temperature: req.temperature }),
    ...(req.topP !== undefined && { top_p: req.topP }),
    ...(req.stop !== undefined && { stop: req.stop }),
    ...(req.tools !== undefined && {
      tools: req.tools.map((tool) => ({ type: "function", function: tool })),
    }),
    ...(req.toolChoice !== undefined && {
      tool_choice:
        typeof req.toolChoice === "object" ? { type: "function", function: req.toolChoice } : req.toolChoice,
    }),
    ...(responseFormat !== undefined && {
      response_format:
        responseFormat.type === "json_schema"
          ? { type: "json_schema", json_schema: { name: "response", schema: responseFormat.schema } }
          : responseFormat,
    }),
  };
}

function finishReason(value: unknown): FinishReason | undefined {
  switch (value) {
    case "stop":
    case "length":
    case "tool_calls":
    case "content_filter":
    case "cancelled":
      return value;
    case "function_call":
      return "tool_calls";
    default:
      return undefined;
  }
}

export function decodeChat(value: unknown): { chunks: NormalizedChunk[]; finish?: FinishReason } {
  const payload = asRecord(value);
  const firstChoice = Array.isArray(payload?.choices) ? asRecord(payload.choices[0]) : undefined;
  const message = asRecord(firstChoice?.delta) ?? asRecord(firstChoice?.message);
  const chunks: NormalizedChunk[] = [];
  const reasoning = message?.reasoning_content ?? message?.reasoning;
  if (typeof reasoning === "string" && reasoning) chunks.push({ type: "reasoning", text: reasoning });
  if (typeof message?.content === "string" && message.content) {
    chunks.push({ type: "text", text: message.content });
  }
  if (Array.isArray(message?.tool_calls)) {
    for (const [index, entry] of message.tool_calls.entries()) {
      const call = asRecord(entry);
      const fn = asRecord(call?.function);
      if (!call || !fn) continue;
      chunks.push({
        type: "tool_call",
        index: tokenCount(call.index) ?? index,
        ...(typeof call.id === "string" && { id: call.id }),
        ...(typeof fn.name === "string" && { name: fn.name }),
        argumentsDelta: typeof fn.arguments === "string" ? fn.arguments : "",
      });
    }
  }
  const usage = asRecord(payload?.usage) ?? asRecord(asRecord(payload?.x_groq)?.usage);
  const inputTokens = tokenCount(usage?.prompt_tokens);
  const outputTokens = tokenCount(usage?.completion_tokens);
  if (inputTokens !== undefined && outputTokens !== undefined) {
    const cached = tokenCount(asRecord(usage?.prompt_tokens_details)?.cached_tokens);
    chunks.push({
      type: "usage",
      usage: { inputTokens, outputTokens, ...(cached !== undefined && { cachedInputTokens: cached }) },
    });
  }
  const finish = finishReason(firstChoice?.finish_reason);
  return { chunks, ...(finish !== undefined && { finish }) };
}

export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  // TextDecoderStream preserves multibyte characters across reads.
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let data: string[] = [];
  function* consume(flush: boolean) {
    for (;;) {
      const end = pending.search(/[\r\n]/);
      if (end === -1 || (!flush && pending[end] === "\r" && end === pending.length - 1)) return;
      const line = pending.slice(0, end);
      const newlineSize = pending.startsWith("\r\n", end) ? 2 : 1;
      pending = pending.slice(end + newlineSize);
      if (line === "" && data.length > 0) {
        yield data.join("\n");
        data = [];
      } else if (line === "data" || line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  }
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      pending += next.value;
      yield* consume(false);
    }
    yield* consume(true);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
