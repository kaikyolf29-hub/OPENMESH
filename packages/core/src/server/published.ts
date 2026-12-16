import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { t } from "@openmesh/i18n";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { configSchema } from "../config/index.js";
import type { RouterHooks } from "../contracts/index.js";
import { IgnisAdapter } from "../providers/ignis/index.js";
import { Router } from "../router/index.js";
import { createApp } from "./app.js";
import { CapacityError } from "./device-queue.js";
import { directJob, formats, type MediaExecutor, PublicationJobs } from "./publication-jobs.js";
import { safeEqual } from "./routing.js";
import { listenApp } from "./start.js";

export type Grant = { key?: string; digest?: string; models: string[]; allLocal?: boolean };
export function keyDigest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
export interface PublicationConfig {
  host: string;
  port: number;
  grants: Grant[];
  executors?: MediaExecutor[];
  jobs?: PublicationJobs;
  inspect?: () => ReturnType<typeof inspectIgnis>;
  memoryMiB?: (id: string) => number;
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

const io = {
  chat: [["text"], ["text", "tool_calls"]],
  embedding: [["text"], ["vector"]],
  image: [["text"], ["image"]],
  speech: [["text"], ["audio"]],
  transcription: [["audio"], ["text"]],
};
export function modelEntry(raw: {
  id?: string;
  ignis?: {
    nome?: string;
    visao?: boolean;
    tipo?: string;
    embeddings?: boolean;
    carregado?: boolean;
    contexto_max?: number;
    contexto_possivel?: number;
    disponivel?: boolean;
    encaixe?: string;
    licenca?: string;
    uso_comercial?: string;
  };
}) {
  if (
    !raw ||
    typeof raw.id !== "string" ||
    !raw.id.trim() ||
    raw.id !== raw.id.trim() ||
    ["default", "padrao"].includes(raw.id)
  )
    return;
  const meta = raw.ignis;
  if (meta?.disponivel === false || meta?.encaixe === "nao-cabe" || meta?.contexto_possivel === 0) return;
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
    display_name: meta?.nome ?? raw.id,
    openmesh: {
      kind,
      name: meta?.nome ?? raw.id,
      origin: "ignis",
      processing: "local",
      billing: "free",
      price_micros: 0,
      capabilities: [kind, ...(meta?.visao ? ["vision"] : [])],
      input_formats: meta?.visao ? ["text", "image"] : io[kind][0],
      output_formats: io[kind][1],
      endpoints: paths[kind],
      state: meta?.carregado ? "loaded" : "available",
      limits: {
        context: meta?.contexto_possivel ?? meta?.contexto_max ?? null,
        license: meta?.licenca ?? null,
        commercial_use: meta?.uso_comercial ?? null,
      },
    },
  };
}

export async function inspectIgnis(call: (path: string) => Promise<unknown>) {
  type Item = {
    id: string;
    encaixe?: string;
    existe?: boolean;
    carregado?: boolean;
    visao?: boolean;
    memoria_placa_mb?: number;
    memoria_ram_mb?: number;
  };
  const [data, backends] = (await Promise.all([call("/motor/modelos"), call("/motor/motores")])) as [
    { instalados: Item[] },
    { ordem: string[]; forcado?: string },
  ];
  return data.instalados.map((m) => {
    const reason =
      m.existe === false
        ? "file_unavailable"
        : m.encaixe === "nao-cabe" && !m.carregado
          ? "memory_limit"
          : backends.forcado && !backends.ordem.includes(backends.forcado)
            ? "accelerator_unavailable"
            : !backends.ordem.length
              ? "engine_unavailable"
              : null;
    return { ...m, state: reason ? "unavailable" : m.carregado ? "loaded" : "available", reason };
  });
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
  const jobs = publication.jobs ?? new PublicationJobs();
  const executors = publication.executors ?? [];
  const allowed = (grant: Grant, id: string, external = false) =>
    grant.models.includes(id) || (!external && grant.allLocal === true);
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
    if (chats.size >= 128) chats.clear();
    chats.set(model, app);
    return app;
  };
  const app = new Hono<{ Variables: { grant: Grant; owner: string } }>();
  app.use("*", async (c, next) => {
    c.header("cache-control", "private, no-store");
    const keys = [
      c.req
        .header("authorization")
        ?.replace(/^Bearer\s+/i, "")
        .trim(),
      c.req.header("x-api-key")?.trim(),
    ]
      .filter((k): k is string => !!k)
      .map(keyDigest);
    const matches = publication.grants.filter((g) =>
      keys.some((k) => safeEqual(k, g.key ? keyDigest(g.key) : (g.digest ?? ""))),
    );
    const grant = matches[0];
    if (!grant || matches.length !== 1)
      return c.json({ error: { code: "invalid_api_key", message: t("server.error.unauthorized") } }, 401);
    c.set("grant", grant);
    c.set("owner", grant.key ? keyDigest(grant.key) : (grant.digest ?? ""));
    return next();
  });
  const catalog = async (grant: Grant, signal: AbortSignal) => {
    const res = await fetchEngine(`${engine.origin}/v1/models`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!res.ok) throw Error("catalog_unavailable");
    const { data } = (await res.json()) as { data: Parameters<typeof modelEntry>[0][] };
    const inspected = new Map(((await publication.inspect?.()) ?? []).map((m) => [m.id, m]));
    const local = data
      .map((raw) => {
        const info = inspected.get(raw.id ?? "");
        if (info?.reason) return undefined;
        return modelEntry(info?.visao ? { ...raw, ignis: { ...raw.ignis, visao: true } } : raw);
      })
      .filter((m): m is NonNullable<typeof m> => !!m && allowed(grant, m.id));
    const media = [];
    for (const ex of executors) {
      if (
        !allowed(grant, ex.id, ex.external) ||
        data.some((d) => d.id === ex.id) ||
        (await ex.available?.()) === false
      )
        continue;
      media.push({
        id: ex.id,
        object: "model",
        created: 0,
        owned_by: "openmesh",
        display_name: ex.name,
        openmesh: {
          name: ex.name,
          kind: ex.kind,
          origin: "adapter",
          processing: ex.external ? "external" : "local",
          billing: ex.external ? "paid" : "free",
          price_micros: ex.external ? null : 0,
          capabilities: [ex.kind, "jobs", "cancel"],
          input_formats: ["text", "image/png", "image/jpeg"],
          output_formats: [formats[ex.kind]],
          limits: { requires_image: !!ex.requiresImage },
          endpoints: ["/v1/media/jobs", "/v1/media/jobs/{id}", "/v1/media/jobs/{id}/result"],
        },
      });
    }
    return [...local, ...media];
  };
  app.onError((e, c) =>
    e instanceof CapacityError
      ? c.json(
          {
            error: {
              code: e.message,
              message: t(e.message === "queue_full" ? "server.error.queueFull" : "server.error.memoryLimit"),
            },
          },
          e.message === "queue_full" ? 429 : 503,
        )
      : c.json({ error: { code: "engine_unavailable", message: t("ui.publish.engineError") } }, 503),
  );
  app.get("/v1/models", async (c) =>
    c.json({ object: "list", data: await catalog(c.get("grant"), c.req.raw.signal) }),
  );
  app.get("/v1/models/:id", async (c) => {
    const models = await catalog(c.get("grant"), c.req.raw.signal);
    const match = models.find((m) => m.id === c.req.param("id"));
    return match
      ? c.json(match)
      : c.json({ error: { code: "model_not_found", message: t("ui.publish.modelError") } }, 404);
  });
  const missing = { error: { code: "model_not_found", message: t("ui.publish.modelError") } };
  app.post("/v1/media/jobs", bodyLimit({ maxSize: 9_000_000 }), async (c) => {
    const parsed = directJob.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        { error: { code: "invalid_body", message: t("server.error.invalidBody", { path: "body" }) } },
        400,
      );
    const input = parsed.data;
    const executor = executors.find((e) => e.id === input.model && e.kind === input.kind);
    if (
      !executor ||
      !(await catalog(c.get("grant"), c.req.raw.signal)).some(
        (m) => m.id === input.model && m.openmesh.origin === "adapter",
      )
    )
      return c.json(missing, 404);
    if (executor.requiresImage && !input.inputs?.length)
      return c.json(
        { error: { code: "image_required", message: t("server.error.invalidBody", { path: "inputs" }) } },
        400,
      );
    if (!publication.grants.includes(c.get("grant"))) return c.json(missing, 404);
    return c.json(jobs.create(c.get("owner"), executor, input), 202);
  });
  app.on(["GET", "DELETE"], ["/v1/media/jobs/:id", "/v1/media/jobs/:id/result"], (c) => {
    const job = jobs.find(c.req.param("id") ?? "", c.get("owner"), (id) =>
      executors.some((ex) => ex.id === id && allowed(c.get("grant"), id, ex.external)),
    );
    if (!job) return c.json(missing, 404);
    if (c.req.path.endsWith("/result")) {
      if (c.req.method !== "GET" || !job.output) return c.json(missing, 404);
      return new Response(new Uint8Array(job.output), {
        headers: {
          "content-type": formats[job.kind],
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    return c.json(c.req.method === "DELETE" ? jobs.cancel(job) : jobs.view(job));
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
    const grant = c.get("grant");
    if (typeof model !== "string" || !allowed(grant, model)) return c.json(missing, 404);
    const entry = (await catalog(grant, c.req.raw.signal)).find(
      (m) => m.id === model && m.openmesh.origin === "ignis",
    );
    if (!entry?.openmesh.endpoints.includes(path)) return c.json(missing, 404);
    const init = {
      method: "POST",
      body,
      signal: c.req.raw.signal,
      ...(typeof body === "string" && { headers: { "content-type": "application/json" } }),
    };
    return jobs.device("ignis").stream(c.req.raw.signal, publication.memoryMiB?.(model) ?? 0, async () => {
      if (!publication.grants.includes(grant)) return c.json(missing, 404);
      if (entry.openmesh.kind === "chat") return chatApp(model).request(path, init);
      const response = await fetchEngine(engine.origin + path, init);
      return new Response(response.body, {
        status: response.status,
        headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" },
      });
    });
  });
  const server = await listenApp(app, publication.host, publication.port);
  return {
    ...server,
    close: () => {
      jobs.remove();
      return server.close();
    },
  };
}
