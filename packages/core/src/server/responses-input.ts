/** Stateless Responses API input used by Codex and the OpenAI SDK.
 * https://developers.openai.com/api/reference/resources/responses/methods/create
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ChatMessage, ContentPart, ToolDefinition } from "../contracts/index.js";
import type { RouteRequest } from "../router/index.js";

const name = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const token = z.string().min(1);
const part = z.union([
  z.object({ type: z.enum(["input_text", "output_text"]), text: z.string() }),
  z.object({
    type: z.literal("input_image"),
    image_url: token,
    detail: z.enum(["low", "high", "auto"]).optional(),
  }),
]);
const content = z.union([z.string(), z.array(part)]);
const functionTool = z.object({
  type: z.literal("function"),
  name,
  description: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()).nullish(),
  strict: z.boolean().nullish(),
});
const fnChoice = z.object({ type: z.literal("function"), name, namespace: name.optional() });
const summary = z.object({ type: z.literal("summary_text"), text: z.string() });
const inputItem = z.union([
  z.object({
    type: z.literal("message").optional(),
    role: z.enum(["system", "developer", "user", "assistant"]),
    content,
  }),
  z.object({
    type: z.literal("function_call"),
    name,
    namespace: name.optional(),
    call_id: token,
    arguments: z.string(),
  }),
  z.object({ type: z.literal("function_call_output"), call_id: token, output: content }),
  z.object({ type: z.literal("reasoning"), summary: z.array(summary) }),
]);

export const responsesBody = z.object({
  model: token,
  input: z.union([token, z.array(inputItem).min(1)]),
  instructions: z.string().nullish(),
  stream: z.boolean().optional(),
  store: z.literal(false).nullish(),
  previous_response_id: z.null().optional(),
  conversation: z.null().optional(),
  background: z.literal(false).optional(),
  truncation: z.literal("disabled").nullish(),
  reasoning: z.object({ effort: z.string().nullish() }).nullish(),
  max_output_tokens: z.number().int().positive().nullish(),
  top_p: z.number().nullish(),
  temperature: z.number().nullish(),
  parallel_tool_calls: z.boolean().optional(),
  metadata: z.record(z.string(), z.string()).nullish(),
  tools: z
    .array(
      z.union([functionTool, z.object({ type: z.literal("namespace"), name, tools: z.array(functionTool) })]),
    )
    .nullish(),
  tool_choice: z.union([z.enum(["none", "auto", "required"]), fnChoice]).nullish(),
  text: z
    .object({
      format: z
        .union([
          z.object({ type: z.literal("text") }),
          z.object({ type: z.literal("json_object") }),
          z.object({
            type: z.literal("json_schema"),
            name,
            schema: z.record(z.string(), z.unknown()),
            strict: z.boolean().nullish(),
          }),
        ])
        .optional(),
    })
    .nullish(),
});

export type ResponsesBody = z.output<typeof responsesBody>;

// Names in a Responses namespace must be unique in Chat Completions' flat function list.
// Keep names readable to the model, including for calls replayed from a previous turn.
function flatName(fn: string, ns?: string): string {
  if (!ns) return fn;
  const digest = createHash("sha256")
    .update(JSON.stringify([ns, fn]))
    .digest("hex")
    .slice(0, 12);
  return `${fn.slice(0, 50)}__${digest}`;
}

function messageContent(value: z.output<typeof content>): string | ContentPart[] {
  if (typeof value === "string") return value;
  return value.map((p) =>
    p.type === "input_image"
      ? { type: "image", url: p.image_url, ...(p.detail ? { detail: p.detail } : {}) }
      : { type: "text", text: p.text },
  );
}

function toMessages(body: ResponsesBody): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (body.instructions) messages.push({ role: "system", content: body.instructions });
  if (typeof body.input === "string") return [...messages, { role: "user", content: body.input }];
  for (const item of body.input) {
    switch (item.type) {
      case "function_call": {
        const call = {
          id: item.call_id,
          name: flatName(item.name, item.namespace),
          arguments: item.arguments,
        };
        const last = messages.at(-1);
        if (last?.role === "assistant") {
          last.toolCalls ??= [];
          last.toolCalls.push(call);
        } else {
          messages.push({ role: "assistant", content: null, toolCalls: [call] });
        }
        break;
      }
      case "function_call_output":
        messages.push({ role: "tool", toolCallId: item.call_id, content: messageContent(item.output) });
        break;
      case "reasoning":
        // Opaque reasoning items can be replayed by stateless clients. Only public summaries
        // are portable across providers; a model without a summary still has the following turn.
        if (item.summary.length)
          messages.push({
            role: "assistant",
            content: null,
            reasoning: item.summary.map((s) => s.text).join("\n"),
          });
        break;
      default:
        messages.push({
          role: item.role === "developer" ? "system" : item.role,
          content: messageContent(item.content),
        });
    }
  }
  return messages;
}

export function responsesRequest(body: ResponsesBody) {
  const request: RouteRequest = { messages: toMessages(body) };
  if (["none", "off", "instant"].includes(body.reasoning?.effort ?? "")) request.reasoning = false;
  if (body.reasoning?.effort === "on") request.reasoning = true;
  const names = new Map<string, { name: string; namespace?: string }>();
  const tools: ToolDefinition[] = [];
  const add = (fn: z.output<typeof functionTool>, namespace?: string) => {
    const key = flatName(fn.name, namespace);
    if (names.has(key)) return false;
    names.set(key, { name: fn.name, ...(namespace ? { namespace } : {}) });
    tools.push({
      name: key,
      parameters: fn.parameters ?? { type: "object", properties: {} },
      ...(fn.description ? { description: fn.description } : {}),
      ...(typeof fn.strict === "boolean" ? { strict: fn.strict } : {}),
    });
    return true;
  };
  for (const entry of body.tools ?? []) {
    if (entry.type === "function") {
      if (!add(entry)) return undefined;
    } else for (const fn of entry.tools) if (!add(fn, entry.name)) return undefined;
  }
  if (tools.length) request.tools = tools;
  if (body.tool_choice)
    request.toolChoice =
      typeof body.tool_choice === "string"
        ? body.tool_choice
        : { name: flatName(body.tool_choice.name, body.tool_choice.namespace) };
  if (body.max_output_tokens != null) request.maxTokens = body.max_output_tokens;
  if (body.top_p != null) request.topP = body.top_p;
  if (body.temperature != null) request.temperature = body.temperature;
  if (body.parallel_tool_calls !== undefined)
    request.extra = { parallel_tool_calls: body.parallel_tool_calls };
  const format = body.text?.format;
  if (format?.type === "json_schema")
    request.responseFormat = {
      type: format.type,
      name: format.name,
      schema: format.schema,
      ...(typeof format.strict === "boolean" ? { strict: format.strict } : {}),
    };
  else if (format) request.responseFormat = format;
  return { request, names };
}
