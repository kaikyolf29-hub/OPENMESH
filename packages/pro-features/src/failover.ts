import { randomUUID } from "node:crypto";
import {
  buildCandidates,
  type ChatMessage,
  type FailureContext,
  type NormalizedChatRequest,
  type OpenMeshConfig,
  type ResumePlan,
  type Router,
  type ToolCall,
} from "@openmesh/core";
import { type SqliteDb, sqliteSchema } from "@openmesh/db";
import { lt } from "drizzle-orm";

const { failoverCheckpoints } = sqliteSchema;

/** Checkpoints are only for debugging a switch; they hold conversation text, so they go soon. */
export const CHECKPOINT_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * Instruction appended for the replacement model. It is read by the model, not shown to people,
 * so it stays in English like the rest of the prompt plumbing.
 */
export function continuationNote(partialText: string, toolCalls: readonly ToolCall[]): string {
  const lines = [
    partialText
      ? "Your previous answer was cut off by a connection problem. Continue exactly where it stopped: do not repeat, restart or summarize what you already wrote, and do not mention the interruption."
      : "Your previous answer was cut off by a connection problem before any text. Answer the request now, without mentioning the interruption.",
  ];
  if (toolCalls.length > 0) {
    lines.push(
      "These tool calls were already sent and will run; do not request them again. Request any further calls you still need:",
      ...toolCalls.map((c) => `- ${c.name}(${c.arguments})`),
    );
  }
  return lines.join("\n");
}

/** The conversation the replacement model continues: what was sent, plus what was already answered. */
export function resumeMessages(ctx: FailureContext): ChatMessage[] {
  const request = ctx.request as NormalizedChatRequest;
  const messages = [...request.messages];
  if (ctx.partialText) messages.push({ role: "assistant", content: ctx.partialText });
  messages.push({ role: "user", content: continuationNote(ctx.partialText, ctx.partialToolCalls) });
  return messages;
}

export interface FailoverOptions {
  db: SqliteDb;
  config: () => OpenMeshConfig;
  router: () => Router | undefined;
  now?: () => number;
}

/**
 * Stateful failover (F2-05): when a stream breaks after tokens reached the client, continue it on
 * the next healthy candidate of the same virtual model (any provider: the normalized format is the
 * same for OpenAI, Anthropic and Gemini). The router keeps the client's SSE stream open and the
 * virtual model name unchanged.
 */
export class StatefulFailover {
  private readonly now: () => number;

  constructor(private readonly options: FailoverOptions) {
    this.now = options.now ?? Date.now;
  }

  async plan(ctx: FailureContext): Promise<ResumePlan | undefined> {
    if (!("messages" in ctx.request)) return undefined;
    const router = this.options.router();
    const failed = ctx.candidate.credentialId;
    const next = buildCandidates(this.options.config(), {
      virtualModel: ctx.virtualModel,
      effort: ctx.effort,
      intent: ctx.intent,
    }).find(
      (c) =>
        c.credentialId !== failed &&
        (!router ||
          (router.breaker.isAvailable(c.credentialId) && !router.quota.isExhausted(c.credentialId))),
    );
    if (!next) return undefined;
    const request: NormalizedChatRequest = {
      ...(ctx.request as NormalizedChatRequest),
      model: next.model,
      messages: resumeMessages(ctx),
    };
    const { offlineFallback: _, ...candidate } = next;
    await this.checkpoint(ctx, candidate.provider, request);
    return { candidate, request };
  }

  private async checkpoint(
    ctx: FailureContext,
    toProvider: string,
    request: NormalizedChatRequest,
  ): Promise<void> {
    const now = this.now();
    try {
      await this.options.db
        .delete(failoverCheckpoints)
        .where(lt(failoverCheckpoints.createdAt, now - CHECKPOINT_RETENTION_MS));
      await this.options.db.insert(failoverCheckpoints).values({
        id: randomUUID(),
        requestId: ctx.requestId,
        fromProvider: ctx.candidate.provider,
        toProvider,
        normalizedState: {
          messages: request.messages,
          toolCalls: ctx.partialToolCalls,
          failure: ctx.failure.kind,
        },
        partialOutput: ctx.partialText,
        createdAt: now,
      });
    } catch {
      // A checkpoint is a record, not a requirement: the stream continues without it.
    }
  }
}
