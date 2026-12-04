import type { FinishReason, NormalizedChunk } from "../../contracts/index.js";
import { finishReasonFromWire } from "../shared/openai-wire.js";

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

export function tokenCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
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
  const reason = firstChoice?.finish_reason;
  const finish = typeof reason === "string" ? finishReasonFromWire(reason) : undefined;
  return { chunks, ...(finish !== undefined && { finish }) };
}
