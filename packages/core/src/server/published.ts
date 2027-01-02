import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { t } from "@openmesh/i18n";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { configSchema } from "../config/index.js";
import type { RouterHooks } from "../contracts/index.js";
import { IgnisAdapter } from "../providers/ignis/index.js";
import { CircuitBreaker } from "../resilience/index.js";
import { Router } from "../router/index.js";
import { createApp } from "./app.js";
import { CapacityError } from "./device-queue.js";
import { clientOrigin, createdFile, isSameComputer, type ModelTools, toolScopes } from "./model-tools.js";
import {
  directJob,
  formats,
  IdempotencyConflict,
  type MediaExecutor,
  PublicationJobs,
} from "./publication-jobs.js";
import { safeEqual } from "./routing.js";
import { listenApp } from "./start.js";
import { invalidArguments, verifiedRequests } from "./tool-contract.js";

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
  memoryMiB?: (id: string) => number | undefined;
  verify?: (id: string) => Promise<boolean>;
  /** Lets a chat model call the image and voice models of this computer. */
  modelTools?: ModelTools;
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
/** Ignis opens a model with at most this context when the user chose none (CONTEXTO_AUTO_TETO). */
const IGNIS_AUTO_CONTEXT = 32_768;

/** The real context of a loaded model. Before that, the most that Ignis will ask for. */
function contextOf(meta: NonNullable<Parameters<typeof modelEntry>[0]["ignis"]> | undefined): number | null {
  if (meta?.carregado && meta.contexto_carregado) return meta.contexto_carregado;
  if (meta?.contexto_possivel) return meta.contexto_possivel;
  if (!meta?.contexto_max) return null;
  return Math.min(meta.contexto_max, meta.contexto_pedido || IGNIS_AUTO_CONTEXT);
}
export function modelEntry(raw: {
  id?: string;
  ignis?: {
    nome?: string;
    visao?: boolean;
    video?: boolean;
    tipo?: string;
    embeddings?: boolean;
    carregado?: boolean;
    readiness?: { tools: boolean; reasoning_off: boolean; reasoning_on: boolean; fingerprint: string } | null;
    cache_kv?: string;
    contexto_carregado?: number;
    contexto_max?: number;
    contexto_pedido?: number | null;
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
      capabilities: [kind, ...(meta?.visao ? ["vision"] : []), ...(meta?.video ? ["video"] : [])],
      input_formats: meta?.visao ? ["text", "image", ...(meta.video ? ["video"] : [])] : io[kind][0],
      output_formats: io[kind][1],
      endpoints: paths[kind],
      state: meta?.readiness === null ? "pending" : meta?.carregado ? "loaded" : "available",
      ...(meta?.readiness !== undefined && {
        ready: !!meta.readiness,
        tools: !!meta.readiness?.tools,
        reasoning_modes: [
          ...(meta.readiness?.reasoning_off ? ["off"] : []),
          ...(meta.readiness?.reasoning_on ? ["on"] : []),
        ],
      }),
      limits: {
        context: contextOf(meta),
        license: meta?.licenca ?? null,
        commercial_use: meta?.uso_comercial ?? null,
      },
    },
  };
}

type EngineCall = (path: string, body?: object) => Promise<unknown>;
type Item = {
  id: string;
  nome?: string;
  arquivo?: string;
  uso_comercial?: string;
  embeddings?: boolean;
  encaixe?: string;
  existe?: boolean;
  carregado?: boolean;
  visao?: boolean;
  video?: boolean;
  memoria_placa_mb?: number;
  memoria_ram_mb?: number;
  velocidades?: { variante: string; geracao_tps: number }[];
};
type State = {
  pausado?: boolean;
  somente_uso_comercial?: boolean;
  modelos_carregados?: { id: string; motor: string }[];
};
type Engines = { ordem: string[]; forcado?: string };
export async function inspectIgnis(call: EngineCall) {
  const [data, backends, state] = (await Promise.all([
    call("/motor/modelos"),
    call("/motor/motores"),
    call("/motor/estado"),
  ])) as [{ instalados: Item[] }, Engines, State];
  return { installed: data.instalados, backends, state };
}

export async function verifyBackend(call: EngineCall, id: string, load = true) {
  const { forcado, ordem } = (await call("/motor/motores")) as Engines;
  if (forcado && !ordem.includes(forcado)) return false;
  const actual = async () =>
    (((await call("/motor/estado")) as State).modelos_carregados ?? []).find((m) => m.id === id)?.motor;
  if (load) {
    const result = (await call("/motor/carregar", { modelo: id })) as {
      readiness?: { fingerprint?: string };
    };
    if (!result.readiness?.fingerprint) return false;
  }
  const backend = await actual();
  return !!backend && (!forcado || backend === forcado);
}

type Raw = Parameters<typeof modelEntry>[0];
function reasonFor(
  m: Item | undefined,
  raw: Raw | undefined,
  check: Awaited<ReturnType<typeof inspectIgnis>> | undefined,
) {
  if (m?.existe === false) return "file_unavailable";
  if (m?.arquivo && !/\.gguf$/i.test(m.arquivo)) return "format_unsupported";
  if (!raw) return "file_unavailable";
  if (check?.state.pausado) return "engine_paused";
  if (check?.state.somente_uso_comercial && (m?.uso_comercial ?? raw.ignis?.uso_comercial) === "nao")
    return "license_restricted";
  if (!raw.ignis?.tipo && check) {
    if (!m) return "file_unavailable";
    if (m.encaixe === "nao-cabe" && !m.carregado) return "memory_limit";
    const { ordem, forcado } = check.backends;
    if (forcado && !ordem.includes(forcado)) return "accelerator_unavailable";
    if (!ordem.length) return "engine_unavailable";
  }
  return null;
}

export async function publicationInventory(
  config: PublicationConfig,
  origin: string,
  request: typeof fetch,
  signal: AbortSignal = new AbortController().signal,
  grant?: Grant,
) {
  const executors = config.executors ?? [];
  const visible = (id: string, external = false) =>
    !grant || grant.models.includes(id) || (!external && grant.allLocal === true);
  const [res, check] = await Promise.all([
    request(`${origin}/v1/models`, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) }),
    config.inspect?.(),
  ]);
  if (!res.ok) throw Error("catalog_unavailable");
  const { data } = (await res.json()) as { data: Raw[] };
  const inspected = new Map(check?.installed.map((m) => [m.id, m]));
  const catalog = new Map(data.map((m) => [m.id, m]));
  const local = [];
  const rows: {
    id: string;
    name: string;
    kind: string;
    state: string;
    reason: string | null;
    billing: string;
    price_micros: number | null;
    jobs: boolean;
    memoryMiB: number;
    device: string;
    backend?: string | null;
    license?: string | null;
    commercial_use?: string | null;
    profiles?: unknown;
    quality?: unknown;
  }[] = [];
  for (const id of new Set([...catalog.keys(), ...inspected.keys()])) {
    if (!id || !visible(id) || id.trim() !== id || ["default", "padrao"].includes(id)) continue;
    const raw = catalog.get(id),
      m = inspected.get(id);
    const entry =
      raw && modelEntry(m?.visao ? { ...raw, ignis: { ...raw.ignis, visao: true, video: !!m.video } } : raw);
    const memoryMiB = config.memoryMiB?.(id) ?? Math.max(m?.memoria_placa_mb ?? 0, m?.memoria_ram_mb ?? 0);
    const limit = config.jobs?.device("ignis").status.limitMiB;
    const reason =
      reasonFor(m, raw, check) ??
      (limit != null && memoryMiB > limit ? "memory_limit" : !entry ? "format_unsupported" : null);
    const backend = check?.state.modelos_carregados?.find((x) => x.id === id)?.motor ?? null;
    const profiles = m?.velocidades?.length
      ? m.velocidades.map(({ variante, geracao_tps }) => ({ backend: variante, generation_tps: geracao_tps }))
      : null;
    const quality = raw?.ignis?.cache_kv
      ? { kv_cache: raw.ignis.cache_kv, context: raw.ignis.contexto_carregado ?? null }
      : null;
    const state = reason ? "unavailable" : (entry?.openmesh.state ?? "available");
    rows.push({
      id,
      name: entry?.display_name ?? m?.nome ?? id,
      kind: entry?.openmesh.kind ?? (m?.embeddings ? "embedding" : "chat"),
      state,
      reason,
      billing: "free",
      price_micros: 0,
      jobs: false,
      device: "ignis",
      memoryMiB,
      backend,
      license: raw?.ignis?.licenca ?? null,
      commercial_use: m?.uso_comercial ?? raw?.ignis?.uso_comercial ?? null,
      profiles,
      quality,
    });
    if (!reason && entry)
      local.push({ ...entry, openmesh: { ...entry.openmesh, backend, profiles, quality } });
  }
  const media = [];
  const offered = executors.filter(
    (ex) => visible(ex.id, ex.external) && !catalog.has(ex.id) && !inspected.has(ex.id),
  );
  const live = await Promise.all(offered.map(async (ex) => ex.available?.().catch(() => false)));
  for (const [i, ex] of offered.entries()) {
    const limit = config.jobs?.device(ex.device).status.limitMiB;
    const reason =
      limit != null && ex.memoryMiB > limit
        ? "memory_limit"
        : live[i] === false
          ? (ex.unavailableReason ?? "dependency_unavailable")
          : null;
    const billing = ex.external ? "paid" : "free",
      price_micros = ex.external ? null : 0;
    rows.push({
      id: ex.id,
      name: ex.name,
      kind: ex.kind,
      state: reason ? "unavailable" : "available",
      reason,
      billing,
      price_micros,
      jobs: true,
      device: ex.device,
      memoryMiB: ex.memoryMiB,
    });
    if (reason) continue;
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
        billing,
        price_micros,
        state: "available",
        capabilities: [ex.kind, "jobs", "cancel"],
        input_formats: ["text", "image/png", "image/jpeg"],
        output_formats: [formats[ex.kind]],
        profiles: ex.resolution ? [{ resolution: ex.resolution }] : [],
        limits: {
          requires_image: !!ex.requiresImage,
          max_references: 1,
          max_reference_base64: 8000000,
          retention_seconds: 3600,
        },
        endpoints: ["/v1/media/jobs", "/v1/media/jobs/{id}", "/v1/media/jobs/{id}/result"],
      },
    });
  }
  return { rows, entries: [...local, ...media] };
}

/** Even an open time of 0 would let only one request through at a time after a failure. */
class NeverPaused extends CircuitBreaker {
  override recordFailure(): void {}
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
      // The engine of this computer is the only candidate and can take minutes to read a long prompt:
      // giving up early only starts the same work again, and pausing it leaves no model at all.
      firstChunkTimeoutMs: 600_000,
      breaker: new NeverPaused(),
      ...(hooks && { hooks }),
    });
    const app = createApp({ router, boundModel: model });
    if (chats.size >= 128) chats.clear();
    chats.set(model, app);
    return app;
  };
  const app = new Hono<{ Variables: { grant: Grant; owner: string } }>();
  const { modelTools } = publication;
  if (modelTools)
    app.get("/v1/media/files/:name", async (c) => {
      const file = await createdFile(modelTools.folder, c.req.param("name"));
      return file ?? c.json(missing, 404);
    });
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
  const inventory = (grant: Grant, signal: AbortSignal, media = executors) =>
    publicationInventory({ ...publication, executors: media }, engine.origin, fetchEngine, signal, grant);
  const catalog = async (grant: Grant, signal: AbortSignal) => (await inventory(grant, signal)).entries;
  app.onError((e, c) =>
    e instanceof IdempotencyConflict
      ? c.json(
          {
            error: {
              code: "idempotency_conflict",
              message: t("server.error.invalidBody", { path: "Idempotency-Key" }),
            },
          },
          409,
        )
      : e instanceof CapacityError
        ? c.json(
            {
              error: {
                code: e.message,
                message: t(
                  e.message === "queue_full" ? "server.error.queueFull" : "server.error.memoryLimit",
                ),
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
    if (!executor || !allowed(c.get("grant"), executor.id, executor.external)) return c.json(missing, 404);
    const key = c.req.header("idempotency-key");
    if (key !== undefined && !/^[!-~]{1,128}$/.test(key))
      return c.json({ error: { code: "invalid_request_error", param: "Idempotency-Key" } }, 400);
    const previous = jobs.recall(c.get("owner"), input, key);
    if (previous) return c.json(previous, 202);
    const { entries, rows } = await inventory(c.get("grant"), c.req.raw.signal, [executor]);
    const row = rows.find((m) => m.id === executor.id && m.jobs);
    if (row?.reason === "memory_limit") throw new CapacityError("memory_limit");
    if (row?.reason)
      return c.json({ error: { code: row.reason, message: t("ui.publish.engineError") } }, 503);
    if (!entries.some((m) => m.id === input.model && m.openmesh.origin === "adapter"))
      return c.json(missing, 404);
    if (executor.requiresImage && !input.inputs?.length)
      return c.json(
        { error: { code: "image_required", message: t("server.error.invalidBody", { path: "inputs" }) } },
        400,
      );
    if (!publication.grants.includes(c.get("grant"))) return c.json(missing, 404);
    return c.json(jobs.create(c.get("owner"), executor, input, key), 202);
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
    let mode: unknown;
    let wantsTool = false;
    let body: FormData | string;
    try {
      if (paths.transcription.includes(path)) {
        const form = await c.req.formData();
        model = form.getAll("model").length === 1 ? form.get("model") : undefined;
        body = form;
      } else {
        const json = await c.req.json();
        model = json?.model;
        if (paths.chat.includes(path)) {
          const field = invalidArguments(
            json,
            path.endsWith("/responses") ? "responses" : path.endsWith("/messages") ? "messages" : "chat",
          );
          if (field)
            return c.json(
              {
                error: {
                  type: "invalid_request_error",
                  param: field,
                  message: t("server.error.invalidBody", { path: field }),
                },
              },
              400,
            );
          mode =
            c.req.header("x-openmesh-effort") ??
            json?.reasoning_effort ??
            json?.reasoning?.effort ??
            json?.output_config?.effort ??
            json?.thinking?.type;
          if (["disabled", "none", "instant"].includes(String(mode))) mode = "off";
          if (["enabled", "adaptive"].includes(String(mode))) mode = "on";
          wantsTool = !!json?.tools?.length && json?.tool_choice !== "none";
        }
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
    // Inference never waits for media workers. A closed or busy one takes its whole health timeout.
    const { rows, entries } = await inventory(grant, c.req.raw.signal, []);
    const row = rows.find((m) => m.id === model);
    if (row?.reason === "memory_limit") throw new CapacityError("memory_limit");
    if (row?.reason && row.reason !== "file_unavailable")
      return c.json({ error: { code: row.reason, message: t("ui.publish.engineError") } }, 503);
    const entry = entries.find((m) => m.id === model && m.openmesh.origin === "ignis");
    if (!entry?.openmesh.endpoints.includes(path)) return c.json(missing, 404);
    const init = {
      method: "POST",
      body,
      signal: c.req.raw.signal,
      ...(typeof body === "string" && { headers: { "content-type": "application/json" } }),
    };
    return jobs.device("ignis").stream(c.req.raw.signal, row?.memoryMiB ?? 0, async () => {
      if (!publication.grants.includes(grant)) return c.json(missing, 404);
      if (
        (entry.openmesh.kind === "chat" || entry.openmesh.kind === "embedding") &&
        publication.verify &&
        !(await publication.verify(model))
      )
        return c.json(
          { error: { code: "accelerator_unavailable", message: t("server.error.accelerator") } },
          503,
        );
      if (!publication.grants.includes(grant)) return c.json(missing, 404);
      const began = performance.now();
      if (entry.openmesh.kind === "chat") {
        const updated = publication.verify
          ? (await inventory(grant, c.req.raw.signal, [])).entries.find((m) => m.id === model)
          : entry;
        if (!updated || !("tools" in updated.openmesh) || updated.openmesh.ready !== true)
          return c.json({ error: { code: "profile_unverified" } }, 503);
        const capabilities = updated.openmesh;
        if (
          (mode !== undefined && !capabilities.reasoning_modes?.includes(String(mode))) ||
          (wantsTool && capabilities.tools === false)
        ) {
          const param = wantsTool && capabilities.tools === false ? "tools" : "reasoning_effort";
          return c.json(
            {
              error: {
                type: "invalid_request_error",
                param,
                code: "unsupported_mode",
                accepted_modes: capabilities.reasoning_modes,
                message: t("server.error.invalidBody", { path: param }),
              },
            },
            400,
          );
        }
        if (!publication.grants.includes(grant)) return c.json(missing, 404);
        const headers = new Headers(init.headers);
        if (mode === "on" && typeof body === "string" && !path.endsWith("messages")) {
          const wire = JSON.parse(body);
          if (path.endsWith("responses")) wire.reasoning = { ...wire.reasoning, effort: "on" };
          else wire.reasoning_effort = "on";
          init.body = JSON.stringify(wire);
        }
        if (mode === "off" || mode === "on")
          headers.set("x-openmesh-effort", mode === "off" ? "instant" : "balanced");
        const request = new Request("http://localhost" + path, { ...init, headers });
        verifiedRequests.set(
          request,
          JSON.stringify([
            c.get("owner"),
            model,
            c.req.header("x-session-id"),
            c.req.header("idempotency-key") ?? c.req.header("x-request-id") ?? crypto.randomUUID(),
          ]),
        );
        if (modelTools && capabilities.tools)
          toolScopes.set(request, {
            ...modelTools,
            base: clientOrigin(c),
            owner: c.get("owner"),
            local: isSameComputer(c),
            allowed: (id) => allowed(grant, id),
          });
        const response = await chatApp(model).fetch(request);
        if (mode) response.headers.set("x-openmesh-reasoning", String(mode));
        return response;
      }
      const send = entry.openmesh.kind === "image" && modelTools ? modelTools.engine : fetchEngine;
      const response = await send(engine.origin + path, init);
      return new Response(response.body, {
        status: response.status,
        headers: {
          "server-timing": `ignis;dur=${(performance.now() - began).toFixed(1)}`,
          "content-type": response.headers.get("content-type") ?? "application/octet-stream",
        },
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
