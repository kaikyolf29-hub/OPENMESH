/**
 * End-to-end (F1-11): official OpenAI SDK -> OpenMesh server (startServer, what `om serve` runs)
 * -> mock providers answering 429 / 503 / stream -> fallback -> response with the virtual id.
 */
import { setLocale } from "@openmesh/i18n";
import OpenAI from "openai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NormalizedChatRequest } from "../src/contracts/index.js";
import { silentLogger } from "../src/logging/index.js";
import { type RunningServer, startServer } from "../src/server/index.js";
import { makeConfig, mockAdapter, textChunks } from "./helpers.js";

const config = makeConfig({
  server: { exposeEffortVariants: true },
  credentials: [
    { id: "groq", provider: "mock", tier: "free" },
    { id: "nim", provider: "mock", tier: "free" },
    { id: "ignis", provider: "mock", tier: "local" },
    { id: "claude", provider: "mock", tier: "paid" },
  ],
  profiles: {
    "modal-m1.0-pro": {
      mode: "priority",
      candidates: [
        { credential: "groq", model: "free-a" },
        { credential: "nim", model: "free-b" },
        { credential: "ignis", model: "local-c" },
      ],
    },
    "titan-t1-ultra": {
      mode: "priority",
      candidates: [{ credential: "claude", model: "frontier-x" }],
    },
  },
});

const adapter = mockAdapter("mock", {
  "free-a": [{ fail: 429, headers: { "retry-after": "1" } }],
  "free-b": [{ fail: 503 }],
  "local-c": [{ chunks: textChunks("Hello from the third candidate") }],
  "frontier-x": [
    {
      chunks: [
        { type: "text", text: "Let me check." },
        { type: "tool_call", index: 0, id: "call_1", name: "get_weather", argumentsDelta: '{"city":' },
        { type: "tool_call", index: 0, argumentsDelta: '"Recife"}' },
        { type: "usage", usage: { inputTokens: 20, outputTokens: 9 } },
        { type: "done", finishReason: "tool_calls" },
      ],
    },
  ],
});

let server: RunningServer;
let client: OpenAI;

beforeAll(async () => {
  server = await startServer({
    config,
    env: {},
    port: 0,
    host: "127.0.0.1",
    adapters: [adapter],
    logger: silentLogger,
    router: { sameCandidateRetries: 0 },
  });
  client = new OpenAI({ baseURL: `${server.url}/v1`, apiKey: "unused-locally", maxRetries: 0 });
});

afterAll(async () => {
  await server.close();
});

describe("OpenAI SDK against om serve", () => {
  it("lists the three virtual models with line and efforts, plus effort variants", async () => {
    const page = await client.models.list();
    const ids = page.data.map((m) => m.id);
    expect(ids.slice(0, 1)).toEqual(["modal-m1.0-pro"]);
    expect(ids).toContain("titan-t1-ultra");
    expect(ids).toContain("studio-v1-max");
    expect(ids).toContain("modal-m1.0-pro:deep");
    expect(ids).not.toContain("studio-v1-max:deep");
    const modal = page.data.find((m) => m.id === "modal-m1.0-pro") as unknown as {
      openmesh: Record<string, unknown>;
    };
    expect(modal.openmesh).toMatchObject({
      line: "free",
      efforts: ["instant", "balanced", "deep", "max"],
      name: "Modal M1.0 Pro",
    });
  });

  it("non-streaming: 429 then 503 then success, model stays virtual", async () => {
    // Fresh circuit state per test.
    server.router.breaker.recordSuccess("groq");
    server.router.breaker.recordSuccess("nim");
    server.router.quota.markExhausted("groq", 0);
    const { data, response } = await client.chat.completions
      .create({ model: "modal-m1.0-pro", messages: [{ role: "user", content: "Say hi" }] })
      .withResponse();
    expect(data.model).toBe("modal-m1.0-pro");
    expect(data.choices[0]?.message.content).toBe("Hello from the third candidate");
    expect(data.choices[0]?.finish_reason).toBe("stop");
    expect(data.usage).toMatchObject({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
    expect(response.headers.get("x-openmesh-provider")).toBe("mock");
    expect(response.headers.get("x-openmesh-model")).toBe("local-c");
    expect(response.headers.get("x-openmesh-effort")).toBe("balanced");
  });

  it("streaming: falls back before the first token and streams with the virtual id", async () => {
    const stream = await client.chat.completions.create({
      model: "modal-m1.0-pro:instant",
      messages: [{ role: "user", content: "Say hi" }],
      stream: true,
      stream_options: { include_usage: true },
    });
    let text = "";
    const models = new Set<string>();
    let finish: string | null = null;
    let usage: unknown;
    for await (const chunk of stream) {
      models.add(chunk.model);
      text += chunk.choices[0]?.delta.content ?? "";
      finish = chunk.choices[0]?.finish_reason ?? finish;
      if (chunk.usage) usage = chunk.usage;
    }
    expect(text).toBe("Hello from the third candidate");
    expect([...models]).toEqual(["modal-m1.0-pro:instant"]);
    expect(finish).toBe("stop");
    expect(usage).toMatchObject({ total_tokens: 15 });
  });

  it("streams tool calls that the SDK can reassemble", async () => {
    const stream = client.chat.completions.stream({
      model: "titan-t1-ultra",
      messages: [{ role: "user", content: "Weather in Recife?" }],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            parameters: { type: "object", properties: { city: { type: "string" } } },
          },
        },
      ],
    });
    const final = await stream.finalChatCompletion();
    expect(final.model).toBe("titan-t1-ultra");
    expect(final.choices[0]?.finish_reason).toBe("tool_calls");
    expect(final.choices[0]?.message.tool_calls?.[0]).toMatchObject({
      id: "call_1",
      type: "function",
      function: { name: "get_weather", arguments: '{"city":"Recife"}' },
    });
  });

  it("resolves effort from the header over the model suffix", async () => {
    const { response } = await client.chat.completions
      .create(
        {
          model: "titan-t1-ultra:instant",
          messages: [{ role: "user", content: "x" }],
          reasoning_effort: "low",
        },
        { headers: { "X-OpenMesh-Effort": "max" } },
      )
      .withResponse();
    expect(response.headers.get("x-openmesh-effort")).toBe("max");
  });

  it("returns OpenAI-shaped errors with translated messages", async () => {
    const unknown = await client.chat.completions
      .create({ model: "gpt-4o", messages: [{ role: "user", content: "x" }] })
      .catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(OpenAI.NotFoundError);
    expect((unknown as InstanceType<typeof OpenAI.NotFoundError>).code).toBe("model_not_found");
    expect((unknown as Error).message).toContain("modal-m1.0-pro");

    const media = await client.chat.completions
      .create({ model: "studio-v1-max", messages: [{ role: "user", content: "x" }] })
      .catch((e: unknown) => e);
    expect(media).toBeInstanceOf(OpenAI.BadRequestError);

    const empty = await client.chat.completions
      .create({ model: "modal-m1.0-pro", messages: [] })
      .catch((e: unknown) => e);
    expect(empty).toBeInstanceOf(OpenAI.BadRequestError);
    expect((empty as Error).message).toContain('"messages"');

    setLocale("pt");
    try {
      const pt = await client.chat.completions
        .create({ model: "modal-m1.0-pro", messages: [] })
        .catch((e: unknown) => e);
      expect((pt as Error).message).toContain('Corpo do pedido inválido: o campo "messages"');
    } finally {
      setLocale("en");
    }
  });
});

describe("server auth and failures", () => {
  it("requires the bearer key when server.apiKeyEnv is set", async () => {
    const secured = await startServer({
      config: makeConfig({ ...config, server: { apiKeyEnv: "OPENMESH_TEST_KEY" } }),
      env: { OPENMESH_TEST_KEY: "local-secret-123456" },
      port: 0,
      host: "127.0.0.1",
      adapters: [adapter],
      logger: silentLogger,
    });
    try {
      const bad = new OpenAI({ baseURL: `${secured.url}/v1`, apiKey: "wrong", maxRetries: 0 });
      await expect(bad.models.list()).rejects.toBeInstanceOf(OpenAI.AuthenticationError);
      const good = new OpenAI({ baseURL: `${secured.url}/v1`, apiKey: "local-secret-123456", maxRetries: 0 });
      expect((await good.models.list()).data.length).toBeGreaterThan(0);
    } finally {
      await secured.close();
    }
  });

  it("answers 503 with Retry-After when every provider is paused, and reports status", async () => {
    const lonely = makeConfig({
      credentials: [{ id: "only", provider: "mock", tier: "free" }],
      profiles: { "modal-m1.0-pro": { candidates: [{ credential: "only", model: "free-b" }] } },
    });
    const s = await startServer({
      config: lonely,
      env: {},
      port: 0,
      host: "127.0.0.1",
      adapters: [adapter],
      logger: silentLogger,
      router: { sameCandidateRetries: 0 },
    });
    try {
      const c = new OpenAI({ baseURL: `${s.url}/v1`, apiKey: "x", maxRetries: 0 });
      // Three 503s open the circuit (failure threshold 3).
      for (let i = 0; i < 3; i++) {
        await c.chat.completions
          .create({ model: "modal-m1.0-pro", messages: [{ role: "user", content: "x" }] })
          .catch(() => undefined);
      }
      const res = await fetch(`${s.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "modal-m1.0-pro", messages: [{ role: "user", content: "x" }] }),
      });
      expect(res.status).toBe(503);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("no_candidates");

      const status = (await (await fetch(`${s.url}/openmesh/status`)).json()) as {
        credentials: { id: string; circuit: { state: string } }[];
      };
      expect(status.credentials[0]).toMatchObject({ id: "only", circuit: { state: "open" } });
    } finally {
      await s.close();
    }
  });

  it("reports the usage of every attempt after a mid-stream provider switch", async () => {
    const usage = { type: "usage" as const, usage: { inputTokens: 10, outputTokens: 5 } };
    const switching = mockAdapter("mock", {
      big: [{ chunks: [{ type: "text", text: "one " }, usage, { type: "text", text: "two" }], failAfter: 2 }],
      small: [{ chunks: textChunks("two") }],
    });
    const cfg = makeConfig({
      credentials: [
        { id: "paid", provider: "mock", tier: "paid" },
        { id: "free", provider: "mock", tier: "free" },
      ],
      profiles: { "titan-t1-ultra": { candidates: [{ credential: "paid", model: "big" }] } },
    });
    const s = await startServer({
      config: cfg,
      env: {},
      port: 0,
      host: "127.0.0.1",
      adapters: [switching],
      logger: silentLogger,
      hooks: {
        onStreamFailure: async (ctx) => ({
          candidate: { credentialId: "free", provider: "mock", model: "small", tier: "free" },
          request: { ...(ctx.request as NormalizedChatRequest), model: "small" },
        }),
      },
    });
    try {
      const c = new OpenAI({ baseURL: `${s.url}/v1`, apiKey: "x", maxRetries: 0 });
      const done = await c.chat.completions.create({
        model: "titan-t1-ultra",
        messages: [{ role: "user", content: "x" }],
      });
      expect(done.choices[0]?.message.content).toBe("one two");
      expect(done.usage).toMatchObject({ prompt_tokens: 20, completion_tokens: 10 });

      const stream = await c.chat.completions.create({
        model: "titan-t1-ultra",
        messages: [{ role: "user", content: "x" }],
        stream: true,
        stream_options: { include_usage: true },
      });
      let streamed: OpenAI.CompletionUsage | undefined | null;
      for await (const part of stream) if (part.usage) streamed = part.usage;
      expect(streamed).toMatchObject({ prompt_tokens: 20, completion_tokens: 10 });
    } finally {
      await s.close();
    }
  });

  it("answers in the language set in the config", async () => {
    const s = await startServer({
      config: makeConfig({ ...config, locale: "pt" }),
      env: {},
      port: 0,
      host: "127.0.0.1",
      adapters: [adapter],
      logger: silentLogger,
    });
    try {
      const res = await fetch(`${s.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "modal-m1.0-pro", messages: [] }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { message: string } }).error.message).toContain(
        "Corpo do pedido inválido",
      );
    } finally {
      await s.close();
      setLocale("en");
    }
  });

  it("sends an SSE error event when the stream breaks after the first token", async () => {
    const broken = mockAdapter("mock", { m: [{ chunks: textChunks("one two three"), failAfter: 1 }] });
    const cfg = makeConfig({
      credentials: [{ id: "k", provider: "mock", tier: "free" }],
      profiles: { "modal-m1.0-pro": { candidates: [{ credential: "k", model: "m" }] } },
    });
    const s = await startServer({
      config: cfg,
      env: {},
      port: 0,
      host: "127.0.0.1",
      adapters: [broken],
      logger: silentLogger,
    });
    try {
      const res = await fetch(`${s.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "modal-m1.0-pro",
          stream: true,
          messages: [{ role: "user", content: "x" }],
        }),
      });
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(res.headers.get("x-openmesh-model")).toBe("m");
      const body = await res.text();
      expect(body).toContain('"content":"one "');
      expect(body).toContain('"code":"stream_interrupted"');
      expect(body.trim().endsWith("data: [DONE]")).toBe(true);
    } finally {
      await s.close();
    }
  });
});
