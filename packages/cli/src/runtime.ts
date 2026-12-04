import { appendFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import {
  createLogger,
  IgnisAdapter,
  type LoadedConfig,
  redact,
  startServer,
  toCredential,
} from "@openmesh/core";
import { CliError, hasErrorCode } from "./errors.js";

const LOG_FILE = ".openmesh.log";
const REQUEST_FILE = ".openmesh-requests.log";
const loopbackHosts = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function appendLine(cwd: string, filename: string, line: string) {
  appendFileSync(join(cwd, filename), `${line}\n`, { encoding: "utf8", mode: 0o600 });
}

export async function startCliServer(cwd: string, loaded: LoadedConfig, writeLog: (line: string) => void) {
  const { config, env } = loaded;
  const { apiKeyEnv, host } = config.server;
  if (!loopbackHosts.has(host) && !apiKeyEnv) throw new CliError("cli.error.remoteHostNeedsKey");
  if (apiKeyEnv && !env[apiKeyEnv]) throw new CliError("cli.error.apiKeyMissing", { env: apiKeyEnv });

  const ignis = new IgnisAdapter();
  const logger = createLogger({
    level: config.logging.level,
    format: config.logging.format,
    sink(line) {
      writeLog(line);
      appendLine(cwd, LOG_FILE, line);
    },
  });
  return startServer({
    config,
    env,
    logger,
    hooks: {
      async beforeAttempt({ candidate, request }) {
        if (candidate.provider !== "ignis" || candidate.model !== "default") return "proceed";
        const entry = config.credentials.find((credential) => credential.id === candidate.credentialId);
        if (!entry) return "proceed";
        const model = await ignis
          .resolvePreferredModel(toCredential(entry, env), AbortSignal.timeout(3000))
          .catch(() => undefined);
        if (model) {
          // Both values belong to this attempt. Keep the routed model and metadata in agreement.
          candidate.model = model.id;
          request.model = model.id;
        }
        return "proceed";
      },
      async afterRequest(record) {
        if (record.status !== "ok" || !record.finalProvider || !record.finalModel) return;
        appendLine(
          cwd,
          REQUEST_FILE,
          JSON.stringify(
            redact({
              provider: record.finalProvider,
              model: record.finalModel,
            }),
          ),
        );
      },
    },
  });
}

async function tail(cwd: string, name: string, count: number): Promise<string[]> {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(join(cwd, name), "r");
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return [];
    throw error;
  }
  try {
    const { size } = await file.stat();
    const length = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, size - length);
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/);
    if (length < size) lines.shift();
    return lines.filter(Boolean).slice(-count);
  } finally {
    await file.close();
  }
}

export async function readLogs(cwd: string): Promise<string[]> {
  return tail(cwd, LOG_FILE, 30);
}

export async function readLastModel(cwd: string): Promise<{ provider: string; model: string } | undefined> {
  const lines = await tail(cwd, REQUEST_FILE, 10);
  for (const line of lines.reverse()) {
    try {
      const { provider, model } = JSON.parse(line) as { provider?: unknown; model?: unknown };
      if (typeof provider === "string" && typeof model === "string") return { provider, model };
    } catch {
      // Ignore an incomplete line while another process is writing.
    }
  }
}

export async function readServerStatus({ config, env }: LoadedConfig): Promise<unknown> {
  const { apiKeyEnv, host, port } = config.server;
  const headers = new Headers();
  if (apiKeyEnv) {
    const secret = env[apiKeyEnv];
    if (!secret) throw new CliError("cli.error.apiKeyMissing", { env: apiKeyEnv });
    headers.set("authorization", `Bearer ${secret}`);
  }
  const connectHost = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
  const address =
    connectHost.includes(":") && !connectHost.startsWith("[") ? `[${connectHost}]` : connectHost;
  const url = `http://${address}:${port}`;
  try {
    const response = await fetch(`${url}/openmesh/status`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error();
    return await response.json();
  } catch {
    throw new CliError("cli.error.serverUnavailable", { url });
  }
}
