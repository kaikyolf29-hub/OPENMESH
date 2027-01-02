import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { setLocale, t } from "@openmesh/i18n";
import type { Hono } from "hono";
import { ConfigError, loadConfig, type OpenMeshConfig, toCredential } from "../config/index.js";
import type {
  Credential,
  InspectorEvent,
  MediaProviderAdapter,
  ProInspector,
  ProviderAdapter,
  RouterHooks,
} from "../contracts/index.js";
import { createLogger, type Logger, registerSecret } from "../logging/index.js";
import { FalAdapter } from "../providers/fal/index.js";
import { type AdapterFactoryOptions, createAdapters } from "../providers/registry.js";
import { Router, type RouterOptions } from "../router/index.js";
import { createApp } from "./app.js";
import { InspectorHub } from "./inspector.js";
import { MediaJobs } from "./media.js";
import type { ModelTools } from "./model-tools.js";

/**
 * What the Pro package plugs into the server: router hooks, the Inspector calls, and a callback
 * that receives the router and the event publisher once they exist.
 */
export interface ProPlugin {
  hooks: RouterHooks;
  inspector: ProInspector;
  attach?(ctx: { router: Router; config: OpenMeshConfig; publish: (event: InspectorEvent) => void }): void;
}

export interface StartServerOptions {
  /** Ready config. When absent, `loadConfig({ path: configPath, cwd })` runs. */
  config?: OpenMeshConfig;
  configPath?: string;
  cwd?: string;
  /** Environment for secrets. Defaults to the merged env from the config loader or `process.env`. */
  env?: Readonly<Record<string, string>>;
  /** Overrides config.server.host / port. Port 0 picks a free port (tests). */
  host?: string;
  port?: number;
  /** Extra or replacement adapters (e.g. mocks in tests, or providers registered elsewhere). */
  adapters?: ProviderAdapter[];
  /** Extra or replacement media adapters (fal.ai is built in). */
  mediaAdapters?: MediaProviderAdapter[];
  /** Passed to the built-in adapter factories. */
  adapterOptions?: Omit<AdapterFactoryOptions, "onResponse">;
  hooks?: RouterHooks;
  /** Pro features. Its hooks replace `hooks`. */
  pro?: ProPlugin;
  logger?: Logger;
  /** Lets agents call image and voice models of this computer. */
  modelTools?: ModelTools;
  version?: string;
  router?: Partial<Omit<RouterOptions, "config" | "adapters" | "credentials" | "hooks" | "logger">>;
}

export interface RunningServer {
  /** Base URL, e.g. `http://127.0.0.1:11471`. Clients use `${url}/v1`. */
  url: string;
  host: string;
  port: number;
  app: Hono;
  router: Router;
  /** Live Inspector events (what `/openmesh/events` streams). */
  hub: InspectorHub;
  close(): Promise<void>;
}

/**
 * Starts the local OpenAI-compatible server (what `om serve` runs). Resolves once listening.
 */
export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
  let config = options.config;
  let env = options.env;
  if (!config) {
    const loaded = loadConfig({
      ...(options.configPath ? { path: options.configPath } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    config = loaded.config;
    env ??= loaded.env;
  }
  // API errors and model descriptions follow the configured language from here on.
  setLocale(config.locale);
  const finalEnv: Readonly<Record<string, string>> =
    env ??
    Object.fromEntries(
      Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
  const logger =
    options.logger ?? createLogger({ level: config.logging.level, format: config.logging.format });

  let apiKey: string | undefined;
  if (config.server.apiKeyEnv) {
    apiKey = finalEnv[config.server.apiKeyEnv];
    if (!apiKey) throw new ConfigError(t("server.error.missingApiKey", { env: config.server.apiKeyEnv }));
    registerSecret(apiKey);
  }

  const credentials = new Map<string, Credential>(
    config.credentials.map((c) => [c.id, toCredential(c, finalEnv)]),
  );

  // Late-bound so adapters can report quota headers to the router created below.
  let router: Router | undefined;
  const adapters = createAdapters({
    ...options.adapterOptions,
    onResponse: ({ credential, headers }) =>
      router?.observeResponse(credential.id, headers, credential.provider),
  });
  for (const adapter of options.adapters ?? []) adapters.set(adapter.id, adapter);

  const hub = new InspectorHub();
  const hooks = options.pro?.hooks ?? options.hooks;
  router = new Router({
    ...options.router,
    config,
    adapters,
    credentials,
    logger,
    onEvent: (event) => {
      hub.publish(event);
      options.router?.onEvent?.(event);
    },
    ...(hooks ? { hooks } : {}),
  });
  options.pro?.attach?.({ router, config, publish: (event) => hub.publish(event) });
  const media = new MediaJobs({
    adapters: new Map(
      [
        new FalAdapter(options.adapterOptions?.fetch ? { fetch: options.adapterOptions.fetch } : {}),
        ...(options.mediaAdapters ?? []),
      ].map((a) => [a.id, a]),
    ),
    credentials: [...credentials.values()],
    ...(hooks ? { hooks } : {}),
  });
  const app = createApp({
    router,
    media,
    logger,
    hub,
    ...(options.modelTools ? { modelTools: options.modelTools } : {}),
    ...(options.pro ? { pro: options.pro.inspector } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(options.version ? { version: options.version } : {}),
  });

  const host = options.host ?? config.server.host;
  const port = options.port ?? config.server.port;
  const listener = await listenApp(app, host, port);
  logger.info("OpenMesh server listening", { url: listener.url });
  return { ...listener, app, router, hub };
}

/** Binds one explicitly selected interface and waits for the listener to be ready. */
export async function listenApp(app: Pick<Hono, "fetch">, host: string, port: number) {
  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, hostname: host, port }, () => resolve(s));
    s.once("error", reject);
  });
  const address = server.address() as AddressInfo;
  const urlHost = address.family === "IPv6" ? `[${address.address}]` : address.address;
  const url = `http://${urlHost}:${address.port}`;
  return {
    url,
    host: address.address,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        if ("closeAllConnections" in server && typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
