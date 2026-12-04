import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { getLocale, t } from "@openmesh/i18n";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Credential } from "../contracts/index.js";
import { type CredentialConfig, configSchema, migrateLegacyConfig, type OpenMeshConfig } from "./schema.js";

/** File names searched, in order, when no explicit path is given. */
export const CONFIG_FILE_NAMES = [
  "openmesh.config.json",
  "openmesh.config.yaml",
  "openmesh.config.yml",
] as const;

/** A configuration problem, with a user-facing message already translated. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
  constructor(
    message: string,
    readonly issues: readonly { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

export interface LoadConfigOptions {
  /** Explicit config file. When set and missing, loading fails. */
  path?: string;
  /** Where to look for config files and `.env`. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Environment variables. Defaults to `process.env`. They win over values from `.env`. */
  env?: NodeJS.ProcessEnv;
}

export interface LoadedConfig {
  config: OpenMeshConfig;
  /** File the config came from, or undefined when running on defaults. */
  source: string | undefined;
  /** Merged environment: `.env` next to the config, overridden by the real environment. */
  env: Readonly<Record<string, string>>;
}

function readConfigFile(path: string): unknown {
  const ext = extname(path).toLowerCase();
  if (ext !== ".json" && ext !== ".yaml" && ext !== ".yml") {
    throw new ConfigError(t("config.unsupportedFormat", { path }));
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new ConfigError(t("config.parseFailed", { path, message: (err as Error).message }));
  }
  try {
    return ext === ".json" ? JSON.parse(text) : parseYaml(text);
  } catch (err) {
    throw new ConfigError(t("config.parseFailed", { path, message: (err as Error).message }));
  }
}

function readDotEnv(dir: string): Record<string, string> {
  const file = join(dir, ".env");
  if (!existsSync(file)) return {};
  return parseEnv(readFileSync(file, "utf8")) as Record<string, string>;
}

function formatIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join(".") || "<root>",
    message: issue.message,
  }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Environment overrides for the most common settings. Values with the wrong shape (a non-object
 * root, `server: "localhost"`...) are left untouched so the schema reports them instead of them
 * being silently replaced by defaults.
 */
function applyEnvOverrides(raw: unknown, env: Record<string, string>): unknown {
  // An empty YAML file parses to null: treat it like an empty config.
  const root = raw === null || raw === undefined ? {} : raw;
  if (!isPlainObject(root)) return root;
  const base: Record<string, unknown> = { ...root };
  if (env.OPENMESH_HOST || env.OPENMESH_PORT) {
    if (base.server === undefined || isPlainObject(base.server)) {
      const server: Record<string, unknown> = { ...(base.server ?? {}) };
      if (env.OPENMESH_HOST) server.host = env.OPENMESH_HOST;
      if (env.OPENMESH_PORT) server.port = Number(env.OPENMESH_PORT);
      base.server = server;
    }
  }
  if (env.OPENMESH_LOCALE) base.locale = env.OPENMESH_LOCALE;
  return base;
}

/**
 * Loads and validates the OpenMesh config: file (json/yaml) + `.env` + environment variables.
 * Without a config file it returns the defaults (no providers yet).
 */
export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const cwd = resolve(options.cwd ?? process.cwd());
  let source: string | undefined;
  if (options.path) {
    source = resolve(cwd, options.path);
    if (!existsSync(source)) throw new ConfigError(t("config.fileNotFound", { path: source }));
  } else {
    source = CONFIG_FILE_NAMES.map((name) => join(cwd, name)).find((p) => existsSync(p));
  }

  const raw = source ? readConfigFile(source) : {};
  const processEnv = Object.fromEntries(
    Object.entries(options.env ?? process.env).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
  const env = { ...readDotEnv(source ? dirname(source) : cwd), ...processEnv };

  // Zod's own validation messages follow the UI language too.
  z.config(getLocale() === "pt" ? z.locales.pt() : z.locales.en());
  const parsed = configSchema.safeParse(applyEnvOverrides(migrateLegacyConfig(raw), env));
  if (!parsed.success) {
    const issues = formatIssues(parsed.error);
    const lines = issues.map((i) => `  ${t("config.invalidField", i)}`);
    throw new ConfigError([t("config.invalid"), ...lines].join("\n"), issues);
  }
  return { config: parsed.data, source, env };
}

/**
 * Turns a credential from the config into a runtime `Credential`. The secret is read lazily from
 * the environment so it is never stored on the object.
 */
export function toCredential(cfg: CredentialConfig, env: Readonly<Record<string, string>>): Credential {
  const credential: Credential = { id: cfg.id, provider: cfg.provider, tier: cfg.tier };
  if (cfg.baseUrl) credential.baseUrl = cfg.baseUrl;
  if (cfg.label) credential.label = cfg.label;
  const keyEnv = cfg.apiKeyEnv;
  if (keyEnv) {
    credential.getSecret = async () => {
      const value = env[keyEnv];
      if (!value) throw new ConfigError(t("config.missingSecret", { id: cfg.id, env: keyEnv }));
      return value;
    };
  }
  return credential;
}
