import { mkdirSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import {
  configSchema,
  inspectIgnis,
  type PublicationConfig,
  publicationHostAllowed,
  type RequestRecord,
  type RouterHooks,
  silentLogger,
  startPublishedServer,
  startServer,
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
  try {
    const server = await startServer({
      config,
      env: input.env,
      host: "127.0.0.1",
      logger: silentLogger,
      ...(fetcher && { adapterOptions: { fetch: fetcher } }),
      ...(pro ? { pro: { ...pro, hooks } } : { hooks }),
    });
    let published: Awaited<ReturnType<typeof startPublishedServer>> | undefined;
    try {
      if (input.publication?.grants.length && input.embedded && fetcher) {
        const { origin } = input.embedded;
        const inspect = () =>
          inspectIgnis(async (path) => {
            const response = await fetcher(origin + path, { signal: AbortSignal.timeout(5000) });
            if (!response.ok) throw Error("catalog_unavailable");
            return response.json();
          });
        published = await startPublishedServer({ ...input.publication, inspect }, origin, fetcher, hooks);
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
      publicationUrl: published?.url,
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
