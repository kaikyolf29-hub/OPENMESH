/**
 * Translation between the OpenAI HTTP API that clients speak and the router's normalized format.
 */
import { z } from "zod";
import type { FinishReason, NormalizedChunk, TokenUsage, ToolCall } from "../contracts/index.js";
import { messageFromWire, type OpenAIMessage } from "../providers/shared/openai-wire.js";
import type { RouteRequest } from "../router/index.js";

const contentPart = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("image_url"),
    image_url: z.object({ url: z.string(), detail: z.enum(["low", "high", "auto"]).optional() }),
  }),
  z.object({
    type: z.literal("input_audio"),
    input_audio: z.object({ data: z.string(), format: z.enum(["wav", "mp3"]) }),
  }),
  z.object({ type: z.literal("input_video"), input_video: z.object({ data: z.string() }) }),
  // https://developers.openai.com/api/docs/guides/file-inputs
  z.object({
    type: z.literal("file"),
    file: z.object({
      file_data: z.string().optional(),
      file_id: z.string().optional(),
      filename: z.string().optional(),
    }),
  }),
]);

const message = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: z.union([z.string(), z.array(contentPart), z.null()]).optional(),
  name: z.string().optional(),
  tool_calls: z
    .array(
      z.object({
        id: z.string(),
        type: z.literal("function").optional(),
        function: z.object({ name: z.string(), arguments: z.string() }),
      }),
    )
    .optional(),
  tool_call_id: z.string().optional(),
  reasoning_content: z.string().optional(),
});

/** Fields of the OpenAI body that are forwarded untouched to providers that understand them. */
const PASS_THROUGH = [
  "seed",
  "presence_penalty",
  "frequency_penalty",
  "logprobs",
  "top_logprobs",
  "parallel_tool_calls",
  "user",
] as const;

/**
 * Extra settings of the local engine. Cloud providers answer 400 to fields they do not know, so
 * these only go to a model of this computer.
 * https://github.com/ggml-org/llama.cpp/blob/b13435/tools/server/README.md
 */
const LOCAL_PASS_THROUGH = [
  "chat_template_kwargs",
  "dry_allowed_length",
  "dry_base",
  "dry_multiplier",
  "dry_penalty_last_n",
  "logit_bias",
  "min_p",
  "repeat_last_n",
  "repeat_penalty",
  "top_k",
  "typical_p",
  "xtc_probability",
  "xtc_threshold",
] as const;

export const chatCompletionBodySchema = z
  .object({
    model: z.string().min(1),
    messages: z.array(message).min(1),
    stream: z.boolean().optional(),
    stream_options: z.object({ include_usage: z.boolean().optional() }).nullish(),
    tools: z
      .array(
        z.object({
          type: z.literal("function"),
          function: z.object({
            name: z.string().min(1),
            description: z.string().optional(),
            parameters: z.record(z.string(), z.unknown()).optional(),
            strict: z.boolean().nullish(),
          }),
        }),
      )
      .optional(),
    tool_choice: z
      .union([
        z.enum(["auto", "none", "required"]),
        z.object({ type: z.literal("function"), function: z.object({ name: z.string() }) }),
      ])
      .optional(),
    max_tokens: z.number().int().positive().nullish(),
    max_completion_tokens: z.number().int().positive().nullish(),
    temperature: z.number().nullish(),
    top_p: z.number().nullish(),
    stop: z.union([z.string(), z.array(z.string())]).nullish(),
    response_format: z
      .union([
        z.object({ type: z.literal("text") }),
        z.object({ type: z.literal("json_object") }),
        z.object({
          type: z.literal("json_schema"),
          json_schema: z
            .object({
              name: z.string().optional(),
              description: z.string().optional(),
              schema: z.unknown().optional(),
              strict: z.boolean().nullish(),
            })
            .loose(),
        }),
      ])
      .optional(),
    reasoning_effort: z.string().nullish(),
  })
  .loose();

export type ChatCompletionBody = z.output<typeof chatCompletionBodySchema>;

/** Converts a validated OpenAI body to the router's request (model is chosen by the router). */
export function toRouteRequest(body: ChatCompletionBody, localModel = false): RouteRequest {
  const req: RouteRequest = { messages: body.messages.map((m) => messageFromWire(m as OpenAIMessage)) };
  if (body.tools?.length) {
    req.tools = body.tools.map((t) => {
      const def: NonNullable<RouteRequest["tools"]>[number] = {
        name: t.function.name,
        parameters: t.function.parameters ?? { type: "object", properties: {} },
      };
      if (t.function.description) def.description = t.function.description;
      if (typeof t.function.strict === "boolean") def.strict = t.function.strict;
      return def;
    });
  }
  if (body.tool_choice !== undefined) {
    req.toolChoice =
      typeof body.tool_choice === "string" ? body.tool_choice : { name: body.tool_choice.function.name };
  }
  if (["none", "off", "instant"].includes(body.reasoning_effort ?? "")) req.reasoning = false;
  if (body.reasoning_effort === "on") req.reasoning = true;
  const maxTokens = body.max_completion_tokens ?? body.max_tokens;
  if (maxTokens !== undefined && maxTokens !== null) req.maxTokens = maxTokens;
  if (body.temperature !== undefined && body.temperature !== null) req.temperature = body.temperature;
  if (body.top_p !== undefined && body.top_p !== null) req.topP = body.top_p;
  if (body.stop) req.stop = typeof body.stop === "string" ? [body.stop] : body.stop;
  const format = body.response_format;
  if (format?.type === "json_schema") {
    const spec = format.json_schema;
    const out: NonNullable<RouteRequest["responseFormat"]> = { type: "json_schema", schema: spec.schema };
    if (spec.name) out.name = spec.name;
    if (spec.description) out.description = spec.description;
    if (typeof spec.strict === "boolean") out.strict = spec.strict;
    req.responseFormat = out;
  } else if (format) {
    req.responseFormat = format;
  }
  const extra: Record<string, unknown> = {};
  for (const key of localModel ? [...PASS_THROUGH, ...LOCAL_PASS_THROUGH] : PASS_THROUGH) {
    if (body[key] !== undefined) extra[key] = body[key];
  }
  if (Object.keys(extra).length > 0) req.extra = extra;
  return req;
}

export function usageToWire(usage: TokenUsage): Record<string, unknown> {
  const out: Record<string, unknown> = {
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.inputTokens + usage.outputTokens,
  };
  if (usage.cachedInputTokens !== undefined)
    out.prompt_tokens_details = { cached_tokens: usage.cachedInputTokens };
  return out;
}

export interface ChunkContext {
  id: string;
  created: number;
  /** Always the virtual model id the client asked for. */
  model: string;
}

/** One `chat.completion.chunk` object. */
export function wireChunk(
  ctx: ChunkContext,
  delta: Record<string, unknown>,
  finishReason: FinishReason | null = null,
): Record<string, unknown> {
  return {
    id: ctx.id,
    object: "chat.completion.chunk",
    created: ctx.created,
    model: ctx.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason === "cancelled" ? "stop" : finishReason,
        logprobs: null,
      },
    ],
  };
}

/** Converts one normalized chunk into the streaming delta clients expect (undefined = nothing to send). */
export function deltaFor(chunk: NormalizedChunk): Record<string, unknown> | undefined {
  switch (chunk.type) {
    case "text":
      return { content: chunk.text };
    case "reasoning":
      return { reasoning_content: chunk.text };
    case "tool_call": {
      const call: Record<string, unknown> = {
        index: chunk.index,
        function: { arguments: chunk.argumentsDelta },
      };
      if (chunk.id) call.id = chunk.id;
      if (chunk.id) call.type = "function";
      if (chunk.name) (call.function as Record<string, unknown>).name = chunk.name;
      return { tool_calls: [call] };
    }
    default:
      return undefined;
  }
}

/** The non-streaming `chat.completion` object. */
export function wireCompletion(
  ctx: ChunkContext,
  result: {
    text: string;
    reasoning: string;
    toolCalls: ToolCall[];
    finishReason: FinishReason;
    usage?: TokenUsage;
  },
): Record<string, unknown> {
  const msg: Record<string, unknown> = {
    role: "assistant",
    content: result.text === "" && result.toolCalls.length ? null : result.text,
  };
  if (result.reasoning) msg.reasoning_content = result.reasoning;
  if (result.toolCalls.length) {
    msg.tool_calls = result.toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.arguments },
    }));
  }
  const out: Record<string, unknown> = {
    id: ctx.id,
    object: "chat.completion",
    created: ctx.created,
    model: ctx.model,
    choices: [
      {
        index: 0,
        message: msg,
        finish_reason: result.finishReason === "cancelled" ? "stop" : result.finishReason,
        logprobs: null,
      },
    ],
  };
  if (result.usage) out.usage = usageToWire(result.usage);
  return out;
}
