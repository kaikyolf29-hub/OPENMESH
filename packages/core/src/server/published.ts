import { isIPv4 } from "node:net";
import { t } from "@openmesh/i18n";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { configSchema } from "../config/index.js";
import type { RouterHooks } from "../contracts/index.js";
import { IgnisAdapter } from "../providers/ignis/index.js";
import { Router } from "../router/index.js";
import { createApp } from "./app.js";
import { hasValidKey } from "./routing.js";
import { listenApp } from "./start.js";

export interface PublicationConfig {
  host: string;
  port: number;
  grants: { key: string; models: string[] }[];
}

/** Explicit private interface only (including Tailscale's shared-address range). */
export function publicationHostAllowed(host: string): boolean {
  if (host === "127.0.0.1") return true;
  if (!isIPv4(host)) return false;
  const [a, b = 0] = host.split(".").map(Number);
  return (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

const paths = {
  chat: ["/v1/chat/completions", "/v1/messages", "/v1/messages/count_tokens", "/v1/responses"],
  embedding: ["/v1/embeddings"],
  image: ["/v1/images/generations"],
  speech: ["/v1/audio/speech"],
  transcription: ["/v1/audio/transcriptions", "/v1/audio/translations"],
} satisfies Record<string, string[]>;
type Kind = keyof typeof paths;

function modelEntry(raw: { id?: string; ignis?: { tipo?: string; embeddings?: boolean } }) {
  if (
    !raw ||
    typeof raw.id !== "string" ||
    !raw.id.trim() ||
    raw.id !== raw.id.trim() ||
    ["default", "padrao"].includes(raw.id)
  )
    return;
  const meta = raw.ignis;
  let kind: Kind;
  switch (meta?.tipo) {
    case "voz":
      kind = "speech";
      break;
    case "imagem":
      kind = "image";
      break;
    case "transcricao":
      kind = "transcription";
      break;
    case undefined:
      kind = meta?.embeddings ? "embedding" : "chat";
      break;
    default:
      return;
  }
  return {
    id: raw.id,
    object: "model",
    created: 0,
    owned_by: "ignis",
    openmesh: { kind, endpoints: paths[kind] },
  };
}

export async function startPublishedServer(
  publication: PublicationConfig,
  origin: string,
  fetchEngine: typeof fetch,
  hooks?: RouterHooks,
) {
  if (!publicationHostAllowed(publication.host))
    throw new Error("Expected a local or private network interface");
  const engine = new URL(origin);
  if (engine.protocol !== "http:" || engine.hostname !== "127.0.0.1" || !engine.port)
    throw new Error("Expected an embedded Ignis origin");
  const chats = new Map<string, Hono>();
  const chatApp = (model: string) => {
    const cached = chats.get(model);
    if (cached) return cached;
    const credential = {
      id: "published-ignis",
      provider: "ignis",
      tier: "local" as const,
      baseUrl: `${engine.origin}/v1`,
    };
    const config = configSchema.parse({
      credentials: [credential],
      profiles: {
        "mesh-go": { mode: "direct", lockedModel: { credential: credential.id, model } },
      },
    });
    const router = new Router({
      config,
      credentials: new Map([[credential.id, credential]]),
      adapters: new Map([["ignis", new IgnisAdapter({ fetch: fetchEngine })]]),
      ...(hooks && { hooks }),
    });
    const app = createApp({ router, boundModel: model });
    chats.set(model, app);
    return app;
  };
  const app = new Hono<{ Variables: { models: string[] } }>();
  app.use("*", async (c, next) => {
    const grant = publication.grants.find(({ key }) => key && hasValidKey(c, key));
    if (!grant)
      return c.json({ error: { code: "invalid_api_key", message: t("server.error.unauthorized") } }, 401);
    c.set("models", grant.models);
    return next();
  });
  const catalog = async (ids: string[], signal: AbortSignal) => {
    const res = await fetchEngine(`${engine.origin}/v1/models`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!res.ok) throw new Error("catalog_unavailable");
    const { data } = (await res.json()) as { data: Parameters<typeof modelEntry>[0][] };
    return data.map(modelEntry).filter((m): m is NonNullable<typeof m> => !!m && ids.includes(m.id));
  };
  app.onError((_e, c) =>
    c.json({ error: { code: "engine_unavailable", message: t("ui.publish.engineError") } }, 503),
  );
  app.get("/v1/models", async (c) =>
    c.json({ object: "list", data: await catalog(c.get("models"), c.req.raw.signal) }),
  );
  app.get("/v1/models/:id", async (c) => {
    const models = await catalog(c.get("models"), c.req.raw.signal);
    const match = models.find((m) => m.id === c.req.param("id"));
    return match
      ? c.json(match)
      : c.json({ error: { code: "model_not_found", message: t("ui.publish.modelError") } }, 404);
  });
  // Inference only. Never proxy arbitrary paths, upstream credentials, cookies, or query parameters.
  app.on("POST", Object.values(paths).flat(), bodyLimit({ maxSize: 64 * 1024 * 1024 }), async (c) => {
    const path = c.req.path;
    let model: unknown;
    let body: FormData | string;
    try {
      if (paths.transcription.includes(path)) {
        const form = await c.req.formData();
        model = form.getAll("model").length === 1 ? form.get("model") : undefined;
        body = form;
      } else {
        const json = await c.req.json();
        model = json?.model;
        body = JSON.stringify(json);
      }
    } catch {
      return c.json(
        { error: { code: "invalid_body", message: t("server.error.invalidBody", { path: "body" }) } },
        400,
      );
    }
    if (typeof model !== "string" || !c.get("models").includes(model))
      return c.json({ error: { code: "model_not_found", message: t("ui.publish.modelError") } }, 404);
    const [entry] = await catalog([model], c.req.raw.signal);
    if (!entry?.openmesh.endpoints.includes(path))
      return c.json({ error: { code: "model_not_found", message: t("ui.publish.modelError") } }, 404);
    const init = {
      method: "POST",
      body,
      signal: c.req.raw.signal,
      ...(typeof body === "string" && { headers: { "content-type": "application/json" } }),
    };
    if (entry.openmesh.kind === "chat") return chatApp(model).request(path, init);
    const response = await fetchEngine(engine.origin + path, init);
    return new Response(response.body, {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" },
    });
  });
  return listenApp(app, publication.host, publication.port);
}
