/**
 * The Anthropic-compatible endpoints (F1-13): `POST /v1/messages`, `POST /v1/messages/count_tokens`
 * and the `HEAD /api/hello` probe, so the Anthropic SDKs and Claude Code can use OpenMesh as their
 * base URL. Gateway rules: https://code.claude.com/docs/en/llm-gateway-protocol
 */
import { t } from "@openmesh/i18n";
import type { Context, Hono } from "hono";
import type { TokenUsage } from "../contracts/index.js";
import { resolveEffort } from "../effort/index.js";
import type { Logger } from "../logging/index.js";
import { type Router, RouterError } from "../router/index.js";
import { getVirtualModel, VIRTUAL_MODELS } from "../virtual-models/index.js";
import {
  countTokensBodySchema,
  effortHintFromMessages,
  estimateInputTokens,
  MessagesBlockBuilder,
  type MessagesErrorType,
  type MessagesSseEvent,
  messageId,
  messageShell,
  messagesBodySchema,
  messagesErrorBody,
  messagesResponse,
  stopReasonFor,
  toRouteRequestFromMessages,
  usageToMessages,
} from "./anthropic-api.js";
import { beginRoute, isPromptTooLong, resolveRequestedModel } from "./routing.js";
import { invalidArguments, verifiedRequests } from "./tool-contract.js";

export interface MessagesRouteOptions {
  router: Router;
  /** Exact public name of a router pinned to one installed model. */
  boundModel?: string;
  logger: Logger;
  /**
   * Gap between `ping` events while a stream is open. Pings keep proxies and the client's idle
   * timeout from cutting a long pause (e.g. while the model thinks).
   */
  pingIntervalMs?: number;
}

interface ErrorReply {
  status: number;
  type: MessagesErrorType;
  message: string;
  retryAfterMs?: number;
}

/** Maps a routing failure to the status and error type the Anthropic SDKs understand. */
export function messagesRouterError(err: RouterError): ErrorReply {
  const last = err.extra.lastFailure;
  const reply = (status: number, type: MessagesErrorType, message = t(err.messageKey, err.params)) => {
    const out: ErrorReply = { status, type, message };
    if (err.extra.retryAfterMs !== undefined) out.retryAfterMs = err.extra.retryAfterMs;
    return out;
  };
  switch (err.code) {
    case "blocked":
      return reply(402, "billing_error");
    case "bad_request":
      if (isPromptTooLong(last)) {
        // The message starts with markers that stay literal in every language:
        // `capability_rejected: prompt_too_long` tells Claude Code to compact the conversation,
        // and "prompt is too long" is Anthropic's own wording that other clients match on.
        return reply(400, "invalid_request_error", t("server.error.promptTooLongCompact", err.params));
      }
      return reply(400, "invalid_request_error");
    case "cancelled":
      return reply(499, "invalid_request_error");
    case "all_failed":
    case "no_candidates":
      // 529 is Anthropic's "overloaded": clients back off and retry, which fits "every provider is busy".
      return last?.kind === "rate_limit" ? reply(429, "rate_limit_error") : reply(529, "overloaded_error");
    default:
      return reply(500, "api_error");
  }
}

const encoder = new TextEncoder();

function sseBytes(ev: MessagesSseEvent): Uint8Array {
  return encoder.encode(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
}

export function registerMessagesRoutes(app: Hono, options: MessagesRouteOptions): void {
  const { router, logger } = options;
  const config = router.config;
  const pingIntervalMs = options.pingIntervalMs ?? 10_000;

  const fail = (c: Context, status: number, type: MessagesErrorType, message: string): Response =>
    c.json(messagesErrorBody(type, message), status as 400);

  const failInvalidBody = (c: Context, path: readonly PropertyKey[] | undefined): Response => {
    const where = path?.map(String).join(".") ?? "";
    return fail(c, 400, "invalid_request_error", t("server.error.invalidBody", { path: where || "body" }));
  };

  const readJson = async (c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> => {
    try {
      return { ok: true, value: await c.req.json() };
    } catch {
      return { ok: false };
    }
  };

  // Connection-warming probe Claude Code sends at startup. Answers without auth: it reveals nothing.
  app.on(["GET", "HEAD"], "/api/hello", (c) => c.body(null, 200));

  app.post("/v1/messages/count_tokens", async (c) => {
    const raw = await readJson(c);
    if (!raw.ok) return fail(c, 400, "invalid_request_error", t("server.error.invalidJson"));
    const parsed = countTokensBodySchema.safeParse(raw.value);
    if (!parsed.success) return failInvalidBody(c, parsed.error.issues[0]?.path);
    return c.json({ input_tokens: estimateInputTokens(parsed.data) });
  });

  app.post("/v1/messages", async (c) => {
    const raw = await readJson(c);
    if (!raw.ok) return fail(c, 400, "invalid_request_error", t("server.error.invalidJson"));
    const parsed = messagesBodySchema.safeParse(raw.value);
    if (!parsed.success) return failInvalidBody(c, parsed.error.issues[0]?.path);
    const field = verifiedRequests.has(c.req.raw) ? undefined : invalidArguments(raw.value, "messages");
    if (field) return fail(c, 400, "invalid_request_error", t("server.error.invalidBody", { path: field }));
    const body = parsed.data;

    const requested = resolveRequestedModel(body.model, config.server.modelAliases, options.boundModel);
    if (!requested) {
      return fail(
        c,
        404,
        "not_found_error",
        t("server.error.modelNotFound", {
          model: body.model,
          models: VIRTUAL_MODELS.map((m) => m.id).join(", "),
        }),
      );
    }
    const virtual = getVirtualModel(requested.id);
    if (virtual.kind !== "chat") {
      return fail(c, 400, "invalid_request_error", t("server.error.modelNotChat", { model: virtual.id }));
    }

    const effort = resolveEffort({
      header: c.req.header("x-openmesh-effort"),
      reasoningEffort: effortHintFromMessages(body),
      modelSuffix: requested.effort,
      profileDefault: config.profiles[virtual.id]?.defaultEffort ?? virtual.defaultEffort,
    });
    const request = toRouteRequestFromMessages(body, effort.effort);

    let route: Awaited<ReturnType<typeof beginRoute>>;
    try {
      route = await beginRoute(router, c, {
        virtualModel: virtual.id,
        modelName: requested.responseName,
        request,
        effort: effort.effort,
      });
    } catch (err) {
      if (!(err instanceof RouterError)) throw err;
      const res = messagesRouterError(err);
      if (res.retryAfterMs !== undefined) {
        c.header("retry-after", String(Math.max(1, Math.ceil(res.retryAfterMs / 1000))));
      }
      return fail(c, res.status, res.type, res.message);
    }
    const { events, start, requestId, abort, release } = route;
    const id = messageId(requestId);
    const model = requested.responseName;

    c.header("x-openmesh-request-id", requestId);
    c.header("x-openmesh-effort", effort.effort);
    if (start) c.header("x-openmesh-intent", start.intent);
    if (start && config.server.exposeRealModelHeaders) {
      c.header("x-openmesh-provider", start.candidate.provider);
      c.header("x-openmesh-model", start.candidate.model);
    }

    const builder = new MessagesBlockBuilder();

    if (!body.stream) {
      let usage: TokenUsage | undefined;
      try {
        for await (const ev of events) {
          // The end record sums every attempt, including one that failed before a switch.
          if (ev.type === "end" && ev.record.usage) usage = ev.record.usage;
          if (ev.type === "chunk") builder.push(ev.chunk);
        }
      } catch (err) {
        if (!(err instanceof RouterError)) throw err;
        const res = messagesRouterError(err);
        return fail(c, res.status, res.type, res.message);
      } finally {
        release();
      }
      return c.json(messagesResponse(id, model, builder, usage));
    }

    let closed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const finish = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      release();
      controller.close();
    };
    const ping: MessagesSseEvent = { event: "ping", data: { type: "ping" } };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (ev: MessagesSseEvent): void => {
          if (!closed) controller.enqueue(sseBytes(ev));
        };
        const writeAll = (list: MessagesSseEvent[]): void => {
          for (const ev of list) write(ev);
        };
        write({ event: "message_start", data: { type: "message_start", message: messageShell(id, model) } });
        write(ping);
        timer = setInterval(() => write(ping), pingIntervalMs);

        void (async () => {
          let usage: TokenUsage | undefined;
          try {
            for await (const ev of events) {
              if (closed) break;
              if (ev.type === "end" && ev.record.usage) usage = ev.record.usage;
              if (ev.type === "chunk") writeAll(builder.push(ev.chunk));
            }
            // Claude Code treats a body that ends before message_delta as a dropped connection,
            // so the closing events are always sent.
            writeAll(builder.close());
            write({
              event: "message_delta",
              data: {
                type: "message_delta",
                delta: { stop_reason: stopReasonFor(builder.finishReason), stop_sequence: null },
                usage: usageToMessages(usage ?? builder.usage),
              },
            });
            write({ event: "message_stop", data: { type: "message_stop" } });
          } catch (err) {
            // Headers are gone already: report the failure as an SSE `error` event, Anthropic style.
            const routerErr =
              err instanceof RouterError
                ? err
                : new RouterError("stream_interrupted", "server.error.streamInterrupted");
            if (!(err instanceof RouterError)) logger.error("stream failed", { requestId, err });
            const res = messagesRouterError(routerErr);
            write({ event: "error", data: messagesErrorBody(res.type, res.message) });
          } finally {
            finish(controller);
          }
        })();
      },
      async cancel() {
        closed = true;
        clearInterval(timer);
        abort.abort();
        release();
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
}
