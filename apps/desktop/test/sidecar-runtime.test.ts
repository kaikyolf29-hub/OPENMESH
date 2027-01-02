import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceFingerprint, signLicenseToken } from "@openmesh/pro-features";
import { expect, it, vi } from "vitest";
import { embeddedFetch, startDesktopCore } from "../src/sidecar-runtime.js";

it("sends the embedded token only to the assigned Ignis origin, with redirects disabled", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  const fetchWithIgnis = embeddedFetch({ origin: "http://127.0.0.1:43521", token: "fixture" }, fetcher);
  await fetchWithIgnis(new URL("http://127.0.0.1:43521/motor/versao"), { headers: { accept: "json" } });
  const headers = fetcher.mock.calls[0]?.[1]?.headers;
  expect(new Headers(headers).get("authorization")).toBe("Bearer fixture");
  expect(new Headers(headers).get("accept")).toBe("json");
  expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("error");

  for (const url of ["http://127.0.0.1:43522", "https://example.com"]) await fetchWithIgnis(url);
  expect(fetcher.mock.calls.slice(1).map(([, options]) => options)).toEqual([undefined, undefined]);
});

it("fails closed for paid routing without Pro", async () => {
  const server = await startDesktopCore(
    {
      config: {
        server: { apiKeyEnv: "TEST_LOCAL", port: 0 },
        credentials: [
          {
            id: "paid",
            provider: "openai-compatible",
            tier: "paid",
            baseUrl: "http://127.0.0.1:1/v1",
            apiKeyEnv: "TEST_PAID",
          },
        ],
        profiles: {
          "mesh-pro": { mode: "direct", lockedModel: { credential: "paid", model: "any-model" } },
        },
      },
      env: { TEST_LOCAL: "local-auth-fixture" },
    },
    () => {},
  );

  try {
    const response = await fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer local-auth-fixture" },
      body: JSON.stringify({ model: "mesh-pro", messages: [{ role: "user", content: "Hi" }] }),
    });
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: { code: "budget_blocked" } });
  } finally {
    await server.close();
  }
});

it("runs Pro with its own database: paid routing opens once the license is active", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  // A license server that signs a token for this machine.
  let token = "";
  const licenses = createServer((_, res) => {
    token = signLicenseToken(
      { iss: "openmesh", sub: "lic_test", plan: "pro", dev: deviceFingerprint(), act: 1, iat: 1 },
      privateKey,
    );
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ token }));
  });
  await new Promise<void>((resolve) => licenses.listen(0, "127.0.0.1", resolve));
  const { port } = licenses.address() as AddressInfo;
  // A folder that does not exist yet, as on a fresh install.
  const dataDir = join(mkdtempSync(join(tmpdir(), "openmesh-desktop-")), "pro");
  const server = await startDesktopCore(
    {
      config: {
        server: { apiKeyEnv: "TEST_LOCAL", port: 0 },
        credentials: [
          { id: "paid", provider: "openai-compatible", tier: "paid", baseUrl: "http://127.0.0.1:1/v1" },
        ],
        profiles: {
          "mesh-pro": { mode: "direct", lockedModel: { credential: "paid", model: "any-model" } },
        },
      },
      env: { TEST_LOCAL: "local-auth-fixture", TEST_PAID: "paid-key-fixture" },
      dataDir,
      license: {
        publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
        serverUrl: `http://127.0.0.1:${port}`,
      },
    },
    () => {},
  );
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${server.url}${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: "Bearer local-auth-fixture" },
    });
  const ask = () =>
    call("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "mesh-pro", messages: [{ role: "user", content: "Hi" }] }),
    });
  try {
    expect(server.license()).toBe("inactive");
    expect((await ask()).status).toBe(402);
    const activated = await call("/openmesh/license", {
      method: "POST",
      body: JSON.stringify({ key: "OM-TEST" }),
    });
    expect(await activated.json()).toMatchObject({ state: "active", plan: "pro" });
    expect(server.license()).toBe("active");
    // The cap admits the request now; the unreachable fake provider then fails it.
    expect((await ask()).status).not.toBe(402);
    const usage = (await (await call("/openmesh/usage")).json()) as { data: { status: string }[] };
    expect(usage.data.map((row) => row.status)).toEqual(["failed"]);
  } finally {
    await server.close();
    licenses.close();
  }
  // F4-03: no key, license code or license token in plain text in the data folder.
  const files = readdirSync(dataDir, { recursive: true, encoding: "utf8" });
  const disk = files.map((file) => readFileSync(join(dataDir, file)).toString("latin1")).join("\n");
  expect(files.length).toBeGreaterThan(0);
  expect(token).not.toBe("");
  for (const secret of ["paid-key-fixture", "local-auth-fixture", "OM-TEST", token]) {
    expect(disk).not.toContain(secret);
  }
});

it("changes live grants without losing another owner's media result or exposing executor credentials", async () => {
  const root = mkdtempSync(join(tmpdir(), "om-grants-"));
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const http = createServer((req, res) => {
    if (req.url === "/render") {
      res.end(png);
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [], instalados: [], ordem: [] }));
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const executor = {
    id: "local/render",
    kind: "image",
    name: "Render",
    url: `${origin}/render`,
    memoryMiB: 1,
    device: "test",
  };
  writeFileSync(
    join(root, "publication.json"),
    JSON.stringify({
      executors: [
        executor,
        {
          ...executor,
          id: "external/service",
          url: "https://example.invalid",
          keyEnv: "OPENMESH_EXECUTOR_TEST",
        },
      ],
    }),
  );
  const a = { key: "a", models: [executor.id] },
    b = { key: "b", models: [], allLocal: true };
  const core = await startDesktopCore(
    {
      env: { TEST: "fixture" },
      config: { server: { apiKeyEnv: "TEST", port: 0 } },
      dataDir: join(root, "pro"),
      embedded: { origin, token: "private" },
      publication: { host: "127.0.0.1", port: 0, grants: [] },
    },
    () => {},
  );
  try {
    const inventory = await core.publishableModels();
    expect(inventory[1]).toMatchObject({ billing: "paid", state: "unavailable", price_micros: null });
    expect(JSON.stringify(inventory)).not.toContain("OPENMESH_EXECUTOR");
    await core.replaceGrants([a, b]);
    const base = `${core.publicationUrl}/v1`;
    const api = (key: string, path: string, body?: object) =>
      fetch(base + path, {
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        ...(body && { method: "POST", body: JSON.stringify(body) }),
      });
    const job = (await (
      await api(b.key, "/media/jobs", { kind: "image", model: executor.id, prompt: "x" })
    ).json()) as { id: string };
    expect(job.id).toBeTruthy();
    const result = `/media/jobs/${job.id}/result`;
    expect((await api(a.key, result)).status).toBe(404);
    await core.replaceGrants([b]);
    expect((await api(a.key, "/models")).status).toBe(401);
    await vi.waitFor(async () => expect((await api(b.key, result)).status).toBe(200));
    expect(Buffer.from(await (await api(b.key, result)).arrayBuffer())).toEqual(png);
    await core.replaceGrants([]);
    expect(core.publicationUrl).toBeUndefined();
  } finally {
    await core.close();
    http.close();
  }
});

it("lets an agent on the router draw with the embedded engine and keeps the file", async () => {
  const root = mkdtempSync(join(tmpdir(), "om-draw-"));
  const png = `iVBORw0KGgo${"A".repeat(20)}`;
  let drawnWith: string | undefined;
  const engine = createServer((req, res) => {
    const json = (value: unknown) => res.end(JSON.stringify(value));
    res.setHeader("content-type", "application/json");
    if (req.url === "/motor/audio")
      return json({ imagem: { preparado: true, modelo_em_uso: { nome: "Draw" }, motores: [] } });
    if (req.url === "/v1/images/generations") {
      drawnWith = req.headers.authorization;
      return json({ data: [{ b64_json: png }] });
    }
    if (req.url !== "/v1/chat/completions") return json({ data: [{ id: "big" }] });
    const fn = { name: "openmesh_create_image", arguments: '{"prompt":"a cat"}' };
    const delta = { tool_calls: [{ index: 0, id: "c", type: "function", function: fn }] };
    res.setHeader("content-type", "text/event-stream");
    res.end(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((done) => engine.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
  const core = await startDesktopCore(
    {
      env: { TEST: "fixture" },
      config: {
        server: { apiKeyEnv: "TEST", port: 0 },
        credentials: [{ id: "local", provider: "ignis", tier: "local", baseUrl: `${origin}/v1` }],
        profiles: { "mesh-go": { mode: "direct", lockedModel: { credential: "local", model: "big" } } },
      },
      dataDir: join(root, "pro"),
      embedded: { origin, token: "private" },
      publication: { host: "127.0.0.1", port: 0, grants: [] },
    },
    () => {},
  );
  try {
    const answer = await fetch(`${core.url}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer fixture", "content-type": "application/json" },
      body: JSON.stringify({
        model: "mesh-go",
        messages: [{ role: "user", content: "a cat" }],
        tools: [{ type: "function", function: { name: "read", parameters: { type: "object" } } }],
      }),
    });
    const [, name = ""] = /media\/files\/([a-f0-9]+\.png)/.exec(await answer.text()) ?? [];
    expect(drawnWith).toBe("Bearer private");
    expect(existsSync(join(root, "created", name))).toBe(true);
    expect((await fetch(`${core.url}/v1/media/files/${name}`)).status).toBe(200);
  } finally {
    await core.close();
    engine.close();
  }
});
