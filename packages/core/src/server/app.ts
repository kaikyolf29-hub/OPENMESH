import { timingSafeEqual } from "node:crypto";
import { type MessageKey, type MessageParams, t } from "@openmesh/i18n";
import type { Context } from "hono";
import { Hono } from "hono";
import type { FinishReason, TokenUsage } from "../contracts/index.js";
import { EFFORTS } from "../contracts/index.js";
import { resolveEffort } from "../effort/index.js";
import { type Logger, silentLogger } from "../logging/index.js";
import { ToolCallAccumulator } from "../providers/shared/openai-wire.js";
import { type Router, RouterError, type RouterEvent } from "../router/index.js";
import { getVirtualModel, parseModelId, VIRTUAL_MODELS } from "../virtual-models/index.js";
import {
  type ChunkContext,
  chatCompletionBodySchema,
  deltaFor,
  toRouteRequest,
  usageToWire,
  wireChunk,
  wireCompletion,
} from "./openai-api.js";

export interface AppOptions {
  router: Router;
  /** Expected bearer token. Undefined = no auth (local use). */
  apiKey?: string;
  logger?: Logger;
  /** Reported by /openmesh/status. */
  version?: string;
  now?: () => number;
}

type ErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "insufficient_quota"
  | "server_error"
  | "service_unavailable";

/** OpenAI-shaped error body: https://platform.openai.com/docs/guides/error-codes */
function errorBody(
  key: MessageKey,
  params: MessageParams,
  type: ErrorType,
  code: string | null,
  param: string | null = null,
) {
  return { error: { message: t(key, params), type, param, code } };
}

/** Created timestamp for /v1/models entries: the OpenMesh 1.0 line-up date, fixed so lists are stable. */
const MODELS_CREATED = 1764547200;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function routerErrorResponse(err: RouterError): {
  status: number;
  body: ReturnType<typeof errorBody>;
  retryAfterMs?: number;
} {
  const last = err.extra.lastFailure;
  switch (err.code) {
    case "blocked":
      return {
        status: 402,
        body: errorBody(err.messageKey, err.params, "insufficient_quota", "budget_blocked"),
      };
    case "bad_request":
      return {
        status: 400,
        body: errorBody(err.messageKey, err.params, "invalid_request_error", "upstream_rejected"),
      };
    case "cancelled":
      return {
        status: 499,
        body: errorBody(err.messageKey, err.params, "invalid_request_error", "cancelled"),
      };
    case "all_failed":
    case "no_candidates": {
      const rateLimited = last?.kind === "rate_limit";
      const out: { status: number; body: ReturnType<typeof errorBody>; retryAfterMs?: number } = {
        status: rateLimited ? 429 : 503,
        body: errorBody(
          err.messageKey,
          err.params,
          rateLimited ? "rate_limit_error" : "service_unavailable",
          err.code,
        ),
      };
      if (err.extra.retryAfterMs !== undefined) out.retryAfterMs = err.extra.retryAfterMs;
      return out;
    }
    default:
      return { status: 502, body: errorBody(err.messageKey, err.params, "server_error", err.code) };
  }
}

/**
 * The OpenAI-compatible HTTP API (docs/SPEC.md section 9). The same Hono app runs locally
 * (`om serve`) and, later, in the cloud.
 */
export function createApp(options: AppOptions): Hono {
  const { router } = options;
  const logger = options.logger ?? silentLogger;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const app = new Hono();
  const config = router.config;

  app.onError((err, c) => {
    logger.error("unhandled server error", { err, path: c.req.path });
    return c.json(errorBody("server.error.internal", {}, "server_error", "internal_error"), 500);
  });
  app.notFound((c) => c.json(errorBody("server.error.notFound", {}, "not_found_error", "not_found"), 404));

  if (options.apiKey) {
    const expected = options.apiKey;
    app.use("/v1/*", async (c, next) => {
      const header = c.req.header("authorization") ?? "";
      const token = header.replace(/^Bearer\s+/i, "");
      if (!token || !safeEqual(token, expected)) {
        return c.json(
          errorBody("server.error.unauthorized", {}, "authentication_error", "invalid_api_key"),
          401,
        );
      }
      await next();
    });
    app.use("/openmesh/*", async (c, next) => {
      const token = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (!token || !safeEqual(token, expected)) {
        return c.json(
          errorBody("server.error.unauthorized", {}, "authentication_error", "invalid_api_key"),
          401,
        );
      }
      await next();
    });
  }

  const modelEntries = () => {
    const entries: Record<string, unknown>[] = [];
    for (const vm of VIRTUAL_MODELS) {
      const meta = {
        line: vm.line,
        kind: vm.kind,
        name: t(vm.nameKey),
        description: t(vm.descriptionKey),
        efforts: [...EFFORTS],
        default_effort: config.profiles[vm.id]?.defaultEffort ?? vm.defaultEffort,
      };
      entries.push({
        id: vm.id,
        object: "model",
        created: MODELS_CREATED,
        owned_by: "openmesh",
        openmesh: meta,
      });
      if (config.server.exposeEffortVariants && vm.kind === "chat") {
        for (const effort of EFFORTS) {
          entries.push({
            id: `${vm.id}:${effort}`,
            object: "model",
            created: MODELS_CREATED,
            owned_by: "openmesh",
            openmesh: { ...meta, effort },
          });
        }
      }
    }
    return entries;
  };

  app.get("/v1/models", (c) => c.json({ object: "list", data: modelEntries() }));
  app.get("/v1/models/:id", (c) => {
    const id = c.req.param("id");
    const entry = modelEntries().find((m) => m.id === id);
    if (!entry) {
      return c.json(
        errorBody(
          "server.error.modelNotFound",
          { model: id, models: VIRTUAL_MODELS.map((m) => m.id).join(", ") },
          "not_found_error",
          "model_not_found",
          "model",
        ),
        404,
      );
    }
    return c.json(entry);
  });

  app.get("/openmesh/status", (c) =>
    c.json({
      name: "OpenMesh",
      version: options.version ?? "0.0.0",
      uptime_ms: now() - startedAt,
      credentials: router.status(),
    }),
  );

  app.post("/v1/chat/completions", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json(errorBody("server.error.invalidJson", {}, "invalid_request_error", "invalid_json"), 400);
    }
    const parsed = chatCompletionBodySchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.join(".") ?? "";
      return c.json(
        errorBody(
          "server.error.invalidBody",
          { path: where || "body" },
          "invalid_request_error",
          "invalid_body",
          where || null,
        ),
        400,
      );
    }
    const body = parsed.data;
    const modelId = parseModelId(body.model);
    if (!modelId) {
      return c.json(
        errorBody(
          "server.error.modelNotFound",
          { model: body.model, models: VIRTUAL_MODELS.map((m) => m.id).join(", ") },
          "invalid_request_error",
          "model_not_found",
          "model",
        ),
        404,
      );
    }
    const virtual = getVirtualModel(modelId.id);
    if (virtual.kind !== "chat") {
      return c.json(
        errorBody(
          "server.error.modelNotChat",
          { model: virtual.id },
          "invalid_request_error",
          "model_not_chat",
          "model",
        ),
        400,
      );
    }

    const effort = resolveEffort({
      header: c.req.header("x-openmesh-effort"),
      reasoningEffort: body.reasoning_effort,
      modelSuffix: modelId.effort,
      profileDefault: config.profiles[virtual.id]?.defaultEffort ?? virtual.defaultEffort,
    });

    const abort = new AbortController();
    const clientSignal = c.req.raw.signal;
    const onAbort = (): void => abort.abort(clientSignal.reason);
    if (clientSignal.aborted) abort.abort(clientSignal.reason);
    else clientSignal.addEventListener("abort", onAbort, { once: true });

    const events = router.route({
      virtualModel: virtual.id,
      request: toRouteRequest(body),
      effort: effort.effort,
      client:
        c.req.header("x-openmesh-client") === "cli"
          ? "cli"
          : c.req.header("x-openmesh-client") === "app"
            ? "app"
            : "api",
      signal: abort.signal,
    });

    // Wait for the first event so headers can name the real model (docs/SPEC.md section 8).
    let first: IteratorResult<RouterEvent>;
    try {
      first = await events.next();
    } catch (err) {
      clientSignal.removeEventListener("abort", onAbort);
      if (err instanceof RouterError) {
        const res = routerErrorResponse(err);
        if (res.retryAfterMs !== undefined)
          c.header("retry-after", String(Math.max(1, Math.ceil(res.retryAfterMs / 1000))));
        return c.json(res.body, res.status as 400);
      }
      throw err;
    }
    const start = !first.done && first.value.type === "start" ? first.value : undefined;
    const requestId = start?.requestId ?? crypto.randomUUID();
    const ctx: ChunkContext = {
      id: `chatcmpl-${requestId}`,
      created: Math.floor(now() / 1000),
      model: body.model,
    };
    const headers = (ch: Context): void => {
      ch.header("x-openmesh-request-id", requestId);
      ch.header("x-openmesh-effort", effort.effort);
      if (start) ch.header("x-openmesh-intent", start.intent);
      if (start && config.server.exposeRealModelHeaders) {
        ch.header("x-openmesh-provider", start.candidate.provider);
        ch.header("x-openmesh-model", start.candidate.model);
      }
    };
    headers(c);

    if (!body.stream) {
      let text = "";
      let reasoning = "";
      const tools = new ToolCallAccumulator();
      let finishReason: FinishReason = "stop";
      let usage: TokenUsage | undefined;
      try {
        for await (const ev of events) {
          // The end record sums every attempt, including one that failed before a switch.
          if (ev.type === "end" && ev.record.usage) usage = ev.record.usage;
          if (ev.type !== "chunk") continue;
          const chunk = ev.chunk;
          if (chunk.type === "text") text += chunk.text;
          else if (chunk.type === "reasoning") reasoning += chunk.text;
          else if (chunk.type === "tool_call") tools.push(chunk);
          else if (chunk.type === "usage") usage = chunk.usage;
          else if (chunk.type === "done") finishReason = chunk.finishReason;
        }
      } catch (err) {
        if (err instanceof RouterError) {
          const res = routerErrorResponse(err);
          return c.json(res.body, res.status as 400);
        }
        throw err;
      } finally {
        clientSignal.removeEventListener("abort", onAbort);
      }
      const result: Parameters<typeof wireCompletion>[1] = {
        text,
        reasoning,
        toolCalls: tools.list(),
        finishReason,
      };
      if (usage) result.usage = usage;
      return c.json(wireCompletion(ctx, result));
    }

    const includeUsage = body.stream_options?.include_usage === true;
    const encoder = new TextEncoder();
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, payload: unknown): void => {
      controller.enqueue(
        encoder.encode(`data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`),
      );
    };
    let sentRole = false;
    let usage: TokenUsage | undefined;
    let finished = false;

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        // A pull must enqueue something (or close), otherwise the stream is never pulled again.
        let wrote = false;
        const write = (payload: unknown): void => {
          wrote = true;
          send(controller, payload);
        };
        try {
          while (!wrote) {
            const next = await events.next();
            if (next.done) {
              if (includeUsage && usage)
                write({ ...wireChunk(ctx, {}), choices: [], usage: usageToWire(usage) });
              write("[DONE]");
              controller.close();
              clientSignal.removeEventListener("abort", onAbort);
              return;
            }
            const ev = next.value;
            if (ev.type === "end" && ev.record.usage) usage = ev.record.usage;
            if (ev.type !== "chunk") continue;
            const chunk = ev.chunk;
            if (!sentRole && chunk.type !== "usage" && chunk.type !== "done") {
              sentRole = true;
              write(wireChunk(ctx, { role: "assistant", content: "" }));
            }
            if (chunk.type === "usage") {
              usage = chunk.usage;
              continue;
            }
            if (chunk.type === "done") {
              if (!finished) {
                finished = true;
                if (!sentRole) write(wireChunk(ctx, { role: "assistant", content: "" }));
                sentRole = true;
                write(wireChunk(ctx, {}, chunk.finishReason));
              }
              continue;
            }
            const delta = deltaFor(chunk);
            if (delta) write(wireChunk(ctx, delta));
          }
        } catch (err) {
          // Headers are gone already: report the failure as an SSE error event, OpenAI style.
          const routerErr =
            err instanceof RouterError
              ? err
              : new RouterError("stream_interrupted", "server.error.streamInterrupted");
          if (!(err instanceof RouterError)) logger.error("stream failed", { requestId, err });
          send(controller, routerErrorResponse(routerErr).body);
          send(controller, "[DONE]");
          controller.close();
          clientSignal.removeEventListener("abort", onAbort);
        }
      },
      async cancel() {
        abort.abort();
        clientSignal.removeEventListener("abort", onAbort);
        await events.return(undefined).catch(() => undefined);
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...Object.fromEntries(c.res.headers),
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  });

  return app;
}
