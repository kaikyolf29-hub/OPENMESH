import { configSchema, type OpenMeshConfig, type OpenMeshConfigInput } from "../src/config/index.js";
import type {
  Credential,
  NormalizedChatRequest,
  NormalizedChunk,
  ProviderAdapter,
  ProviderTier,
} from "../src/contracts/index.js";
import { classifyCommonError, ProviderHttpError } from "../src/providers/shared/http.js";

/**
 * One scripted call: an HTTP failure before streaming, a list of chunks, chunks then a failure,
 * or chunks then silence until the request is aborted (`hangAfter`).
 */
export type Step =
  | { fail: number; headers?: Record<string, string>; body?: string; delayMs?: number }
  | { chunks: NormalizedChunk[]; failAfter?: number; hangAfter?: number; delayMs?: number }
  | { hang: true };

export interface MockAdapter extends ProviderAdapter {
  calls: { model: string; credential: string; request: NormalizedChatRequest }[];
}

export function textChunks(text: string, usage = { inputTokens: 10, outputTokens: 5 }): NormalizedChunk[] {
  return [
    ...text.split(/(?<= )/).map((piece): NormalizedChunk => ({ type: "text", text: piece })),
    { type: "usage", usage },
    { type: "done", finishReason: "stop" },
  ];
}

/**
 * Adapter driven by a script per model id. Each call consumes the next step for that model;
 * the last step repeats.
 */
export function mockAdapter(
  id: string,
  scripts: Record<string, Step[]>,
  tier: ProviderTier = "free",
): MockAdapter {
  const cursor = new Map<string, number>();
  const calls: MockAdapter["calls"] = [];
  return {
    id,
    kind: "text",
    tier,
    calls,
    async listModels() {
      return Object.keys(scripts).map((m) => ({ id: m, provider: id }));
    },
    async *chat(req: NormalizedChatRequest, cred: Credential, signal: AbortSignal) {
      const untilAborted = () =>
        new Promise<never>((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      calls.push({ model: req.model, credential: cred.id, request: req });
      const steps = scripts[req.model] ?? [{ fail: 404 }];
      const i = cursor.get(req.model) ?? 0;
      cursor.set(req.model, i + 1);
      const step = steps[Math.min(i, steps.length - 1)] as Step;
      if ("fail" in step) {
        if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
        throw new ProviderHttpError(step.fail, step.body ?? "", new Headers(step.headers ?? {}));
      }
      if ("hang" in step) {
        await untilAborted();
        return;
      }
      for (const [n, chunk] of step.chunks.entries()) {
        if (step.failAfter !== undefined && n === step.failAfter) {
          throw new ProviderHttpError(502, "connection dropped");
        }
        if (step.hangAfter !== undefined && n === step.hangAfter) await untilAborted();
        if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
        if (signal.aborted) throw signal.reason;
        yield chunk;
      }
    },
    classifyError: (err) => classifyCommonError(err),
  };
}

export function makeConfig(input: OpenMeshConfigInput): OpenMeshConfig {
  return configSchema.parse(input);
}

export function credentialsOf(config: OpenMeshConfig): Map<string, Credential> {
  return new Map(
    config.credentials.map((c) => [
      c.id,
      {
        id: c.id,
        provider: c.provider,
        tier: c.tier,
        getSecret: async () => `secret-for-${c.id}-0123456789`,
      },
    ]),
  );
}

export async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

/** Builds a Response whose body streams the given text in small pieces. */
export function sseResponse(text: string, init: ResponseInit = {}, pieceSize = 37): Response {
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += pieceSize) controller.enqueue(bytes.slice(i, i + pieceSize));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" }, ...init });
}
