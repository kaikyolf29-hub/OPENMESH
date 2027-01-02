import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import {
  configSchema,
  type ExecutorConfig,
  executor,
  type Grant,
  inspectIgnis,
  keyDigest,
  type ModelTools,
  type PublicationConfig,
  PublicationJobs,
  patientFetch,
  publicationHostAllowed,
  publicationInventory,
  type RequestRecord,
  type RouterHooks,
  silentLogger,
  startPublishedServer,
  startServer,
  verifyBackend,
} from "@openmesh/core";
import { createPro, type Pro } from "@openmesh/pro-features";

type EmbeddedEngine = { origin: string; token: string };
type LicenseServer = { publicKey: string; serverUrl: string };
type SidecarInput = {
  config: unknown;
  env: Record<string, string>;
  embedded?: EmbeddedEngine;
  publication?: PublicationConfig;
  /** Folder for the Pro database (history, spending cap, license cache). */
  dataDir?: string;
  license?: LicenseServer;
};
type IgnisCatalog = { data?: { id?: string; ignis?: { carregado?: boolean; embeddings?: boolean } }[] };

export function embeddedFetch(engine: EmbeddedEngine, fetcher: typeof fetch = fetch): typeof fetch {
  const origin = new URL(engine.origin);
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !origin.port) {
    throw new Error("Invalid embedded engine origin");
  }
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin.origin) return fetcher(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("authorization", `Bearer ${engine.token}`);
    return fetcher(input, { ...init, headers, redirect: "error" });
  };
}

export async function startDesktopCore(input: SidecarInput, record: (value: RequestRecord) => void) {
  const config = configSchema.parse(input.config);
  if (!config.server.apiKeyEnv || !input.env[config.server.apiKeyEnv]) {
    throw new Error("Desktop Core requires local authentication");
  }
  const fetcher = input.embedded ? embeddedFetch(input.embedded) : undefined;
  if (input.dataDir && input.license) mkdirSync(input.dataDir, { recursive: true });
  const pro: Pro | undefined =
    input.dataDir && input.license
      ? await createPro({ dbPath: join(input.dataDir, "openmesh.db"), license: input.license })
      : undefined;
  const active = () => pro?.license.isActive() ?? false;
  const hooks: RouterHooks = {
    // Paid keys need the spending cap, which only runs with an active license.
    async beforeAttempt(ctx) {
      if (ctx.candidate.tier === "paid" && !active())
        return { block: { reasonKey: "ui.common.paidUnavailable" } };
      return pro?.hooks.beforeAttempt ? pro.hooks.beforeAttempt(ctx) : "proceed";
    },
    ...(pro?.hooks.onStreamFailure && { onStreamFailure: pro.hooks.onStreamFailure }),
    async afterRequest(value) {
      await pro?.hooks.afterRequest?.(value);
      await report(value);
    },
  };
  const report = async (value: RequestRecord) => {
    if (!input.embedded || !fetcher || value.finalProvider !== "ignis" || value.finalModel !== "default") {
      record(value);
      return;
    }
    const { finalModel: _, ...route } = value;
    const model = await fetcher(`${input.embedded.origin}/v1/models`, {
      signal: AbortSignal.timeout(650),
    })
      .then(async (response) => {
        if (!response.ok) return;
        const catalog = (await response.json()) as IgnisCatalog;
        return catalog.data?.find((item) => item.ignis?.carregado && !item.ignis.embeddings)?.id;
      })
      .catch(() => undefined);
    record({ ...route, ...(model && { finalModel: model }) });
  };
  let jobs: PublicationJobs | undefined;
  const modelTools: ModelTools | undefined =
    input.embedded && input.dataDir
      ? {
          engine: embeddedFetch(input.embedded, patientFetch),
          origin: input.embedded.origin,
          folder: join(input.dataDir, "..", "created"),
        }
      : undefined;
  try {
    const server = await startServer({
      config,
      env: input.env,
      host: "127.0.0.1",
      logger: silentLogger,
      ...(fetcher && { adapterOptions: { fetch: fetcher } }),
      ...(modelTools && {
        modelTools: {
          ...modelTools,
          // A published model may be using the card. Its requests already hold this queue.
          acquire: async (signal) =>
            (await jobs?.device("ignis").acquire(signal ?? new AbortController().signal)) ?? (() => {}),
        },
      }),
      ...(pro ? { pro: { ...pro, hooks } } : { hooks }),
    });
    let published: Awaited<ReturnType<typeof startPublishedServer>> | undefined;
    let inventory: () => ReturnType<typeof publicationInventory> = () => Promise.reject(Error("engine"));
    let replaceGrants: (grants: Grant[]) => Promise<boolean> = () => Promise.reject(Error("engine"));
    try {
      if (input.publication && input.embedded && fetcher) {
        const { origin } = input.embedded;
        const call = async (path: string, body?: object) => {
          const response = await fetcher(origin + path, {
            signal: AbortSignal.timeout(body ? 600_000 : 5000),
            ...(body && {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
          });
          if (!response.ok) throw Error("engine");
          return response.json();
        };
        const path = input.dataDir && join(input.dataDir, "..", "publication.json");
        const settings: {
          executors?: ExecutorConfig[];
          devices?: ConstructorParameters<typeof PublicationJobs>[0];
          modelMemoryMiB?: Record<string, number>;
        } = path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) : {};
        const executors = (settings.executors ?? []).map((e) => {
          if (e.keyEnv && !/^OPENMESH_EXECUTOR_[A-Z0-9_]+$/.test(e.keyEnv)) throw Error("config");
          const ex = executor(e, process.env);
          if (!ex.external) return ex;
          return {
            ...ex,
            unavailableReason: ex.unavailableReason ?? "license_restricted",
            available: async () => active() && !!(await ex.available?.()),
            async run(...args: Parameters<typeof ex.run>) {
              if (!active()) throw Error("license_restricted");
              return ex.run(...args);
            },
          };
        });
        if (new Set(executors.map((e) => e.id)).size !== executors.length) throw Error("config");
        const queue = new PublicationJobs(settings.devices);
        jobs = queue;
        const { host, port } = input.publication;
        const grants: Grant[] = [];
        const publication: PublicationConfig = {
          host,
          port,
          grants,
          executors,
          jobs: queue,
          ...(modelTools && { modelTools }),
          inspect: () => inspectIgnis(call),
          verify: (id) => verifyBackend(call, id),
          memoryMiB: (id) => settings.modelMemoryMiB?.[id],
        };
        inventory = () => publicationInventory(publication, origin, fetcher);
        replaceGrants = async (next) => {
          const updated = next.map((g) => {
            if (!g.key || !Array.isArray(g.models) || !g.models.every((v) => typeof v === "string"))
              throw Error("grant");
            const digest = keyDigest(g.key);
            const existing = grants.find(
              (prev) =>
                prev.digest === digest &&
                prev.allLocal === (g.allLocal === true) &&
                JSON.stringify(prev.models) === JSON.stringify(g.models),
            );
            return existing ?? { digest, models: g.models, allLocal: g.allLocal === true };
          });
          for (const prev of grants) if (!updated.includes(prev)) queue.remove(prev.digest);
          grants.splice(0, grants.length, ...updated);
          if (!grants.length) {
            const current = published;
            published = undefined;
            await current?.close();
          } else if (!published) {
            published = await startPublishedServer(publication, origin, fetcher, hooks);
          }
          return !!published;
        };
        await replaceGrants(input.publication.grants);
      }
    } catch {
      // A saved LAN address can disappear when changing networks. Keep the local gateway usable.
    }
    const addresses = Object.values(networkInterfaces()).flatMap((entries) =>
      (entries ?? [])
        .filter((entry) => !entry.internal && publicationHostAllowed(entry.address))
        .map((entry) => entry.address),
    );
    return {
      ...server,
      get publicationUrl() {
        return published?.url;
      },
      publishableModels: async () => (await inventory()).rows,
      replaceGrants,
      privateAddresses: [...new Set(addresses)],
      license: () => (pro ? pro.license.status().state : "unavailable"),
      async close() {
        await Promise.all([server.close(), published?.close()]);
        pro?.close();
      },
    };
  } catch (error) {
    pro?.close();
    throw error;
  }
}
