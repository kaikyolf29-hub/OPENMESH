import { afterEach, describe, expect, it } from "vitest";
import type { InspectorEvent, InspectorStatus, ProInspector } from "../src/contracts/index.js";
import { silentLogger } from "../src/logging/index.js";
import { type RunningServer, startServer } from "../src/server/index.js";
import { makeConfig, mockAdapter, textChunks } from "./helpers.js";

const config = makeConfig({
  privacy: { noTraining: false },
  credentials: [
    { id: "groq-main", provider: "mock", tier: "free", label: "Groq" },
    { id: "local", provider: "mock", tier: "local" },
  ],
  profiles: {
    "mesh-go": {
      mode: "priority",
      candidates: [
        { credential: "groq-main", model: "free-a" },
        { credential: "local", model: "local-b" },
      ],
    },
  },
});

let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(pro?: ProInspector) {
  const adapter = mockAdapter("mock", {
    "free-a": [{ fail: 503 }],
    "local-b": [{ chunks: textChunks("hello") }],
  });
  server = await startServer({
    config,
    env: {},
    port: 0,
    logger: silentLogger,
    adapters: [adapter],
    router: { sameCandidateRetries: 0 },
    ...(pro ? { pro: { hooks: {}, inspector: pro } } : {}),
  });
  return server;
}

const chat = (s: RunningServer) =>
  fetch(`${s.url}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "mesh-go", messages: [{ role: "user", content: "hi" }] }),
  });

/** Reads SSE events from `/openmesh/events` until `count` events arrived. */
async function readEvents(s: RunningServer, count: number, during: () => Promise<unknown>) {
  const controller = new AbortController();
  const res = await fetch(`${s.url}/openmesh/events`, { signal: controller.signal });
  expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const events: InspectorEvent[] = [];
  let buffer = "";
  let started = false;
  while (events.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf("\n\n");
    while (cut >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = block.split("\n").find((line) => line.startsWith("data: "));
      if (data) events.push(JSON.parse(data.slice(6)) as InspectorEvent);
      cut = buffer.indexOf("\n\n");
    }
    if (!started && events.length > 0) {
      started = true;
      await during();
    }
  }
  controller.abort();
  return events;
}

describe("Inspector API", () => {
  it("discovers models with the selected saved credential and omits upstream errors", async () => {
    const adapter = mockAdapter("mock", {});
    const secret = "catalog-test-private-key";
    server = await startServer({
      config: makeConfig({
        credentials: [
          { id: "personal", provider: "mock", tier: "free", apiKeyEnv: "CATALOG_API_KEY" },
          { id: "broken", provider: "mock", tier: "free" },
          { id: "media", provider: "fal", tier: "paid" },
        ],
      }),
      env: { CATALOG_API_KEY: secret },
      port: 0,
      logger: silentLogger,
      adapters: [
        {
          ...adapter,
          async listModels(credential) {
            if (credential.id !== "personal") throw Error(secret);
            expect(await credential.getSecret?.()).toBe(secret);
            return ["a", "a", "b"].map((id) => ({ id, provider: "mock" }));
          },
        },
      ],
    });
    const url = `${server.url}/openmesh/providers/models`;
    expect(await (await fetch(`${url}?id=personal`)).json()).toEqual({ data: ["a", "b"] });
    const failed = await fetch(`${url}?id=broken`);
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain(secret);
    expect((await fetch(`${url}?id=missing`)).status).toBe(404);
    expect((await fetch(url)).status).toBe(400);
    expect(await (await fetch(`${url}?id=media`)).json()).toEqual({
      data: expect.arrayContaining(["fal-ai/kling-video/v2.6/pro/text-to-video"]),
    });
  });

  it("reports status with health, latency and data policy", async () => {
    const s = await start();
    await chat(s);
    const status = (await (await fetch(`${s.url}/openmesh/status`)).json()) as InspectorStatus;
    expect(status).toMatchObject({ name: "OpenMesh", pro: false, privacy: { noTraining: false } });
    const byId = Object.fromEntries(status.providers.map((p) => [p.id, p]));
    expect(byId["groq-main"]).toMatchObject({
      label: "Groq",
      health: "online",
      circuit: { state: "closed" },
    });
    expect(byId.local?.latencyMs).toBeTypeOf("number");
  });

  it("lists the provider catalog with data policies", async () => {
    const s = await start();
    const { data } = (await (await fetch(`${s.url}/openmesh/providers`)).json()) as {
      data: { id: string; dataPolicy?: { training: string } }[];
    };
    expect(data.find((p) => p.id === "groq")?.dataPolicy?.training).toBe("no");
    expect(data.find((p) => p.id === "deepseek")?.dataPolicy?.training).toBe("yes");
  });

  it("streams status first, then the live request events", async () => {
    const s = await start();
    const events = await readEvents(s, 3, async () => {
      await (await chat(s)).json();
    });
    expect(events.map((e) => e.type)).toEqual(["status", "request.start", "request.end"]);
    const startEvent = events.find((e) => e.type === "request.start");
    expect(startEvent).toMatchObject({ provider: "mock", model: "local-b", virtualModel: "mesh-go" });
    const end = events.find((e) => e.type === "request.end");
    expect(end).toMatchObject({ record: { status: "ok", finalModel: "local-b" } });
  });

  it("answers 404 pro_unavailable without the Pro package", async () => {
    const s = await start();
    for (const path of ["/openmesh/usage", "/openmesh/budgets", "/openmesh/license"]) {
      const res = await fetch(`${s.url}${path}`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("pro_unavailable");
    }
  });

  it("validates queries and passes them to the Pro package", async () => {
    const calls: unknown[] = [];
    const pro: ProInspector = {
      isActive: () => true,
      usage: async (q) => {
        calls.push(q);
        return { data: [] };
      },
      summary: async (q) => {
        calls.push(q);
        return { groupBy: q.groupBy, totals: emptyTotals, groups: [] };
      },
      budgets: async () => [],
      setBudgets: async () => {
        throw { status: 400, code: "invalid_budget", messageKey: "pro.error.required" };
      },
      license: async () => ({ state: "inactive" }),
      activateLicense: async () => {
        throw { status: 402, code: "pro_required", messageKey: "pro.error.required" };
      },
    };
    const s = await start(pro);
    expect((await fetch(`${s.url}/openmesh/usage?limit=999`)).status).toBe(400);
    expect((await fetch(`${s.url}/openmesh/usage/summary`)).status).toBe(400);
    const ok = await fetch(`${s.url}/openmesh/usage?limit=10&virtualModel=titan-t1-ultra&status=ok`);
    expect(ok.status).toBe(200);
    await fetch(`${s.url}/openmesh/usage/summary?groupBy=day&tzOffsetMinutes=-180`);
    expect(calls).toEqual([
      { limit: 10, virtualModel: "mesh-pro", status: "ok" },
      { groupBy: "day", tzOffsetMinutes: -180 },
    ]);
    const put = await fetch(`${s.url}/openmesh/budgets`, {
      method: "PUT",
      body: JSON.stringify({ data: [] }),
    });
    expect(put.status).toBe(400);
    expect(((await put.json()) as { error: { code: string } }).error.code).toBe("invalid_budget");
    const activate = await fetch(`${s.url}/openmesh/license`, {
      method: "POST",
      body: JSON.stringify({ key: "x" }),
    });
    expect(activate.status).toBe(402);
    const status = (await (await fetch(`${s.url}/openmesh/status`)).json()) as InspectorStatus;
    expect(status.pro).toBe(true);
  });
});

const emptyTotals = { requests: 0, failed: 0, tokensIn: 0, tokensOut: 0, costMicros: 0, savedMicros: 0 };
