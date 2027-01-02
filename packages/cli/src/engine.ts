import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { inspectIgnis, modelEntry, patientFetch } from "@openmesh/core";
import { CliError } from "./errors.js";

export async function startEngine(binary: string, profile: string, secrets: string[] = []) {
  const token = randomBytes(32).toString("hex");
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of secrets) delete env[key];
  const child = spawn(
    binary,
    ["servir", "--embutido", "--pasta", profile, "--porta", "0", "--pai", String(process.pid)],
    {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...env, IGNIS_TOKEN: token },
    },
  );
  try {
    const lines = createInterface({ input: child.stdout });
    const ended = once(child, "exit");
    const [line] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(60000) }),
      ended.then(() => {
        throw Error("exit");
      }),
    ]);
    const ready = JSON.parse(line);
    if (ready.ignis !== "pronto" || !Number.isInteger(ready.porta) || ready.porta < 1 || ready.porta > 65535)
      throw Error("port");
    const origin = `http://127.0.0.1:${ready.porta}`;
    const withToken =
      (fetcher: typeof fetch): typeof fetch =>
      (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== origin) throw new Error("origin");
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set("authorization", `Bearer ${token}`);
        return fetcher(input, { ...init, headers, redirect: "error" });
      };
    const request = withToken(fetch);
    async function call(path: string, body?: object) {
      const result = await request(origin + path, {
        signal: AbortSignal.timeout(600_000),
        ...(body && {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      if (!result.ok) throw new CliError("cli.server.failed");
      return result.json();
    }
    async function list() {
      const { data } = (await call("/v1/models")) as { data: Parameters<typeof modelEntry>[0][] };
      return data.map(modelEntry).filter((m) => m !== undefined);
    }
    const inspect = () => inspectIgnis(call);
    return {
      origin,
      request,
      patient: withToken(patientFetch),
      call,
      list,
      inspect,
      ended,
      stop: () => child.kill(),
    };
  } catch {
    child.kill();
    throw new CliError("cli.server.unavailable");
  }
}
