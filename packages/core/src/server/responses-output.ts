/** Builds the same output items for streamed and non-streamed Responses.
 * https://developers.openai.com/api/reference/resources/responses/streaming-events
 */
import type { FinishReason, NormalizedChunk, TokenUsage } from "../contracts/index.js";
import type { ResponsesBody } from "./responses-input.js";

type ItemStatus = "in_progress" | "completed" | "incomplete";
type TextPart = { type: "output_text"; text: string; annotations: never[]; logprobs: never[] };
type MessageItem = {
  type: "message";
  id: string;
  status: ItemStatus;
  role: "assistant";
  content: TextPart[];
};
type ReasoningItem = { type: "reasoning"; id: string; summary: { type: "summary_text"; text: string }[] };
type FunctionItem = {
  type: "function_call";
  id: string;
  status: ItemStatus;
  call_id: string;
  name: string;
  namespace?: string;
  arguments: string;
};
type OutputItem = MessageItem | ReasoningItem | FunctionItem;
type WireEvent = { type: string; [key: string]: unknown };

export class ResponsesOutput {
  readonly items: OutputItem[] = [];
  usage?: TokenUsage;
  private sequence = 0;
  private closed = new Set<number>();
  private finished = false;
  private finishReason: FinishReason = "stop";
  private textIndex: number | undefined;
  private reasoningIndex: number | undefined;
  private readonly callIndexes = new Map<number, number>();
  private readonly pendingCalls = new Map<number, { id?: string; arguments: string }>();

  constructor(
    private readonly id: string,
    private readonly created: number,
    private readonly model: string,
    private readonly body: ResponsesBody,
    private readonly names: ReadonlyMap<string, { name: string; namespace?: string }>,
  ) {}

  event(type: string, fields: Record<string, unknown>): WireEvent {
    return { type, sequence_number: this.sequence++, ...fields };
  }

  response(
    status: "in_progress" | "completed" | "incomplete" | "failed",
    error?: { code: string; message: string },
  ) {
    const usage = this.usage;
    return {
      id: this.id,
      object: "response",
      created_at: this.created,
      status,
      error: error ?? null,
      incomplete_details:
        status === "incomplete"
          ? { reason: this.finishReason === "content_filter" ? "content_filter" : "max_output_tokens" }
          : null,
      model: this.model,
      output: this.items,
      instructions: this.body.instructions ?? null,
      tools: this.body.tools ?? [],
      tool_choice: this.body.tool_choice ?? "auto",
      parallel_tool_calls: this.body.parallel_tool_calls ?? true,
      max_output_tokens: this.body.max_output_tokens ?? null,
      previous_response_id: null,
      store: false,
      metadata: this.body.metadata ?? {},
      text: this.body.text ?? { format: { type: "text" } },
      usage: usage
        ? {
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            total_tokens: usage.inputTokens + usage.outputTokens,
            input_tokens_details: { cached_tokens: usage.cachedInputTokens ?? 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          }
        : null,
    };
  }

  get status(): "completed" | "incomplete" {
    return this.finishReason === "length" || this.finishReason === "content_filter"
      ? "incomplete"
      : "completed";
  }

  *push(chunk: NormalizedChunk): Generator<WireEvent> {
    if (this.finished) return;
    switch (chunk.type) {
      case "usage":
        this.usage = chunk.usage;
        return;
      case "done":
        this.finishReason = chunk.finishReason;
        return;
      case "text": {
        if (!chunk.text) return;
        yield* this.finishPart(this.reasoningIndex);
        this.reasoningIndex = undefined;
        if (this.textIndex === undefined) {
          this.textIndex = this.items.length;
          const item: MessageItem = {
            id: `msg_${crypto.randomUUID()}`,
            type: "message",
            role: "assistant",
            status: "in_progress",
            content: [],
          };
          this.items.push(item);
          yield this.event("response.output_item.added", { output_index: this.textIndex, item });
          const part: TextPart = { type: "output_text", text: "", annotations: [], logprobs: [] };
          item.content.push(part);
          yield this.event("response.content_part.added", {
            output_index: this.textIndex,
            item_id: item.id,
            content_index: 0,
            part,
          });
        }
        const item = this.items[this.textIndex] as MessageItem;
        const part = item.content[0] as TextPart;
        part.text += chunk.text;
        yield this.event("response.output_text.delta", {
          output_index: this.textIndex,
          item_id: item.id,
          content_index: 0,
          delta: chunk.text,
          logprobs: [],
        });
        return;
      }
      case "reasoning": {
        if (!chunk.text) return;
        yield* this.finishPart(this.textIndex);
        this.textIndex = undefined;
        if (this.reasoningIndex === undefined) {
          this.reasoningIndex = this.items.length;
          const item: ReasoningItem = { id: `rs_${crypto.randomUUID()}`, type: "reasoning", summary: [] };
          this.items.push(item);
          yield this.event("response.output_item.added", { output_index: this.reasoningIndex, item });
          const part = { type: "summary_text" as const, text: "" };
          item.summary.push(part);
          yield this.event("response.reasoning_summary_part.added", {
            output_index: this.reasoningIndex,
            item_id: item.id,
            summary_index: 0,
            part,
          });
        }
        const item = this.items[this.reasoningIndex] as ReasoningItem;
        const part = item.summary[0] as { text: string };
        part.text += chunk.text;
        yield this.event("response.reasoning_summary_text.delta", {
          output_index: this.reasoningIndex,
          item_id: item.id,
          summary_index: 0,
          delta: chunk.text,
        });
        return;
      }
      case "tool_call": {
        let index = this.callIndexes.get(chunk.index);
        let args = chunk.argumentsDelta;
        if (index === undefined) {
          // A provider may send the ID and arguments before the function name. SDKs
          // require a stable function name and call ID from output_item.added onwards.
          const pending = this.pendingCalls.get(chunk.index);
          const callId = pending?.id ?? chunk.id;
          args = (pending?.arguments ?? "") + args;
          if (!chunk.name) {
            this.pendingCalls.set(chunk.index, { ...(callId && { id: callId }), arguments: args });
            return;
          }
          this.pendingCalls.delete(chunk.index);
          yield* this.finishPart(this.textIndex);
          yield* this.finishPart(this.reasoningIndex);
          this.textIndex = undefined;
          this.reasoningIndex = undefined;
          index = this.items.length;
          this.callIndexes.set(chunk.index, index);
          const item: FunctionItem = {
            type: "function_call",
            id: `fc_${crypto.randomUUID()}`,
            call_id: callId ?? `call_${crypto.randomUUID()}`,
            status: "in_progress",
            ...(this.names.get(chunk.name) ?? { name: chunk.name }),
            arguments: "",
          };
          this.items.push(item);
          yield this.event("response.output_item.added", { output_index: index, item });
        }
        const item = this.items[index] as FunctionItem;
        item.arguments += args;
        if (args)
          yield this.event("response.function_call_arguments.delta", {
            output_index: index,
            item_id: item.id,
            delta: args,
          });
      }
    }
  }

  private *finishPart(output_index: number | undefined): Generator<WireEvent> {
    if (output_index === undefined || this.closed.has(output_index)) return;
    const item = this.items[output_index];
    if (!item) return;
    this.closed.add(output_index);
    if ("status" in item) item.status = this.status;
    const ids = { output_index, item_id: item.id };
    if (item.type === "message") {
      const part = item.content[0] as TextPart;
      yield this.event("response.output_text.done", {
        ...ids,
        content_index: 0,
        text: part.text,
        logprobs: [],
      });
      yield this.event("response.content_part.done", { ...ids, content_index: 0, part });
    } else if (item.type === "reasoning") {
      const part = item.summary[0] as { type: "summary_text"; text: string };
      yield this.event("response.reasoning_summary_text.done", {
        ...ids,
        summary_index: 0,
        text: part.text,
      });
      yield this.event("response.reasoning_summary_part.done", { ...ids, summary_index: 0, part });
    } else {
      yield this.event("response.function_call_arguments.done", {
        ...ids,
        name: item.name,
        arguments: item.arguments,
      });
    }
    yield this.event("response.output_item.done", { output_index, item });
  }

  *done(): Generator<WireEvent> {
    if (this.finished) return;
    if (this.pendingCalls.size) throw new Error("Upstream function call ended without a name");
    this.finished = true;
    for (const index of this.items.keys()) yield* this.finishPart(index);
    yield this.event(`response.${this.status}`, { response: this.response(this.status) });
  }
}
