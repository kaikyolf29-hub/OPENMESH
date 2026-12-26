import { t } from "@openmesh/i18n";
import type { Hono } from "hono";
import { resolveEffort } from "../effort/index.js";
import type { Logger } from "../logging/index.js";
import { type Router, RouterError } from "../router/index.js";
import { getVirtualModel, VIRTUAL_MODELS } from "../virtual-models/index.js";
import { errorBody, routerErrorResponse } from "./openai-errors.js";
import { responsesBody, responsesRequest } from "./responses-input.js";
import { ResponsesOutput } from "./responses-output.js";
import { beginRoute, type RequestedModel, type StartedRoute } from "./routing.js";
import { invalidArguments, verifiedRequests } from "./tool-contract.js";

interface ResponsesOptions {
  router: Router;
  logger: Logger;
  now: () => number;
  resolveModel: (raw: string) => RequestedModel | undefined;
}

export function registerResponsesRoute(
  app: Hono,
  { router, logger, now, resolveModel }: ResponsesOptions,
): void {
  app.post("/v1/responses", async (c) => {
    const raw: unknown = await c.req.json().catch(() => undefined);
    if (raw === undefined)
      return c.json(errorBody("server.error.invalidJson", {}, "invalid_request_error", "invalid_json"), 400);
    const parsed = responsesBody.safeParse(raw);
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.map(String).join(".") || "body";
      return c.json(
        errorBody("server.error.invalidBody", { path }, "invalid_request_error", "invalid_body", path),
        400,
      );
    }
    const field = verifiedRequests.has(c.req.raw) ? undefined : invalidArguments(raw, "responses");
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
    const model = resolveModel(body.model);
    if (!model)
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
    const virtual = getVirtualModel(model.id);
    if (virtual.kind !== "chat")
      return c.json(
        errorBody(
          "server.error.modelNotChat",
          { model: body.model },
          "invalid_request_error",
          "model_not_chat",
          "model",
        ),
        400,
      );
    const converted = responsesRequest(body);
    if (!converted)
      return c.json(
        errorBody(
          "server.error.invalidBody",
          { path: "tools" },
          "invalid_request_error",
          "invalid_body",
          "tools",
        ),
        400,
      );
    const effort = resolveEffort({
      header: c.req.header("x-openmesh-effort"),
      reasoningEffort: body.reasoning?.effort,
      modelSuffix: model.effort,
      profileDefault: router.config.profiles[virtual.id]?.defaultEffort ?? virtual.defaultEffort,
    }).effort;
    const fail = (err: RouterError) => {
      const failure = routerErrorResponse(err);
      if (failure.retryAfterMs !== undefined)
        c.header("retry-after", String(Math.max(1, Math.ceil(failure.retryAfterMs / 1000))));
      return c.json(failure.body, failure.status as 400);
    };
    let route: StartedRoute;
    try {
      route = await beginRoute(router, c, {
        virtualModel: virtual.id,
        modelName: model.responseName,
        request: converted.request,
        effort,
      });
    } catch (err) {
      if (err instanceof RouterError) return fail(err);
      throw err;
    }
    const { events, requestId, start, abort, release } = route;
    c.header("x-openmesh-request-id", requestId);
    c.header("x-openmesh-effort", effort);
    if (start) c.header("x-openmesh-intent", start.intent);
    if (start && router.config.server.exposeRealModelHeaders) {
      c.header("x-openmesh-provider", start.candidate.provider);
      c.header("x-openmesh-model", start.candidate.model);
    }
    const output = new ResponsesOutput(
      `resp_${requestId}`,
      Math.floor(now() / 1000),
      model.responseName,
      body,
      converted.names,
    );
    async function* replies() {
      try {
        yield output.event("response.created", { response: output.response("in_progress") });
        yield output.event("response.in_progress", { response: output.response("in_progress") });
        for await (const ev of events) {
          if (ev.type === "chunk") yield* output.push(ev.chunk);
          if (ev.type === "end" && ev.record.usage) output.usage = ev.record.usage;
        }
        yield* output.done();
      } finally {
        release();
      }
    }
    const reply = replies();
    if (!body.stream) {
      try {
        for await (const _ of reply) {
          /* The builder constructs the final envelope. */
        }
        return c.json(output.response(output.status));
      } catch (err) {
        if (err instanceof RouterError) return fail(err);
        throw err;
      }
    }
    const encoder = new TextEncoder();
    const encode = (event: { type: string }) =>
      encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await reply.next();
          if (cancelled) return;
          if (next.done) controller.close();
          else controller.enqueue(encode(next.value));
        } catch (err) {
          if (cancelled) return;
          const failure =
            err instanceof RouterError
              ? routerErrorResponse(err).body.error
              : { code: "server_error", message: t("server.error.internal") };
          if (!(err instanceof RouterError)) logger.error("Responses stream failed", { requestId, err });
          controller.enqueue(
            encode(
              output.event("response.failed", {
                response: output.response("failed", {
                  code: failure.code ?? "server_error",
                  message: failure.message,
                }),
              }),
            ),
          );
          controller.close();
        }
      },
      async cancel() {
        cancelled = true;
        abort.abort();
        release();
        await reply.return(undefined).catch(() => undefined);
        // Cancellation before the first provider event can occur during response.created.
        await events.return(undefined).catch(() => undefined);
      },
    });
    c.header("content-type", "text/event-stream; charset=utf-8");
    c.header("cache-control", "no-cache");
    c.header("x-accel-buffering", "no");
    return c.body(stream);
  });
}
