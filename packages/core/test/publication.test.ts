import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import {
  type Grant,
  keyDigest,
  type MediaExecutor,
  PublicationJobs,
  publicationHostAllowed,
  publicationInventory,
  startPublishedServer,
  verifyBackend,
} from "../src/index.js";
import { DeviceQueue } from "../src/server/device-queue.js";
import { modelEntry } from "../src/server/published.js";

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(close.splice(0).map((fn) => fn()));
});

function glb() {
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "fixture" }],
  });
  const bytes = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const out = Buffer.alloc(20 + bytes.length);
  out.write("glTF");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(bytes.length, 12);
  out.write("JSON", 16);
  bytes.copy(out, 20);
  return out;
}
async function setup() {
  const a = randomUUID(),
    b = randomUUID(),
    c = randomUUID();
  const data = [{ id: "arquivo/Qwen", ignis: { nome: "Qwen" } }];
  const local: MediaExecutor = {
    id: "local/mesh",
    name: "Mesh",
    kind: "3d",
    external: false,
    memoryMiB: 1,
    device: "gpu0",
    requiresImage: true,
    run: vi.fn(async () => glb()),
  };
  const paid = { ...local, external: true, id: "external/mesh", run: vi.fn(async () => glb()) };
  const grants: Grant[] = [
    { digest: keyDigest(a), models: ["arquivo/Qwen", "local/mesh"] },
    { key: b, models: [], allLocal: true },
    { key: c, models: [paid.id] },
  ];
  const jobs = new PublicationJobs();
  const server = await startPublishedServer(
    { host: "127.0.0.1", port: 0, grants, executors: [local, paid], jobs },
    "http://127.0.0.1:11470",
    async () => Response.json({ data }),
  );
  close.push(server.close);
  const call = (
    key: string,
    path: string,
    body?: object,
    method = body ? "POST" : "GET",
    idempotency?: string,
  ) =>
    fetch(`${server.url}/v1/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        ...(idempotency && { "Idempotency-Key": idempotency }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  const models = async (key: string) =>
    (
      (await (await call(key, "models")).json()) as {
        data: { id: string; openmesh: { price_micros: number | null } }[];
      }
    ).data;
  const input = {
    kind: "3d",
    model: local.id,
    inputs: [
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    ],
  };
  return { call, models, data, a, b, c, grants, local, paid, input, jobs };
}

it("uses opaque ids, live local grants and explicitly opted-in paid destinations", async () => {
  const { models, data, a, b, c, call, grants, paid } = await setup();
  grants[0]?.models.splice(1);
  expect(await models(a)).toMatchObject([
    { id: "arquivo/Qwen", openmesh: { kind: "chat", name: "Qwen", processing: "local" } },
  ]);
  grants[0]?.models.push("local/mesh");
  data.push({ id: "arquivo/second", ignis: { nome: "Second" } });
  expect((await models(a)).map((m) => m.id)).toEqual(["arquivo/Qwen", "local/mesh"]);
  expect((await models(b)).map((m) => m.id)).toEqual(["arquivo/Qwen", "arquivo/second", "local/mesh"]);
  expect(await models(c)).toMatchObject([{ id: paid.id, openmesh: { billing: "paid", price_micros: null } }]);
  expect((await call(a, "models/arquivo%2FQwen")).status).toBe(200);
  data.shift();
  expect((await models(a)).map((m) => m.id)).toEqual(["local/mesh"]);
  expect((await models(b)).map((m) => m.id)).toEqual(["arquivo/second", "local/mesh"]);
  expect((await call(a, "chat/completions", { model: "arquivo/second" })).status).toBe(404);
  expect((await call(a, "motor/estado")).status).toBe(404);
});
it("checks key and model for reference-only requests, reconnects, downloads, cancellation and revocation", async () => {
  const { a, b, call, input, grants, local, paid } = await setup();
  const response = await call(a, "media/jobs", input);
  expect(response.status).toBe(202);
  const { id } = (await response.json()) as { id: string };
  const path = `media/jobs/${id}`;
  await vi.waitFor(async () =>
    expect(await (await call(a, path)).json()).toMatchObject({
      status: "succeeded",
      model: local.id,
      duration_ms: expect.any(Number),
    }),
  );
  for (const [suffix, method] of [
    ["", "GET"],
    ["", "DELETE"],
    ["/result", "GET"],
  ])
    expect((await call(b, path + suffix, undefined, method)).status).toBe(404);
  const artifact = await call(a, `${path}/result`);
  expect(artifact.headers.get("content-type")).toBe("model/gltf-binary");
  expect(Buffer.from(await artifact.arrayBuffer())).toEqual(glb());
  grants[0]?.models.pop();
  expect((await call(a, path)).status).toBe(404);
  grants.shift();
  expect((await call(a, `${path}/result`)).status).toBe(401);
  expect((await call(b, "models")).status).toBe(200);
  expect(paid.run).not.toHaveBeenCalled();
});
it("never forwards routing parameters or falls back to a paid executor", async () => {
  const { call, b, input, local, paid } = await setup();
  for (const extra of [
    { params: { url: "https://invalid.example" } },
    { credential_id: "other" },
    { provider_model: "other" },
    { inputs: ["https://invalid.example"] },
    { inputs: [] },
  ]) {
    expect((await call(b, "media/jobs", { ...input, ...extra })).status).toBe(400);
  }
  expect((await call(b, "media/jobs", { ...input, model: paid.id })).status).toBe(404);
  expect(local.run).not.toHaveBeenCalled();
  local.run = async () => Buffer.from("broken");
  const job = (await (await call(b, "media/jobs", input)).json()) as { id: string };
  await vi.waitFor(async () =>
    expect(await (await call(b, `media/jobs/${job.id}`)).json()).toMatchObject({ status: "failed" }),
  );
  expect(paid.run).not.toHaveBeenCalled();
});
it("cancels only the owner's active job and returns the device slot", async () => {
  const { call, b, input, local, jobs } = await setup();
  local.run = (_, signal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const job = (await (await call(b, "media/jobs", input)).json()) as { id: string };
  expect(await (await call(b, `media/jobs/${job.id}`, undefined, "DELETE")).json()).toMatchObject({
    status: "cancelled",
  });
  await vi.waitFor(() => expect(jobs.status().gpu0?.active).toBe(0));
});
it("limits memory, releases cancelled waiters and holds a slot while streaming", async () => {
  const device = new DeviceQueue(1, 1, 100);
  const ctrl = new AbortController();
  const r = await device.stream(ctrl.signal, 90, async () => new Response("ok"));
  const waiter = new AbortController();
  const queued = device.acquire(waiter.signal, 80);
  await expect(device.acquire(ctrl.signal, 10)).rejects.toThrow("queue_full");
  await expect(device.acquire(ctrl.signal, 101)).rejects.toThrow("memory_limit");
  waiter.abort();
  await expect(queued).rejects.toThrow();
  expect(device.status.active).toBe(1);
  expect(await r.text()).toBe("ok");
  expect(device.status).toMatchObject({ reservedMiB: 0, active: 0, queued: 0 });
  expect(["0.0.0.0", "8.8.8.8", "::", "example.org"].some(publicationHostAllowed)).toBe(false);
});

it("shares inventory across clients, excludes unavailable models and omits paths and credentials", async () => {
  const inspect = async () => ({
    installed: [
      {
        id: "local/q",
        arquivo: "private/q.gguf",
        visao: true,
        video: true,
        velocidades: [{ variante: "cpu", geracao_tps: 10 }],
      },
      { id: "missing", existe: false },
      { id: "blocked", uso_comercial: "nao" },
      { id: "other", arquivo: "file.xyz" },
      { id: "big", memoria_ram_mb: 1000 },
    ],
    state: { somente_uso_comercial: true, modelos_carregados: [{ id: "local/q", motor: "cpu" }] },
    backends: { ordem: ["cpu"] },
  });
  const request = async () =>
    Response.json({
      data: [
        { id: "local/q", ignis: { carregado: true, cache_kv: "q8" } },
        { id: "other" },
        { id: "blocked" },
        { id: "big" },
        { id: "voice", ignis: { tipo: "voz" } },
        { id: "voice-nc", ignis: { tipo: "voz", uso_comercial: "nao" } },
      ],
    });
  const { rows, entries } = await publicationInventory(
    {
      host: "127.0.0.1",
      port: 0,
      grants: [],
      inspect,
      jobs: new PublicationJobs({ ignis: { memoryMiB: 100 } }),
    },
    "http://127.0.0.1:1",
    request,
  );
  expect(entries.map((m) => m.id)).toEqual(["local/q", "voice"]);
  expect(entries[0]?.openmesh).toMatchObject({
    backend: "cpu",
    capabilities: ["chat", "vision", "video"],
    input_formats: ["text", "image", "video"],
    profiles: [{ backend: "cpu", generation_tps: 10 }],
    quality: { kv_cache: "q8" },
  });
  expect(Object.fromEntries(rows.map((x) => [x.id, x.reason]))).toMatchObject({
    missing: "file_unavailable",
    big: "memory_limit",
    blocked: "license_restricted",
    other: "format_unsupported",
    "voice-nc": "license_restricted",
  });
  expect(JSON.stringify({ rows, entries })).not.toContain("private/");
});
it("publishes a model that is split between GPU and RAM with the context it will really open", async () => {
  const id = "hf/Qwen4-35B-A3B";
  const { rows, entries } = await publicationInventory(
    {
      host: "127.0.0.1",
      port: 0,
      grants: [],
      inspect: async () => ({
        installed: [
          { id, arquivo: "q.gguf", encaixe: "dividido", memoria_placa_mb: 7000, memoria_ram_mb: 16_022 },
        ],
        state: {},
        backends: { ordem: ["vulkan"] },
      }),
    },
    "http://127.0.0.1:1",
    async () =>
      Response.json({ data: [{ id, ignis: { contexto_max: 1_048_576, contexto_possivel: 98_304 } }] }),
  );
  expect(rows[0]).toMatchObject({ id, state: "available", reason: null });
  expect(entries[0]?.openmesh).toMatchObject({ kind: "chat", limits: { context: 98_304 } });
});
it("refuses an implicit CPU fallback when an accelerator has been pinned", async () => {
  const call = vi.fn(async (path: string) =>
    path === "/motor/motores"
      ? { ordem: ["gpu", "cpu"], forcado: "gpu" }
      : { modelos_carregados: [{ id: "model", motor: "cpu" }] },
  );
  expect(await verifyBackend(call, "model")).toBe(false);
  expect(call).toHaveBeenCalledWith("/motor/carregar", { modelo: "model" });
});
it("asks media workers only when they are listed or used, and all at once", async () => {
  const { a, b, call, input, local } = await setup();
  let started = 0;
  let open = () => {};
  local.available = vi.fn(async () => {
    started++;
    await new Promise<void>((done) => {
      open = done;
    });
    return true;
  });
  // The worker never answers here. Text must not wait for it.
  const body = { model: "arquivo/Qwen", input: "x", messages: [{ role: "user", content: "x" }] };
  expect((await call(b, "chat/completions", body)).status).toBe(503);
  expect((await call(b, "embeddings", body)).status).toBe(404);
  expect((await call(b, "chat/completions", { ...body, model: local.id })).status).toBe(404);
  const many = await call(b, "chat/completions", { ...body, n: 2 });
  expect([many.status, ((await many.json()) as { error: { param: string } }).error.param]).toEqual([
    400,
    "n",
  ]);
  expect(started).toBe(0);
  const job = call(a, "media/jobs", input);
  await vi.waitFor(() => expect(started).toBe(1));
  open();
  expect((await job).status).toBe(202);

  const all = [1, 2, 3].map((n) => ({ ...local, id: `local/m${n}` }));
  const list = publicationInventory(
    { host: "127.0.0.1", port: 0, grants: [], executors: all },
    "http://127.0.0.1:1",
    async () => Response.json({ data: [] }),
  );
  await vi.waitFor(() => expect(started).toBe(4));
  void list.catch(() => {});
});
it("announces the context that a model opens with, not the one it was trained for", () => {
  const context = (ignis: NonNullable<Parameters<typeof modelEntry>[0]["ignis"]>) =>
    modelEntry({ id: "m", ignis })?.openmesh.limits.context;
  const max = { contexto_max: 262_144 };
  expect(context({ ...max, contexto_pedido: null })).toBe(32_768);
  expect(context({ ...max, contexto_pedido: 65_536 })).toBe(65_536);
  expect(context({ contexto_max: 8192, contexto_pedido: null })).toBe(8192);
  expect(context({ ...max, contexto_possivel: 98_304 })).toBe(98_304);
  expect(context({ ...max, contexto_possivel: 98_304, contexto_carregado: 12_288, carregado: true })).toBe(
    12_288,
  );
  expect(context({})).toBeNull();
});
it("waits minutes for the local engine and never pauses it after failures", async () => {
  const id = "hf/slow-MoE";
  const readiness = { tools: true, reasoning_off: true, reasoning_on: true, fingerprint: "x" };
  let reply = async () => new Response("{}", { status: 503 });
  let calls = 0;
  let sent: Record<string, unknown> = {};
  const key = randomUUID();
  const server = await startPublishedServer(
    {
      host: "127.0.0.1",
      port: 0,
      grants: [{ digest: keyDigest(key), models: [id] }],
      jobs: new PublicationJobs({ ignis: { slots: 2 } }),
    },
    "http://127.0.0.1:11470",
    async (url, init) => {
      if (String(url).endsWith("/models"))
        return Response.json({ data: [{ id, ignis: { carregado: true, readiness } }] });
      sent = JSON.parse(String(init?.body));
      calls++;
      return reply();
    },
  );
  close.push(server.close);
  const ask = () =>
    fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: id, messages: [{ role: "user", content: "x" }], top_k: 20, min_p: 0.05 }),
    });
  for (let i = 0; i < 4; i++) {
    const res = await ask();
    expect(res.status).toBe(503);
    // The error names the model that the client asked for, not the internal one.
    const text = await res.text();
    expect(text).toContain(id);
    expect(text).not.toContain("mesh-go");
  }
  // Settings that only the local engine knows reach it.
  expect(sent).toMatchObject({ top_k: 20, min_p: 0.05 });

  // One real millisecond stands for one second, so this prompt takes over 3 minutes to read.
  const sleep = globalThis.setTimeout;
  const clock = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(((fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
      sleep(fn, ms / 1000, ...args)) as typeof setTimeout);
  calls = 0;
  reply = async () => {
    await new Promise((done) => sleep(done, 200));
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  try {
    // With two slots, the title request that apps send next to the chat is not refused while the chat waits.
    const answers = await Promise.all([ask(), ask()]);
    expect([...answers.map((a) => a.status), calls]).toEqual([200, 200, 2]);
    for (const answer of answers) expect(await answer.text()).toContain("ok");
  } finally {
    clock.mockRestore();
  }
});
it("rejects an over-budget or full device before returning a job id", async () => {
  const jobs = new PublicationJobs({ gpu: { slots: 1, depth: 0, memoryMiB: 10 } });
  const model: MediaExecutor = {
    id: "local/x",
    kind: "3d",
    name: "x",
    device: "gpu",
    memoryMiB: 11,
    external: false,
    run: async () => glb(),
  };
  const input = { kind: "3d" as const, model: model.id, prompt: "x" };
  expect(() => jobs.create("owner", model, input)).toThrow("memory_limit");
  const release = await jobs.device("gpu").acquire(new AbortController().signal);
  expect(() => jobs.create("owner", { ...model, memoryMiB: 0 }, input)).toThrow("queue_full");
  release();
});

it("recovers jobs across reconnects, checks ownership and payload before retry", async () => {
  const { a, b, call, input, local } = await setup();
  const create = (owner: string, payload: object = input) =>
    call(owner, "media/jobs", payload, "POST", "reconnect");
  const [one, two] = await Promise.all([create(a), create(a)]);
  const first = (await one.json()) as { id: string };
  expect(first.id).toBeTruthy();
  expect(await two.json()).toMatchObject({ id: first.id });
  expect(local.run).toHaveBeenCalledTimes(1);
  expect((await create(a, { ...input, prompt: "different" })).status).toBe(409);
  expect(await (await create(b)).json()).not.toMatchObject({ id: first.id });
  expect((await call(b, "media/jobs/" + first.id)).status).toBe(404);
  expect(local.run).toHaveBeenCalledTimes(2);
});
