import { configSchema, type RequestRecord, silentLogger, startServer } from "@openmesh/core";

type EmbeddedEngine = { origin: string; token: string };
type SidecarInput = { config: unknown; env: Record<string, string>; embedded?: EmbeddedEngine };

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
  return startServer({
    config,
    env: input.env,
    host: "127.0.0.1",
    logger: silentLogger,
    ...(input.embedded && { adapterOptions: { fetch: embeddedFetch(input.embedded) } }),
    hooks: { afterRequest: async (value) => record(value) },
  });
}
