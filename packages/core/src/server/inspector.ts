/**
 * Inspector API (docs/INSPECTOR_API.md): `/openmesh/*` routes for the dashboard and the CLI.
 * Status, the provider catalog and live request events come from the Core; history, budgets and
 * the license come from the Pro package through `ProInspector`.
 */
import { type MessageKey, type MessageParams, t } from "@openmesh/i18n";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  type InspectorEvent,
  type InspectorStatus,
  type ProApiError,
  type ProInspector,
  VIRTUAL_MODEL_IDS,
} from "../contracts/index.js";
import type { Logger } from "../logging/index.js";
import { providerCatalog } from "../providers/catalog.js";
import type { Router } from "../router/index.js";
import { canonicalVirtualModelId } from "../virtual-models/index.js";
import type { MediaJobs } from "./media.js";

type Listener = (event: InspectorEvent) => void;

/** Fan-out of live events to every open `/openmesh/events` stream. */
export class InspectorHub {
  private readonly listeners = new Set<Listener>();

  publish(event: InspectorEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // One broken stream must not stop the others.
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get size(): number {
    return this.listeners.size;
  }
}

/** Thrown by Pro calls; the API answers with its status and code. */
export function isProApiError(err: unknown): err is ProApiError {
  if (typeof err !== "object" || err === null) return false;
  const e = err as Partial<ProApiError>;
  return typeof e.status === "number" && typeof e.code === "string" && typeof e.messageKey === "string";
}

export interface InspectorRouteOptions {
  router: Router;
  media?: MediaJobs;
  hub: InspectorHub;
  pro?: ProInspector;
  logger: Logger;
  version: string;
  now: () => number;
  startedAt: number;
  /** Gap between health checks on an open event stream. Default 2 s. */
  statusIntervalMs?: number;
  /** Gap between `: ping` comments. Default 15 s. */
  pingIntervalMs?: number;
}

function errorJson(
  key: MessageKey,
  params: MessageParams,
  type: string,
  code: string,
  param: string | null = null,
) {
  return { error: { message: t(key, params), type, param, code } };
}

const epoch = z.coerce.number().int().min(0);
const virtualModel = z
  .string()
  .transform((v) => canonicalVirtualModelId(v) ?? v)
  .pipe(z.enum(VIRTUAL_MODEL_IDS));

const usageQuerySchema = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  from: epoch.optional(),
  to: epoch.optional(),
  virtualModel: virtualModel.optional(),
  provider: z.string().min(1).max(100).optional(),
  status: z.enum(["ok", "failed", "blocked", "cancelled"]).optional(),
});

const summaryQuerySchema = z.object({
  groupBy: z.enum(["day", "month", "provider", "virtual_model"]),
  from: epoch.optional(),
  to: epoch.optional(),
  tzOffsetMinutes: z.coerce.number().int().min(-720).max(840).optional(),
});

/** Drops undefined keys so the result fits `exactOptionalPropertyTypes`. */
function defined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}

/** Only what makes a provider's health card change, not every latency sample. */
function healthSignature(status: InspectorStatus): string {
  return JSON.stringify(status.providers.map((p) => [p.id, p.health, p.circuit.state, p.quotaExhausted]));
}

export function registerInspectorRoutes(app: Hono, options: InspectorRouteOptions): void {
  const { router, hub, pro, logger, now } = options;

  const status = (): InspectorStatus => ({
    name: "OpenMesh",
    version: options.version,
    uptimeMs: now() - options.startedAt,
    pro: pro?.isActive() ?? false,
    privacy: { noTraining: router.config.privacy.noTraining },
    providers: router.status(),
  });

  /** Runs a Pro call and maps its errors; 404 `pro_unavailable` when the server has no Pro. */
  const withPro = async (c: Context, run: (p: ProInspector) => Promise<unknown>): Promise<Response> => {
    if (!pro) {
      return c.json(errorJson("pro.error.unavailable", {}, "not_found_error", "pro_unavailable"), 404);
    }
    try {
      return c.json(await run(pro));
    } catch (err) {
      if (isProApiError(err)) {
        const type = err.status === 402 ? "insufficient_quota" : "invalid_request_error";
        return c.json(errorJson(err.messageKey as MessageKey, err.params ?? {}, type, err.code), err.status);
      }
      throw err;
    }
  };

  const invalidQuery = (c: Context, issue: z.core.$ZodIssue | undefined): Response => {
    const param = issue?.path.join(".") || "query";
    return c.json(
      errorJson("server.error.invalidQuery", { param }, "invalid_request_error", "invalid_query", param),
      400,
    );
  };

  app.get("/openmesh/status", (c) => c.json(status()));

  app.get("/openmesh/providers", (c) => c.json({ data: providerCatalog() }));

  app.get("/openmesh/providers/models", async (c) => {
    const parsed = z.object({ id: z.string().min(1).max(120) }).safeParse(c.req.query());
    if (!parsed.success) return invalidQuery(c, parsed.error.issues[0]);
    const { id } = parsed.data;
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(12_000)]);
    try {
      const models =
        (await router.providerModels(id, signal)) ?? (await options.media?.providerModels(id, signal));
      if (models === undefined)
        return c.json(
          errorJson("config.unknownCredential", { id }, "not_found_error", "unknown_provider"),
          404,
        );
      return c.json({
        data: [...new Set(models.filter((model) => typeof model === "string" && model.trim()))],
      });
    } catch {
      // Upstream error bodies may include the API key, URL or account details.
      return c.json(
        errorJson("ui.provider.catalogError", {}, "api_error", "provider_catalog_unavailable"),
        502,
      );
    }
  });

  app.get("/openmesh/usage", async (c) => {
    const parsed = usageQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return invalidQuery(c, parsed.error.issues[0]);
    return withPro(c, (p) => p.usage(defined(parsed.data)));
  });

  app.get("/openmesh/usage/summary", async (c) => {
    const parsed = summaryQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return invalidQuery(c, parsed.error.issues[0]);
    return withPro(c, (p) => p.summary(defined(parsed.data)));
  });

  app.get("/openmesh/budgets", (c) => withPro(c, async (p) => ({ data: await p.budgets() })));

  app.put("/openmesh/budgets", async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as { data?: unknown } | undefined;
    if (!body || !Array.isArray(body.data)) {
      return c.json(
        errorJson(
          "server.error.invalidBody",
          { path: "data" },
          "invalid_request_error",
          "invalid_body",
          "data",
        ),
        400,
      );
    }
    const rules = body.data;
    return withPro(c, async (p) => ({ data: await p.setBudgets(rules) }));
  });

  app.get("/openmesh/license", (c) => withPro(c, (p) => p.license()));

  app.post("/openmesh/license", async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as { key?: unknown } | undefined;
    const key = typeof body?.key === "string" ? body.key.trim() : "";
    if (!key || key.length > 4096) {
      return c.json(
        errorJson(
          "server.error.invalidBody",
          { path: "key" },
          "invalid_request_error",
          "invalid_body",
          "key",
        ),
        400,
      );
    }
    return withPro(c, (p) => p.activateLicense(key));
  });

  app.get("/openmesh/events", (c) => {
    const encoder = new TextEncoder();
    let cleanup = (): void => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (text: string): void => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };
        const send = (event: InspectorEvent): void =>
          write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        let signature = "";
        const sendStatusIfChanged = (force = false): void => {
          const current = status();
          const next = healthSignature(current);
          if (!force && next === signature) return;
          signature = next;
          send({ type: "status", status: current });
        };
        sendStatusIfChanged(true);
        const unsubscribe = hub.subscribe(send);
        const statusTimer = setInterval(() => sendStatusIfChanged(), options.statusIntervalMs ?? 2000);
        const pingTimer = setInterval(() => write(": ping\n\n"), options.pingIntervalMs ?? 15_000);
        cleanup = () => {
          unsubscribe();
          clearInterval(statusTimer);
          clearInterval(pingTimer);
        };
        c.req.raw.signal.addEventListener("abort", () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        });
        logger.debug("inspector stream opened", { listeners: hub.size });
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  });
}
