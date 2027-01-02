import { t } from "@openmesh/i18n";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { FinishReason, ProInspector, TokenUsage } from "../contracts/index.js";
import { EFFORTS } from "../contracts/index.js";
import { resolveEffort } from "../effort/index.js";
import { type Logger, silentLogger } from "../logging/index.js";
import { ToolCallAccumulator } from "../providers/shared/openai-wire.js";
import { type Router, RouterError } from "../router/index.js";
import { getVirtualModel, VIRTUAL_MODELS } from "../virtual-models/index.js";
import { messagesErrorBody } from "./anthropic-api.js";
import { InspectorHub, registerInspectorRoutes } from "./inspector.js";
import type { MediaJobs } from "./media.js";
import { registerMessagesRoutes } from "./messages-route.js";
import { clientOrigin, createdFile, isSameComputer, type ModelTools, toolScopes } from "./model-tools.js";
import {
  type ChunkContext,
  chatCompletionBodySchema,
  deltaFor,
  toRouteRequest,
  usageToWire,
  wireChunk,
  wireCompletion,
} from "./openai-api.js";
import { errorBody, routerErrorResponse } from "./openai-errors.js";
import { registerResponsesRoute } from "./responses-route.js";
import { beginRoute, hasValidKey, resolveRequestedModel } from "./routing.js";
import { invalidArguments, verifiedRequests } from "./tool-contract.js";

export interface AppOptions {
  router: Router;
  /** Exact public name of a router pinned to one installed model. */
  boundModel?: string;
  /** Expected bearer token. Undefined = no auth (local use). */
  apiKey?: string;
  logger?: Logger;
  /** Reported by /openmesh/status. */
  version?: string;
  now?: () => number;
  /** Gap between SSE `ping` events on `/v1/messages` streams. */
  pingIntervalMs?: number;
  /** Live events for `/openmesh/events`. Pass the hub the router publishes to. */
  hub?: InspectorHub;
  /** Pro history, budgets and license. Without it those routes answer 404 `pro_unavailable`. */
  pro?: ProInspector;
  /** Gap between health checks on `/openmesh/events` streams. */
  statusIntervalMs?: number;
  /** Kanata 3.1 media jobs. Without it `/v1/media/jobs` answers 404. */
  media?: MediaJobs;
  /** Lets agents call image and voice models of this computer. */
  modelTools?: ModelTools;
}

/** Created timestamp for /v1/models entries: the OpenMesh 1.0 line-up date, fixed so lists are stable. */
const MODELS_CREATED = 1764547200;
const MODELS_CREATED_AT = new Date(MODELS_CREATED * 1000).toISOString();

/** Anthropic-format routes answer errors in the Anthropic shape. */
function isMessagesPath(path: string): boolean {
  return path === "/v1/messages" || path.startsWith("/v1/messages/");
}

/**
 * The HTTP API (docs/SPEC.md section 9): OpenAI-compatible (`/v1/chat/completions`) and
 * Anthropic-compatible (`/v1/messages`). The same Hono app runs locally (`om serve`) and, later,
 * in the cloud.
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
    if (isMessagesPath(c.req.path)) {
      return c.json(messagesErrorBody("api_error", t("server.error.internal")), 500);
    }
    return c.json(errorBody("server.error.internal", {}, "server_error", "internal_error"), 500);
  });
  app.notFound((c) => {
    if (isMessagesPath(c.req.path)) {
      return c.json(messagesErrorBody("not_found_error", t("server.error.notFound")), 404);
    }
    return c.json(errorBody("server.error.notFound", {}, "not_found_error", "not_found"), 404);
  });

  const { modelTools } = options;
  if (modelTools)
    app.get("/v1/media/files/:name", async (c) => {
      const file = await createdFile(modelTools.folder, c.req.param("name"));
      return file ?? c.notFound();
    });

  if (options.apiKey) {
    const expected = options.apiKey;
    const requireKey: MiddlewareHandler = async (c, next) => {
      if (hasValidKey(c, expected)) return next();
      if (isMessagesPath(c.req.path)) {
        return c.json(messagesErrorBody("authentication_error", t("server.error.unauthorized")), 401);
      }
      return c.json(
        errorBody("server.error.unauthorized", {}, "authentication_error", "invalid_api_key"),
        401,
      );
    };
    app.use("/v1/*", requireKey);
    app.use("/openmesh/*", requireKey);
  }

  if (modelTools)
    app.use("/v1/*", async (c, next) => {
      const local = isSameComputer(c);
      toolScopes.set(c.req.raw, {
        ...modelTools,
        base: clientOrigin(c),
        owner: "router",
        local,
        allowed: () => local,
        onlyWithTools: true,
      });
      await next();
    });

  const modelEntries = () => {
    const entries: Record<string, unknown>[] = [];
    for (const vm of VIRTUAL_MODELS) {
      const meta = {
        line: vm.line,
        kind: vm.kind,
        origin: "router",
        processing: "routed",
        billing: "unknown",
        price_micros: null,
        capabilities: vm.kind === "chat" ? ["chat"] : ["video", "3d", "jobs"],
        input_formats: vm.kind === "chat" ? ["text"] : ["text", "image"],
        output_formats: vm.kind === "chat" ? ["text"] : ["video", "3d"],
        endpoints:
          vm.kind === "chat"
            ? ["/v1/chat/completions", "/v1/messages", "/v1/responses"]
            : ["/v1/media/jobs", "/v1/media/jobs/{id}"],
        name: t(vm.nameKey),
        description: t(vm.descriptionKey),
        efforts: [...EFFORTS],
        default_effort: config.profiles[vm.id]?.defaultEffort ?? vm.defaultEffort,
      };
      // Fields from both list formats: OpenAI (object, created, owned_by) and Anthropic
      // (type, display_name, created_at), so either SDK can read the list.
      const entry = (id: string, displayName: string, openmesh: Record<string, unknown>) => ({
        id,
        object: "model",
        created: MODELS_CREATED,
        owned_by: "openmesh",
        type: "model",
        display_name: displayName,
        created_at: MODELS_CREATED_AT,
        openmesh,
      });
      entries.push(entry(vm.id, meta.name, meta));
      if (config.server.exposeEffortVariants && vm.kind === "chat") {
        for (const effort of EFFORTS) {
          entries.push(
            entry(`${vm.id}:${effort}`, `${meta.name} (${t(`effort.${effort}.label`)})`, { ...meta, effort }),
          );
        }
      }
    }
    return entries;
  };

  app.get("/v1/models", (c) => {
    const data = modelEntries();
    return c.json({
      object: "list",
      data,
      // Anthropic pagination fields; the whole list always fits in one page.
      has_more: false,
      first_id: data[0]?.id ?? null,
      last_id: data.at(-1)?.id ?? null,
    });
  });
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

  registerInspectorRoutes(app, {
    router,
    ...(options.media && { media: options.media }),
    hub: options.hub ?? new InspectorHub(),
    logger,
    version: options.version ?? "0.0.0",
    now,
    startedAt,
    ...(options.pro ? { pro: options.pro } : {}),
    ...(options.statusIntervalMs !== undefined ? { statusIntervalMs: options.statusIntervalMs } : {}),
  });

  const { media } = options;
  if (media) {
    app.post("/v1/media/jobs", async (c) => {
      const body = await c.req.json().catch(() => undefined);
      if (body === undefined)
        return c.json(
          errorBody("server.error.invalidJson", {}, "invalid_request_error", "invalid_json"),
          400,
        );
      const result = await media.create(body);
      return c.json(result.body, result.status);
    });
    app.get("/v1/media/jobs/:id", async (c) => {
      const result = await media.get(c.req.param("id"));
      return c.json(result.body, result.status);
    });
  }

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
    const field = verifiedRequests.has(c.req.raw) ? undefined : invalidArguments(raw, "chat");
    if (field)
      return c.json(
        errorBody(
          "server.error.invalidBody",
          { path: field },
          "invalid_request_error",
          "invalid_arguments",
          field,
        ),
        400,
      );
    const body = parsed.data;
    const modelId = resolveRequestedModel(body.model, config.server.modelAliases, options.boundModel);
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

    let route: Awaited<ReturnType<typeof beginRoute>>;
    try {
      route = await beginRoute(router, c, {
        virtualModel: virtual.id,
        modelName: modelId.responseName,
        request: toRouteRequest(body, options.boundModel !== undefined),
        effort: effort.effort,
      });
    } catch (err) {
      if (err instanceof RouterError) {
        const res = routerErrorResponse(err);
        if (res.retryAfterMs !== undefined)
          c.header("retry-after", String(Math.max(1, Math.ceil(res.retryAfterMs / 1000))));
        return c.json(res.body, res.status as 400);
      }
      throw err;
    }
    const { events, start, requestId, abort, release } = route;
    const ctx: ChunkContext = {
      id: `chatcmpl-${requestId}`,
      created: Math.floor(now() / 1000),
      model: modelId.responseName,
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
        release();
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
              release();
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
          release();
        }
      },
      async cancel() {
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

  registerMessagesRoutes(app, {
    ...(options.boundModel !== undefined && { boundModel: options.boundModel }),
    router,
    logger,
    ...(options.pingIntervalMs !== undefined ? { pingIntervalMs: options.pingIntervalMs } : {}),
  });

  registerResponsesRoute(app, {
    router,
    logger,
    now,
    resolveModel: (raw) => resolveRequestedModel(raw, config.server.modelAliases, options.boundModel),
  });

  return app;
}
