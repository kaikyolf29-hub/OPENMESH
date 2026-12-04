import { configSchema, type RequestRecord, silentLogger, startServer } from "@openmesh/core";

type EmbeddedEngine = { origin: string; token: string };
type SidecarInput = { config: unknown; env: Record<string, string>; embedded?: EmbeddedEngine };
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
  return startServer({
    config,
    env: input.env,
    host: "127.0.0.1",
    logger: silentLogger,
    ...(fetcher && { adapterOptions: { fetch: fetcher } }),
    hooks: {
      async beforeAttempt({ candidate }) {
        return candidate.tier === "paid" ? { block: { reasonKey: "ui.common.paidUnavailable" } } : "proceed";
      },
      async afterRequest(value) {
        if (
          !input.embedded ||
          !fetcher ||
          value.finalProvider !== "ignis" ||
          value.finalModel !== "default"
        ) {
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
      },
    },
  });
}
