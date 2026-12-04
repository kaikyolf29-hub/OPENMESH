import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@openmesh/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/index.js";
import { startCliServer } from "../src/runtime.js";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "openmesh-cli-"));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

async function cli(argv: string[], env: NodeJS.ProcessEnv = {}) {
  let out = "";
  let err = "";
  const status = await runCli(argv, {
    cwd,
    env,
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
  });
  return { status, out, err };
}

describe("OpenMesh CLI", () => {
  it("defaults to English and remembers Portuguese across CLI invocations", async () => {
    expect(await cli(["--help"])).toMatchObject({ status: 0, out: expect.stringContaining("Usage:") });
    expect(await cli(["config", "--lang", "pt"])).toMatchObject({ status: 0 });
    expect(await cli(["--help"])).toMatchObject({ status: 0, out: expect.stringContaining("Uso:") });
    expect(await cli(["config", "get", "--help"])).toMatchObject({
      status: 0,
      out: expect.stringContaining("Argumentos:"),
    });
    expect(await cli(["--about"])).toMatchObject({
      status: 0,
      out: expect.stringContaining("conecta clientes de IA"),
    });
    expect(await cli(["models"])).toMatchObject({
      status: 0,
      out: expect.stringContaining("Mesh Go"),
    });
  });

  it("changes valid JSON values, refuses invalid keys, and does not persist environment overrides", async () => {
    expect(await cli(["config", "set", "server.port", "11482"], { OPENMESH_HOST: "override" })).toMatchObject(
      { status: 0 },
    );
    expect(await cli(["config", "get", "server.port"])).toMatchObject({ status: 0, out: "11482\n" });
    const source = join(cwd, "openmesh.config.json");
    const initial = await readFile(source, "utf8");
    expect(JSON.parse(initial)).toEqual({ server: { port: 11482 } });
    for (const key of ["server.noSuchOption", "__proto__.host", "credentials.9007199254740991.id"]) {
      expect(await cli(["config", "set", key, "bad"])).toMatchObject({ status: 1 });
    }
    expect(await cli(["config", "set", "server.port", "-1"])).toMatchObject({ status: 1 });
    expect(await readFile(source, "utf8")).toBe(initial);
  });

  it("keeps comments when adjusting a YAML config", async () => {
    const source = join(cwd, "openmesh.config.yaml");
    await writeFile(
      source,
      "# Project settings\nlocale: en\nserver:\n  # Keep this comment\n  port: 11471\n",
    );
    expect(await cli(["config", "set", "server.port", "11488"])).toMatchObject({ status: 0 });
    expect(await readFile(source, "utf8")).toContain("# Keep this comment");
    expect(await cli(["config", "get", "server.port"])).toMatchObject({ status: 0, out: "11488\n" });
  });

  it("moves a YAML profile saved under an old model id when it is changed", async () => {
    const source = join(cwd, "openmesh.config.yaml");
    await writeFile(
      source,
      "# Mine\nserver:\n  modelAliases:\n    claude-*: titan-t1-ultra\nprofiles:\n  modal-m1.0-pro:\n    mode: priority\n",
    );
    expect(await cli(["config", "set", "profiles.modal-m1.0-pro.defaultEffort", "deep"])).toMatchObject({
      status: 0,
    });
    const written = await readFile(source, "utf8");
    expect(written).toContain("# Mine");
    expect(written).not.toContain("modal-m1.0-pro");
    expect(written).not.toContain("titan-t1-ultra");
    expect(await cli(["config", "get", "profiles.mesh-go.mode"])).toMatchObject({ out: '"priority"\n' });
    expect(await cli(["config", "get", "profiles.mesh-go.defaultEffort"])).toMatchObject({ out: '"deep"\n' });
    const quoted = 'profiles["modal-m1.0-pro"].defaultEffort';
    expect(await cli(["config", "get", quoted])).toMatchObject({ status: 0, out: '"deep"\n' });
    expect(await cli(["config", "set", quoted, "max"])).toMatchObject({ status: 0 });
    expect(await cli(["config", "get", "profiles.mesh-go.defaultEffort"])).toMatchObject({ out: '"max"\n' });
    expect(await readFile(source, "utf8")).not.toContain("modal-m1.0-pro");
    expect(
      await cli(["config", "set", 'server.modelAliases["claude-*"]', "titan-t1-ultra:deep"]),
    ).toMatchObject({
      status: 0,
    });
    expect(await readFile(source, "utf8")).not.toContain("titan-t1-ultra");
    expect(await cli(["config", "get", 'server.modelAliases["claude-*"]'])).toMatchObject({
      out: '"mesh-pro:deep"\n',
    });
  });

  it("keeps the newer old media id when a YAML config has both", async () => {
    const source = join(cwd, "openmesh.config.yaml");
    await writeFile(
      source,
      "profiles:\n  studio-v1-max:\n    defaultEffort: deep\n  mesh-s1:\n    defaultEffort: max\n",
    );
    expect(await cli(["config", "set", "profiles.kanata-3.1.mode", "priority"])).toMatchObject({ status: 0 });
    const written = await readFile(source, "utf8");
    expect(written).not.toContain("studio-v1-max");
    expect(written).not.toContain("mesh-s1");
    expect(await cli(["config", "get", "profiles.kanata-3.1.defaultEffort"])).toMatchObject({
      out: '"max"\n',
    });
  });

  it("keeps YAML anchors working when legacy profile keys are renamed", async () => {
    const source = join(cwd, "openmesh.config.yaml");
    await writeFile(
      source,
      "profiles:\n  titan-t1-ultra: &shared\n    mode: priority\n  modal-m1.0-pro: *shared\n",
    );
    expect(await cli(["config", "set", "server.port", "11490"])).toMatchObject({ status: 0 });
    const written = await readFile(source, "utf8");
    expect(written).toContain("mesh-pro: &shared");
    expect(written).toContain("mesh-go: *shared");
    expect(await cli(["config", "get", "profiles.mesh-go.mode"])).toMatchObject({ out: '"priority"\n' });
  });

  it("reads and writes profile IDs and quoted keys that contain a dot", async () => {
    expect(await cli(["config", "set", "profiles.mesh-go.defaultEffort", "deep"])).toMatchObject({
      status: 0,
    });
    expect(await cli(["config", "get", 'profiles["mesh-go"].defaultEffort'])).toMatchObject({
      status: 0,
      out: '"deep"\n',
    });
    const alias = 'server.modelAliases["claude-custom.1"]';
    expect(await cli(["config", "set", alias, "mesh-go"])).toMatchObject({ status: 0 });
    expect(await cli(["config", "get", alias])).toMatchObject({
      status: 0,
      out: '"mesh-go"\n',
    });
    expect(await cli(["config", "set", alias, "modal-m1.0-pro"])).toMatchObject({ status: 0 });
    expect(await cli(["config", "get", alias])).toMatchObject({ out: '"mesh-go"\n' });
    expect(await cli(["config", "set", "profiles.kanata-3.1.defaultEffort", "max"])).toMatchObject({
      status: 0,
    });
    expect(await cli(["config", "get", "profiles.mesh-s1.defaultEffort"])).toMatchObject({
      status: 0,
      out: '"max"\n',
    });
    expect(await cli(["config", "set", alias, "mesh-s1"])).toMatchObject({ status: 0 });
    expect(await cli(["config", "get", alias])).toMatchObject({ out: '"kanata-3.1"\n' });
    expect(await cli(["config", "set", 'server["__proto__"].host', "bad"])).toMatchObject({ status: 1 });
  });

  it("routes Mesh Go to a custom provider, shows the real model and keeps the API key out of logs", async () => {
    const upstream = createServer((request, response) => {
      expect(request.url).toBe("/v1/chat/completions");
      expect(request.headers.authorization).toBe("Bearer test-proxy-key");
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(
        'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Missing mock server address");
    const env = { PROXY_KEY: "test-proxy-key" };
    let server: Awaited<ReturnType<typeof startCliServer>> | undefined;
    try {
      await writeFile(
        join(cwd, "openmesh.config.json"),
        JSON.stringify({
          server: { port: 0 },
          credentials: [
            {
              id: "proxy",
              provider: "openai-compatible",
              tier: "free",
              apiKeyEnv: "PROXY_KEY",
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
            },
          ],
          profiles: { "mesh-go": { candidates: [{ credential: "proxy", model: "proxy-model" }] } },
        }),
      );
      server = await startCliServer(cwd, loadConfig({ cwd, env }), () => {});
      const reply = await fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "mesh-go",
          messages: [{ role: "user", content: "hello" }],
        }),
        signal: AbortSignal.timeout(5000),
      });
      expect(reply.status).toBe(200);
      expect(reply.headers.get("X-OpenMesh-Provider")).toBe("openai-compatible");
      expect(reply.headers.get("X-OpenMesh-Model")).toBe("proxy-model");
      expect(await reply.json()).toMatchObject({ model: "mesh-go" });
      const status = await cli(["status"], { ...env, OPENMESH_PORT: String(server.port) });
      expect(status).toMatchObject({
        status: 0,
        out: expect.stringContaining("Last response: openai-compatible / proxy-model"),
      });
      const logs = await cli(["logs"], env);
      expect(logs).toMatchObject({ status: 0, out: expect.stringContaining("OpenMesh server listening") });
      expect(logs.out).not.toContain(env.PROXY_KEY);
    } finally {
      await server?.close();
      upstream.closeAllConnections();
      upstream.close();
      await once(upstream, "close");
    }
  });

  it("reports the loaded Ignis model when the route uses its default alias", async () => {
    const upstream = createServer(async (request, response) => {
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/v1/models") {
        response.end(
          JSON.stringify({
            data: [{ id: "cold" }, { id: "warm", ignis: { carregado: true, contexto_carregado: 4096 } }],
          }),
        );
        return;
      }
      request.setEncoding("utf8");
      let body = "";
      for await (const part of request) body += part;
      expect(JSON.parse(body)).toMatchObject({ model: "warm" });
      response.end('{"choices":[{"message":{"content":"hello"},"finish_reason":"stop"}]}');
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Missing mock Ignis address");
    let server: Awaited<ReturnType<typeof startCliServer>> | undefined;
    try {
      await writeFile(
        join(cwd, "openmesh.config.json"),
        JSON.stringify({
          server: { port: 0 },
          credentials: [
            {
              id: "ignis",
              provider: "ignis",
              tier: "local",
              baseUrl: `http://127.0.0.1:${address.port}`,
            },
          ],
          profiles: { "mesh-go": { candidates: [{ credential: "ignis", model: "default" }] } },
        }),
      );
      server = await startCliServer(cwd, loadConfig({ cwd, env: {} }), () => {});
      const reply = await fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "mesh-go",
          messages: [{ role: "user", content: "hello" }],
        }),
        signal: AbortSignal.timeout(5000),
      });
      expect(reply.headers.get("X-OpenMesh-Provider")).toBe("ignis");
      expect(reply.headers.get("X-OpenMesh-Model")).toBe("warm");
      expect(await reply.json()).toMatchObject({ model: "mesh-go" });
      expect(await cli(["status"], { OPENMESH_PORT: String(server.port) })).toMatchObject({
        status: 0,
        out: expect.stringContaining("Last response: ignis / warm"),
      });
    } finally {
      await server?.close();
      upstream.closeAllConnections();
      upstream.close();
      await once(upstream, "close");
    }
  });
});
