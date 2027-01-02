import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  configSchema,
  type Grant,
  keyDigest,
  patientFetch,
  startPublishedServer,
  startServer,
} from "../src/index.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const WAV = Buffer.from(`RIFF${"\0".repeat(40)}`);
const readiness = { tools: true, reasoning_off: true, reasoning_on: true, fingerprint: "x" };
type Wire = { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] };
type Delta = { content?: string; tool_calls?: object[] };

const close: (() => unknown)[] = [];
afterEach(async () => {
  await Promise.all(close.splice(0).map((fn) => fn()));
});

const use = (name: string, args: object, index = 0): Delta => ({
  tool_calls: [
    { index, id: `c${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } },
  ],
});

/** A fake Ignis: each chat request takes the next scripted answer. */
async function ignis(script: Delta[][], installed = true) {
  const calls: string[] = [];
  const chats: Wire[] = [];
  const images: Record<string, unknown>[] = [];
  const state = { installed, free: 8000 };
  const family = (id: string, ready: boolean) => ({
    preparado: ready,
    motores: [{ id: `motor-${id}`, backend: "vulkan", instalado: ready, falhou: false }],
    modelo: { id, nome: `Model ${id}`, licenca: "MIT", uso_comercial: true },
    modelo_em_uso: ready ? { nome: `Model ${id}` } : null,
    falta_baixar: ready ? 0 : 6_515_956_452,
  });
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : undefined;
    const path = req.url ?? "";
    if (path !== "/v1/models") calls.push(path);
    const json = (value: unknown) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(value));
    };
    if (path === "/v1/models") return json({ data: [{ id: "big", ignis: { carregado: true, readiness } }] });
    if (path === "/motor/audio")
      return json({
        imagem: family("z", state.installed),
        voz: family("omni", false),
        "voz-comercial": family("chatter", state.installed),
        vozes: [],
      });
    if (path === "/motor/estado")
      return json({ tarefas: [], modelos_carregados: [{ id: "big" }], vram: { livre_mb: state.free } });
    if (path === "/v1/images/generations") {
      images.push(body);
      return json({ data: [{ b64_json: PNG.toString("base64") }] });
    }
    if (path === "/v1/audio/speech") return res.end(WAV);
    if (path === "/v1/chat/completions") {
      chats.push(body);
      res.setHeader("content-type", "text/event-stream");
      const deltas = script.shift() ?? [];
      for (const delta of deltas)
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`);
      const reason = deltas.some((d) => d.tool_calls) ? "tool_calls" : "stop";
      const usage = { prompt_tokens: 10, completion_tokens: 1 };
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: reason }], usage })}\n\n`,
      );
      return res.end("data: [DONE]\n\n");
    }
    return json({ ok: true });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  close.push(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const modelTools = {
    engine: patientFetch,
    origin,
    folder: join(mkdtempSync(join(tmpdir(), "om-")), "new"),
  };
  return { calls, chats, images, state, origin, modelTools };
}

async function publish(script: Delta[][], installed = true, models = ["big"]) {
  const engine = await ignis(script, installed);
  const key = randomUUID();
  const grants: Grant[] = [{ digest: keyDigest(key), models }];
  const server = await startPublishedServer(
    { host: "127.0.0.1", port: 0, grants, modelTools: engine.modelTools },
    engine.origin,
    fetch,
  );
  close.push(server.close);
  const send = (path: string, body: object, headers: Record<string, string> = {}) =>
    fetch(`${server.url}/v1/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
      body: JSON.stringify({ model: "big", ...body }),
    });
  const ask = async (said: string[], extra: object = {}, headers?: Record<string, string>) => {
    const messages = said.map((content, i) => ({ role: i % 2 ? "assistant" : "user", content }));
    const response = await send("chat/completions", { messages, ...extra }, headers);
    expect(response.status).toBe(200);
    return (await response.json()) as {
      choices: [{ message: { content: string; tool_calls?: unknown[] }; finish_reason: string }];
      usage: { prompt_tokens: number };
    };
  };
  return { ...engine, send, ask };
}
const reply = (wire: Wire | undefined) => JSON.parse(wire?.messages.at(-1)?.content ?? "{}");

it("draws with the image model, hides the call and hands over a link that opens without the key", async () => {
  const { ask, calls, chats, images } = await publish([
    [{ content: "Claro!" }, use("openmesh_create_image", { prompt: "a cat", shape: "portrait" })],
  ]);
  const { choices } = await ask(["desenhe um gato"]);
  expect(choices[0].message.tool_calls).toBeUndefined();
  expect(choices[0].finish_reason).toBe("stop");
  const [, url = ""] =
    /^Claro!\n\n\*.*Model z.*\*\n\n!\[.+\]\((.+)\)\n$/.exec(choices[0].message.content) ?? [];
  const file = await fetch(url);
  expect(file.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await file.arrayBuffer())).toEqual(PNG);
  expect((await fetch(url.replace(/[a-f0-9]{32}/, "0".repeat(32)))).status).toBe(404);
  expect((await fetch(url.replace(/files\/.*/, "files/..%2F..%2Fsettings.json"))).status).toBe(404);
  expect(images).toEqual([{ prompt: "a cat", size: "832x1216" }]);
  // The chat model is not opened again only to say it is done, and the image model leaves the card.
  expect(chats).toHaveLength(1);
  expect(calls.slice(-2)).toEqual(["/v1/images/generations", "/motor/audio/descarregar"]);
});

it("works in every API format, streamed or not", async () => {
  const call = () => [use("openmesh_create_image", { prompt: "a cat" })];
  const { send } = await publish([call(), call(), call()]);
  const messages = [{ role: "user", content: "gato" }];
  for (const [path, body] of [
    ["chat/completions", { messages, stream: true }],
    ["messages", { messages, max_tokens: 1000, stream: true }],
    ["responses", { input: "gato", stream: true }],
  ] as const) {
    const text = await (await send(path, body)).text();
    expect(text).toContain("/v1/media/files/");
    expect(text).not.toContain("openmesh_create_image");
  }
});

it("gives the file back to a model that still has work to do and adds up the tokens", async () => {
  const { ask, chats } = await publish([
    [use("openmesh_create_image", { prompt: "logo", continue_after: true })],
    [{ content: "Salvei o logo." }],
  ]);
  const { choices, usage } = await ask(["crie um logo e salve no projeto"]);
  expect(choices[0].message.content).toMatch(/!\[.+\]\(.+\)\nSalvei o logo\.$/);
  expect(reply(chats[1])).toMatchObject({ ok: true, url: expect.stringContaining("/v1/media/files/") });
  expect(usage.prompt_tokens).toBe(20);
});

it("names the missing model and downloads it only after the user has answered", async () => {
  const download = use("openmesh_download_model", { kind: "image" });
  const { ask, calls, chats } = await publish(
    [
      [use("openmesh_create_image", { prompt: "a cat" })],
      // A hasty model tries to download without asking.
      [download],
      [{ content: "Posso baixar?" }],
      // It tries the image again before downloading. That must not count as a new question.
      [use("openmesh_create_image", { prompt: "a cat" })],
      [download],
      [{ content: "Baixando." }],
    ],
    false,
  );
  const first = await ask(["desenhe um gato"]);
  expect(first.choices[0].message.content).toBe("Posso baixar?");
  for (const wire of chats.slice(1))
    expect(reply(wire)).toMatchObject({
      reason: "not_installed",
      model: "Model z",
      download_gb: 6.5,
      license: "MIT",
    });
  expect(calls).not.toContain("/motor/audio/preparar");
  await ask(["desenhe um gato", "Posso baixar?", "pode"]);
  expect(calls.filter((path) => path === "/motor/audio/preparar")).toHaveLength(1);
  expect(reply(chats.at(-1))).toMatchObject({ ok: true, status: "download_started" });
});

it("keeps a remote key to its own models and never downloads for it", async () => {
  const remote = { "x-forwarded-for": "100.64.0.9" };
  const draw = [use("openmesh_create_image", { prompt: "a cat" })];
  const ok = [{ content: "ok" }];
  const { ask, chats, images, state } = await publish([draw, ok, draw, ok]);
  await ask(["gato"], {}, remote);
  expect(reply(chats[1])).toMatchObject({ reason: "not_allowed" });
  state.installed = false;
  await ask(["gato"], {}, remote);
  expect(reply(chats[3])).toMatchObject({ reason: "not_available" });
  expect(images).toEqual([]);
  const allowed = await publish([draw], true, ["big", "z-image-turbo"]);
  const { choices } = await allowed.ask(["gato"], {}, { ...remote, "x-forwarded-proto": "https" });
  expect(choices[0].message.content).toContain("(https://127.0.0.1");
  expect(allowed.images).toHaveLength(1);
});

it("leaves the client's own calls alone and stays out of requests that cannot use it", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object" } } }];
  const { ask, calls, chats } = await publish([
    [use("openmesh_create_image", { prompt: "a cat" }), use("read", {}, 1)],
    [{ content: "a" }],
    [{ content: "b" }],
    [{ content: "c" }],
  ]);
  const { choices } = await ask(["gato"], { tools });
  expect(choices[0]).toMatchObject({
    finish_reason: "tool_calls",
    message: { tool_calls: [{ function: { name: "read" } }] },
  });
  expect(calls).not.toContain("/v1/images/generations");
  await ask(["gato"], { tool_choice: "none" });
  await ask(["título"], { max_tokens: 50 });
  await ask(["gato"], { response_format: { type: "json_object" } });
  expect(chats[0]?.tools).toHaveLength(4);
  expect(chats.slice(1).map((wire) => wire.tools)).toEqual([undefined, undefined, undefined]);
});

it("makes room for the voice model only on a full card", async () => {
  const say = [use("openmesh_speak", { text: "Olá", language: "Portuguese" })];
  const { ask, calls, state } = await publish([say, say]);
  const { choices } = await ask(["diga olá"]);
  const [, url = ""] = /\[.+\]\((.+\.wav)\)/.exec(choices[0].message.content) ?? [];
  expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(WAV);
  expect(calls).not.toContain("/motor/modelos/descarregar");
  state.free = 900;
  await ask(["diga olá"]);
  expect(calls.slice(-3)).toEqual([
    "/motor/modelos/descarregar",
    "/v1/audio/speech",
    "/motor/audio/descarregar",
  ]);
});

it("offers the tools to agents on the router, and to nobody else", async () => {
  const engine = await ignis([[{ content: "oi" }], [use("openmesh_create_image", { prompt: "a cat" })]]);
  const server = await startServer({
    config: configSchema.parse({
      server: { port: 0 },
      credentials: [
        { id: "cloud", provider: "openai-compatible", tier: "free", baseUrl: `${engine.origin}/v1` },
      ],
      profiles: { "mesh-go": { mode: "direct", lockedModel: { credential: "cloud", model: "any" } } },
    }),
    env: {},
    modelTools: engine.modelTools,
  });
  close.push(server.close);
  const ask = async (extra: object) =>
    (
      await fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "mesh-go", messages: [{ role: "user", content: "gato" }], ...extra }),
      })
    ).text();
  expect(await ask({})).toContain("oi");
  expect(engine.chats[0]?.tools).toBeUndefined();
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object" } } }];
  const [url = ""] = /http[^)]+\.png/.exec(await ask({ tools })) ?? [];
  expect((await fetch(url)).status).toBe(200);
});
