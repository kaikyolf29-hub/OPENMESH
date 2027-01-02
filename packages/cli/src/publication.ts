import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { cpus, homedir, release } from "node:os";
import { join, resolve } from "node:path";
import {
  type Grant,
  keyDigest,
  PublicationJobs,
  publicationInventory,
  startPublishedServer,
  verifyBackend,
} from "@openmesh/core";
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
async function admin(socketPath: string, proof: string) {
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
    req.end(proof);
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
  // A named pipe alone is not authentication. Only the profile owner can submit a one-use request.
  if (process.platform !== "win32" && ((await stat(home)).mode & 0o077) !== 0) return fail();
  const endpoint = join(home, "admin.json");
  const current = await read<{ pid: number; socket: string } | null>(endpoint, null);
  if (action !== "start") {
    if (!current) return fail();
    const values = action === "import" ? args.map((v) => resolve(v)) : args;
    const proof = randomBytes(32).toString("hex");
    const pending = join(home, `request-${proof}`);
    await writeFile(pending, JSON.stringify([action, ...values]), { flag: "wx", mode: 0o600 });
    try {
      print(await admin(current.socket, proof));
    } finally {
      await rm(pending, { force: true });
    }
    return;
  }
  if (current) {
    try {
      await admin(current.socket, "probe");
      return fail();
    } catch (e) {
      if (!hasErrorCode(e, "ENOENT") && !hasErrorCode(e, "ECONNREFUSED")) throw e;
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
  const engine = await startEngine(
    binary,
    join(home, "ignis"),
    (config.executors ?? []).flatMap((e) => (e.keyEnv ? [e.keyEnv] : [])),
  );
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\om-${randomBytes(32).toString("hex")}`
      : join(home, `${randomUUID()}.sock`);
  let closing = false;
  let listener: Awaited<ReturnType<typeof startPublishedServer>> | undefined;
  const publication = {
    host,
    port,
    grants,
    jobs,
    executors,
    inspect: engine.inspect,
    memoryMiB: (id: string) => config.modelMemoryMiB?.[id],
    verify: (id: string) => verifyBackend(engine.call, id),
    modelTools: { engine: engine.patient, origin: engine.origin, folder: join(home, "created") },
  };
  const inventory = async () => (await publicationInventory(publication, engine.origin, engine.request)).rows;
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
        if (value) {
          const families = new Map([
            ["speech", "voz"],
            ["commercial-speech", "voz-comercial"],
            ["image", "imagem"],
            ["transcription", "transcricao"],
          ]);
          const family = families.get(value) ?? fail();
          return engine.call("/motor/audio/preparar", { familias: [family] });
        }
        return engine.call("/motor/preparar", {});
      case "engine":
        return engine.call("/motor/motores/forcar", { variante: arg() === "auto" ? null : value });
      case "restore":
        return engine.call("/motor/carregar", { modelo: arg(), restore: true });
      case "experts":
        return engine.call("/motor/carregar", { modelo: arg(), experts: JSON.parse(rest[0] ?? "{}") });
      case "load": {
        const loaded = await engine.call("/motor/carregar", {
          modelo: arg(),
          ...(rest[0] && { contexto: Number(rest[0]) }),
        });
        if (!(await verifyBackend(engine.call, arg(), false))) return fail();
        return loaded;
      }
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
        const available = (await inventory()).filter((m) => !m.reason);
        const ids = new Set(available.map((m) => m.id));
        if (models.some((m) => !ids.has(m))) return fail();
        const key = `om-pub-${randomBytes(32).toString("hex")}`;
        const grant = { id: randomUUID(), digest: keyDigest(key), models, allLocal };
        await save(path, [...grants, grant]);
        grants.push(grant);
        return {
          provider: "OpenMesh",
          baseURL: `${listener?.url}/v1`,
          key,
          id: grant.id,
          models: available
            .filter((m) => models.includes(m.id) || (allLocal && m.billing === "free"))
            .map((m) => m.id),
          allLocal,
        };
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
      if (body === "probe") {
        res.end("{}");
        return;
      }
      if (!/^[a-f0-9]{64}$/.test(body)) return fail();
      const pending = join(home, `request-${body}`);
      const args = JSON.parse(await readFile(pending, "utf8"));
      await rm(pending);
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
    listener = await startPublishedServer(publication, engine.origin, engine.request);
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
