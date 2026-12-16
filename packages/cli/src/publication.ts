import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { cpus, homedir, release } from "node:os";
import { join, resolve } from "node:path";
import { type Grant, keyDigest, PublicationJobs, startPublishedServer } from "@openmesh/core";
import { t } from "@openmesh/i18n";
import { startEngine } from "./engine.js";
import { CliError, hasErrorCode } from "./errors.js";
import { type ExecutorConfig, executor } from "./executors.js";

type Stored = Grant & { digest: string; id: string };
interface Settings {
  host?: string;
  port?: number;
  executors?: ExecutorConfig[];
  devices?: ConstructorParameters<typeof PublicationJobs>[0];
  modelMemoryMiB?: Record<string, number>;
}
async function read<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  } catch (e) {
    if (hasErrorCode(e, "ENOENT")) return fallback;
    throw e;
  }
}
async function save(path: string, value: unknown) {
  const temp = `${path}.${randomUUID()}`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}
const fail = () => {
  throw new CliError("cli.server.failed");
};
async function admin(socketPath: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const req = request({ socketPath, path: "/", method: "POST", agent: false }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () =>
        res.statusCode === 200 ? resolve(data) : reject(new CliError("cli.server.failed")),
      );
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(JSON.stringify(args));
  });
}

export async function publicationCommand(
  action: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  print: (line: string) => void,
) {
  const home = resolve(env.OPENMESH_HOME || join(homedir(), ".openmesh-server"));
  await mkdir(home, { recursive: true, mode: 0o700 });
  const endpoint = join(home, "admin.json");
  const current = await read<{ pid: number; socket: string } | null>(endpoint, null);
  if (action !== "start") {
    if (!current) return fail();
    const values = action === "import" ? args.map((v) => resolve(v)) : args;
    print(await admin(current.socket, [action, ...values]));
    return;
  }
  if (current) {
    try {
      process.kill(current.pid, 0);
      return fail();
    } catch (e) {
      if (!hasErrorCode(e, "ESRCH")) throw e;
    }
  }
  const path = join(home, "grants.json");
  const config = await read<Settings>(join(home, "server.json"), {});
  const host = config.host ?? "127.0.0.1";
  const port = config.port ?? 11473;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fail();
  const grants = await read<Stored[]>(path, []);
  const jobs = new PublicationJobs(config.devices);
  const executors = (config.executors ?? []).map((e) => executor(e, env));
  if (new Set(executors.map((e) => e.id)).size !== executors.length) return fail();
  const binary =
    env.OPENMESH_IGNIS ||
    join(import.meta.dirname, process.platform === "win32" ? "ignis-cli.exe" : "ignis-cli");
  const engine = await startEngine(binary, join(home, "ignis"));
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\om-${randomBytes(32).toString("hex")}`
      : join(home, `${randomUUID()}.sock`);
  let closing = false;
  let listener: Awaited<ReturnType<typeof startPublishedServer>> | undefined;
  const inventory = async () => {
    const result = (await engine.call("/motor/modelos")) as {
      instalados?: { id: string; encaixe?: string; carregado?: boolean }[];
    };
    const runnable = new Set((await engine.list()).map((m) => m.id));
    return (result.instalados ?? []).map((m: { id: string; encaixe?: string; carregado?: boolean }) => ({
      ...m,
      state:
        m.encaixe === "nao-cabe" || !runnable.has(m.id)
          ? "unavailable"
          : m.carregado
            ? "loaded"
            : "available",
      reason: m.encaixe === "nao-cabe" ? "memory_limit" : !runnable.has(m.id) ? "not_executable" : null,
    }));
  };
  async function command([op, value, ...rest]: string[]) {
    const arg = () => value?.trim() || fail();
    switch (op) {
      case "status":
        return {
          platform: process.platform,
          arch: process.arch,
          release: release(),
          cpu: cpus()[0]?.model,
          devices: jobs.status(),
          engine: await engine.call("/motor/estado"),
          backends: await engine.call("/motor/motores"),
        };
      case "list":
        return inventory();
      case "catalog":
        return ((await engine.call("/motor/modelos")) as { catalogo: unknown }).catalogo;
      case "prepare":
        return engine.call("/motor/preparar", {});
      case "engine":
        return engine.call("/motor/motores/forcar", { variante: arg() === "auto" ? null : value });
      case "load":
        return engine.call("/motor/carregar", {
          modelo: arg(),
          ...(rest[0] && { contexto: Number(rest[0]) }),
        });
      case "unload":
        return engine.call("/motor/modelos/descarregar", {});
      case "import":
        return engine.call("/motor/modelos/importar", { caminho: arg() });
      case "download":
      case "cancel":
      case "remove":
        return engine.call(
          `/motor/modelos/${{ download: "baixar", cancel: "cancelar", remove: "remover" }[op]}`,
          { id: arg() },
        );
      case "grants":
        return grants.map(({ id, models, allLocal }) => ({ id, models, allLocal }));
      case "publish": {
        const allLocal = value === "all-local";
        const models = [...new Set(allLocal ? rest : [arg(), ...rest])];
        const ids = new Set([...(await engine.list()).map((m) => m.id), ...executors.map((e) => e.id)]);
        if (models.some((m) => !ids.has(m))) return fail();
        const key = `om-pub-${randomBytes(32).toString("hex")}`;
        const grant = { id: randomUUID(), digest: keyDigest(key), models, allLocal };
        await save(path, [...grants, grant]);
        grants.push(grant);
        return { provider: "OpenMesh", baseURL: `${listener?.url}/v1`, key, id: grant.id, models, allLocal };
      }
      case "revoke": {
        const match = grants.find((g) => g.id === arg());
        if (!match) return fail();
        await save(
          path,
          grants.filter((g) => g !== match),
        );
        grants.splice(grants.indexOf(match), 1);
        jobs.remove(match.digest);
        return { revoked: match.id };
      }
      case "stop":
        return { stopping: true };
      default:
        return fail();
    }
  }
  // Serialize mutations to avoid lost updates when two administrators use the CLI together.
  let tail = Promise.resolve();
  const control = createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== "/") return fail();
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536) return fail();
      }
      const args = JSON.parse(body);
      if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) return fail();
      const result = tail.then(() => command(args));
      tail = result.then(
        () => {},
        () => {},
      );
      const data = await result;
      if (args[0] === "stop") res.once("finish", () => void close());
      res.end(JSON.stringify(data ?? {}));
    } catch {
      res.writeHead(400).end();
    }
  });
  let ownsEndpoint = false;
  async function close() {
    if (closing) return;
    closing = true;
    control.close();
    control.closeAllConnections();
    if (ownsEndpoint) await rm(endpoint, { force: true });
    engine.stop();
    await listener?.close();
  }
  try {
    listener = await startPublishedServer(
      { host, port, grants, jobs, executors, memoryMiB: (id) => config.modelMemoryMiB?.[id] ?? 0 },
      engine.origin,
      engine.request,
    );
    control.listen(socket);
    await once(control, "listening");
    await save(endpoint, { pid: process.pid, socket });
    ownsEndpoint = true;
    process.once("SIGTERM", () => void close());
    process.once("SIGINT", () => void close());
    void engine.ended.then(() => {
      if (!closing) {
        process.exitCode = 1;
        void close();
      }
    });
    print(t("cli.serve.listening", { url: `${listener.url}/v1` }));
  } catch (e) {
    await close();
    throw e;
  }
}
