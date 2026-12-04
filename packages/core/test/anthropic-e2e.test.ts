/**
 * End-to-end (F1-13): official Anthropic SDK -> OpenMesh server (startServer) -> mock providers.
 * Also checks the parts of the Claude Code gateway protocol that the SDK does not exercise:
 * https://code.claude.com/docs/en/llm-gateway-protocol
 */
import Anthropic from "@anthropic-ai/sdk";
import { setLocale } from "@openmesh/i18n";
import OpenAI from "openai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RequestRecord } from "../src/contracts/index.js";
import { silentLogger } from "../src/logging/index.js";
import { omittedContentNote } from "../src/providers/shared/content.js";
import { Router } from "../src/router/index.js";
import { createApp, type RunningServer, startServer } from "../src/server/index.js";
import { credentialsOf, makeConfig, mockAdapter, textChunks } from "./helpers.js";

const config = makeConfig({
  credentials: [
    { id: "free", provider: "mock", tier: "free" },
    { id: "paid", provider: "mock", tier: "paid" },
  ],
  profiles: {
    "modal-m1.0-pro": { candidates: [{ credential: "free", model: "free-a" }] },
    "titan-t1-ultra": { candidates: [{ credential: "paid", model: "frontier-x" }] },
  },
});

const toolTurn = [
  { type: "reasoning" as const, text: "Need the weather." },
  { type: "text" as const, text: "Let me check." },
  { type: "tool_call" as const, index: 0, id: "call_1", name: "get_weather", argumentsDelta: '{"city":' },
  { type: "tool_call" as const, index: 0, argumentsDelta: '"Recife"}' },
  { type: "usage" as const, usage: { inputTokens: 20, outputTokens: 9 } },
  { type: "done" as const, finishReason: "tool_calls" as const },
];

const adapter = mockAdapter("mock", {
  "free-a": [{ chunks: textChunks("Hi from the free line") }],
  "frontier-x": [{ chunks: textChunks("Hello from Titan", { inputTokens: 12, outputTokens: 4 }) }],
  tools: [{ chunks: toolTurn }],
});

let server: RunningServer;
let client: Anthropic;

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
  client = new Anthropic({ baseURL: server.url, apiKey: "unused-locally", maxRetries: 0 });
});

afterAll(async () => {
  await server.close();
});

describe("Anthropic SDK against om serve", () => {
  it("answers a non-streaming message with the virtual id and Anthropic usage", async () => {
    const { data, response } = await client.messages
      .create({ model: "titan-t1-ultra", max_tokens: 256, messages: [{ role: "user", content: "Hi" }] })
      .withResponse();
    expect(data).toMatchObject({
      type: "message",
      role: "assistant",
      model: "titan-t1-ultra",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "Hello from Titan" }],
      usage: { input_tokens: 12, output_tokens: 4 },
    });
    expect(data.id).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(response.headers.get("x-openmesh-model")).toBe("frontier-x");
  });

  it("maps Claude model names through the default aliases (Haiku to the free line)", async () => {
    const haiku = await client.messages
      .create({ model: "claude-haiku-4-5", max_tokens: 64, messages: [{ role: "user", content: "x" }] })
      .withResponse();
    expect(haiku.data.model).toBe("modal-m1.0-pro");
    expect(haiku.response.headers.get("x-openmesh-model")).toBe("free-a");

    const opus = await client.messages
      .create({ model: "claude-opus-4-8", max_tokens: 64, messages: [{ role: "user", content: "x" }] })
      .withResponse();
    expect(opus.data.model).toBe("titan-t1-ultra");
    expect(opus.response.headers.get("x-openmesh-model")).toBe("frontier-x");
  });

  it("streams text with the full event sequence the SDK reassembles", async () => {
    const stream = client.messages.stream({
      model: "titan-t1-ultra",
      max_tokens: 256,
      messages: [{ role: "user", content: "Hi" }],
    });
    const types: string[] = [];
    stream.on("streamEvent", (ev) => types.push(ev.type));
    const final = await stream.finalMessage();
    expect(final.content).toEqual([{ type: "text", text: "Hello from Titan" }]);
    expect(final.model).toBe("titan-t1-ultra");
    expect(final.stop_reason).toBe("end_turn");
    expect(final.usage).toMatchObject({ input_tokens: 12, output_tokens: 4 });
    expect(types[0]).toBe("message_start");
    expect(types.slice(-3)).toEqual(["content_block_stop", "message_delta", "message_stop"]);
  });

  it("streams thinking and tool use that the SDK parses into blocks", async () => {
    const s = await startServer({
      config: makeConfig({
        ...config,
        profiles: { "titan-t1-ultra": { candidates: [{ credential: "paid", model: "tools" }] } },
      }),
      env: {},
      port: 0,
      host: "127.0.0.1",
      adapters: [adapter],
      logger: silentLogger,
    });
    try {
      const c = new Anthropic({ baseURL: s.url, apiKey: "x", maxRetries: 0 });
      const final = await c.messages
        .stream({
          model: "titan-t1-ultra",
          max_tokens: 1024,
          tools: [
            {
              name: "get_weather",
              input_schema: { type: "object", properties: { city: { type: "string" } } },
            },
          ],
          messages: [{ role: "user", content: "Weather in Recife?" }],
        })
        .finalMessage();
      expect(final.stop_reason).toBe("tool_use");
      expect(final.content).toEqual([
        { type: "thinking", thinking: "Need the weather.", signature: "" },
        { type: "text", text: "Let me check." },
        { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Recife" } },
      ]);

      // The client sends the turn back with the tool result; the provider gets normalized messages.
      await c.messages.create({
        model: "titan-t1-ultra",
        max_tokens: 1024,
        system: [
          { type: "text", text: "attribution block" },
          { type: "text", text: "Be helpful.", cache_control: { type: "ephemeral" } },
        ],
        messages: [
          { role: "user", content: "Weather in Recife?" },
          { role: "assistant", content: final.content },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "31°C" }] },
        ],
      });
      const sent = adapter.calls.at(-1)?.request;
      expect(sent?.messages).toEqual([
        { role: "system", content: "attribution block" },
        { role: "system", content: "Be helpful.", cacheHint: true },
        { role: "user", content: "Weather in Recife?" },
        {
          role: "assistant",
          content: "Let me check.",
          toolCalls: [{ id: "call_1", name: "get_weather", arguments: '{"city":"Recife"}' }],
        },
        { role: "tool", toolCallId: "call_1", content: "31°C" },
      ]);
    } finally {
      await s.close();
    }
  });

  it("maps output_config.effort and disabled thinking to OpenMesh efforts", async () => {
    const low = await client.messages
      .create({
        model: "titan-t1-ultra",
        max_tokens: 64,
        messages: [{ role: "user", content: "x" }],
        output_config: { effort: "low" },
      })
      .withResponse();
    expect(low.response.headers.get("x-openmesh-effort")).toBe("instant");

    const noThinking = await client.messages
      .create({
        model: "titan-t1-ultra:max",
        max_tokens: 64,
        messages: [{ role: "user", content: "x" }],
        thinking: { type: "disabled" },
      })
      .withResponse();
    expect(noThinking.response.headers.get("x-openmesh-effort")).toBe("instant");
    expect(adapter.calls.at(-1)?.request.reasoning).toBe(false);

    await client.messages.create({
      model: "titan-t1-ultra",
      max_tokens: 64,
      messages: [{ role: "user", content: "x" }],
      thinking: { type: "adaptive" },
    });
    expect(adapter.calls.at(-1)?.request.reasoning).toBe(true);

    const suffix = await client.messages
      .create({ model: "titan-t1-ultra:deep", max_tokens: 64, messages: [{ role: "user", content: "x" }] })
      .withResponse();
    expect(suffix.response.headers.get("x-openmesh-effort")).toBe("deep");
    expect(suffix.data.model).toBe("titan-t1-ultra:deep");
  });

  it("counts tokens and lists models in the Anthropic format", async () => {
    const count = await client.messages.countTokens({
      model: "titan-t1-ultra",
      messages: [{ role: "user", content: "a".repeat(400) }],
    });
    expect(count.input_tokens).toBeGreaterThanOrEqual(100);

    const models = await client.models.list();
    const titan = models.data.find((m) => m.id === "titan-t1-ultra");
    expect(titan).toMatchObject({ type: "model", display_name: "Titan T1 Ultra" });
    expect(Number.isNaN(Date.parse(titan?.created_at ?? ""))).toBe(false);
  });

  it("returns Anthropic-shaped errors", async () => {
    const unknown = await client.messages
      .create({ model: "gpt-4o", max_tokens: 8, messages: [{ role: "user", content: "x" }] })
      .catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(Anthropic.NotFoundError);
    expect((unknown as InstanceType<typeof Anthropic.NotFoundError>).error).toMatchObject({
      type: "error",
      error: { type: "not_found_error" },
    });

    const empty = await client.messages
      .create({ model: "titan-t1-ultra", max_tokens: 8, messages: [] })
      .catch((e: unknown) => e);
    expect(empty).toBeInstanceOf(Anthropic.BadRequestError);
    expect((empty as Error).message).toContain('"messages"');

    // A PDF reaches the adapter as a document part (each adapter sends it its own way), and a
    // document stored elsewhere (URL) becomes a note: the request goes through either way.
    await client.messages.create({
      model: "titan-t1-ultra",
      max_tokens: 8,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              title: "report.pdf",
              source: { type: "base64", media_type: "application/pdf", data: "JVBE" },
            },
            { type: "document", source: { type: "url", url: "https://example.com/a.pdf" } },
            { type: "text", text: "Summarize it." },
          ],
        },
      ],
    });
    expect(adapter.calls.at(-1)?.request.messages[0]?.content).toEqual([
      { type: "document", mediaType: "application/pdf", data: "JVBE", name: "report.pdf" },
      { type: "text", text: omittedContentNote("document url") },
      { type: "text", text: "Summarize it." },
    ]);

    const media = await client.messages
      .create({ model: "studio-v1-max", max_tokens: 8, messages: [{ role: "user", content: "x" }] })
      .catch((e: unknown) => e);
    expect(media).toBeInstanceOf(Anthropic.BadRequestError);

    const probe = await fetch(`${server.url}/api/hello`, { method: "HEAD" });
    expect(probe.status).toBe(200);
  });
});

describe("Anthropic format: auth and failures", () => {
  it("accepts the key as x-api-key or as a bearer token, and rejects others in Anthropic shape", async () => {
    const secured = await startServer({
      config: makeConfig({ ...config, server: { apiKeyEnv: "OPENMESH_TEST_KEY" } }),
      env: { OPENMESH_TEST_KEY: "local-secret-123456" },
      port: 0,
      host: "127.0.0.1",
      adapters: [adapter],
      logger: silentLogger,
    });
    try {
      const body = {
        model: "titan-t1-ultra",
        max_tokens: 8,
        messages: [{ role: "user" as const, content: "x" }],
      };
      const wrong = new Anthropic({ baseURL: secured.url, apiKey: "wrong", maxRetries: 0 });
      const denied = await wrong.messages.create(body).catch((e: unknown) => e);
      expect(denied).toBeInstanceOf(Anthropic.AuthenticationError);
      expect((denied as InstanceType<typeof Anthropic.AuthenticationError>).error).toMatchObject({
        type: "error",
        error: { type: "authentication_error" },
      });

      const viaApiKey = new Anthropic({ baseURL: secured.url, apiKey: "local-secret-123456", maxRetries: 0 });
      expect((await viaApiKey.messages.create(body)).content[0]).toMatchObject({ type: "text" });
      const viaToken = new Anthropic({
        baseURL: secured.url,
        authToken: "local-secret-123456",
        maxRetries: 0,
      });
      expect((await viaToken.messages.create(body)).content[0]).toMatchObject({ type: "text" });

      // A claude.ai login token in Authorization next to the right x-api-key still passes.
      const both = await fetch(`${secured.url}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer some-claude-ai-login-token",
          "x-api-key": "local-secret-123456",
        },
        body: JSON.stringify(body),
      });
      expect(both.status).toBe(200);

      // The OpenAI SDK keeps working with the same key, and the probe needs no key.
      const openai = new OpenAI({
        baseURL: `${secured.url}/v1`,
        apiKey: "local-secret-123456",
        maxRetries: 0,
      });
      expect((await openai.models.list()).data.length).toBeGreaterThan(0);
      expect((await fetch(`${secured.url}/api/hello`, { method: "HEAD" })).status).toBe(200);
    } finally {
      await secured.close();
    }
  });

  it("asks the client to compact when the conversation does not fit (both formats)", async () => {
    const tooLong = mockAdapter("mock", {
      small: [
        {
          fail: 400,
          body: '{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 250000 tokens > 200000 maximum"}}',
        },
      ],
    });
    const s = await startServer({
      config: makeConfig({
        credentials: [{ id: "k", provider: "mock", tier: "free" }],
        profiles: { "modal-m1.0-pro": { candidates: [{ credential: "k", model: "small" }] } },
      }),
      env: {},
      port: 0,
      host: "127.0.0.1",
      adapters: [tooLong],
      logger: silentLogger,
    });
    try {
      const c = new Anthropic({ baseURL: s.url, apiKey: "x", maxRetries: 0 });
      const err = await c.messages
        .create({ model: "modal-m1.0-pro", max_tokens: 8, messages: [{ role: "user", content: "x" }] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Anthropic.BadRequestError);
      const message = (err as InstanceType<typeof Anthropic.BadRequestError>).error as {
        error: { type: string; message: string };
      };
      expect(message.error.type).toBe("invalid_request_error");
      expect(message.error.message).toContain("capability_rejected: prompt_too_long");
      expect(message.error.message).toContain("prompt is too long");

      // The compatibility markers stay literal in every language; the rest is translated.
      setLocale("pt");
      try {
        const pt = await c.messages
          .create({ model: "modal-m1.0-pro", max_tokens: 8, messages: [{ role: "user", content: "x" }] })
          .catch((e: unknown) => e);
        const ptMessage = (
          (pt as InstanceType<typeof Anthropic.BadRequestError>).error as {
            error: { message: string };
          }
        ).error.message;
        expect(ptMessage).toContain("capability_rejected: prompt_too_long");
        expect(ptMessage).toContain("A conversa ficou longa demais");
      } finally {
        setLocale("en");
      }

      const o = new OpenAI({ baseURL: `${s.url}/v1`, apiKey: "x", maxRetries: 0 });
      const oerr = await o.chat.completions
        .create({ model: "modal-m1.0-pro", messages: [{ role: "user", content: "x" }] })
        .catch((e: unknown) => e);
      expect(oerr).toBeInstanceOf(OpenAI.BadRequestError);
      expect((oerr as InstanceType<typeof OpenAI.BadRequestError>).code).toBe("context_length_exceeded");
    } finally {
      await s.close();
    }
  });

  it("answers 529 overloaded or 429 with retry-after when no provider can answer", async () => {
    const failing = mockAdapter("mock", {
      busy: [{ fail: 503 }],
      limited: [{ fail: 429, headers: { "retry-after": "7" } }],
    });
    const s = await startServer({
      config: makeConfig({
        credentials: [
          { id: "a", provider: "mock", tier: "free" },
          { id: "b", provider: "mock", tier: "paid" },
        ],
        profiles: {
          "modal-m1.0-pro": { candidates: [{ credential: "a", model: "busy" }] },
          "titan-t1-ultra": { candidates: [{ credential: "b", model: "limited" }] },
        },
      }),
      env: {},
      port: 0,
      host: "127.0.0.1",
      adapters: [failing],
      logger: silentLogger,
      router: { sameCandidateRetries: 0 },
    });
    const post = (model: string) =>
      fetch(`${s.url}/v1/messages?beta=true`, {
        method: "POST",
        headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: "user", content: "x" }] }),
      });
    try {
      const overloaded = await post("modal-m1.0-pro");
      expect(overloaded.status).toBe(529);
      expect(await overloaded.json()).toMatchObject({ type: "error", error: { type: "overloaded_error" } });

      const limited = await post("titan-t1-ultra");
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("7");
      expect(await limited.json()).toMatchObject({ type: "error", error: { type: "rate_limit_error" } });
    } finally {
      await s.close();
    }
  });
});

describe("Anthropic format: streaming details", () => {
  const appWith = (
    scripts: Parameters<typeof mockAdapter>[1],
    pingIntervalMs: number,
    records: RequestRecord[] = [],
  ) => {
    const cfg = makeConfig({
      credentials: [{ id: "k", provider: "mock", tier: "free" }],
      profiles: { "modal-m1.0-pro": { candidates: [{ credential: "k", model: "m" }] } },
    });
    const a = mockAdapter("mock", scripts);
    const router = new Router({
      config: cfg,
      adapters: new Map([[a.id, a]]),
      credentials: credentialsOf(cfg),
      logger: silentLogger,
      hooks: {
        afterRequest: async (record) => {
          records.push(record);
        },
      },
    });
    return createApp({ router, logger: silentLogger, pingIntervalMs });
  };
  const streamBody = JSON.stringify({
    model: "modal-m1.0-pro",
    max_tokens: 8,
    stream: true,
    messages: [{ role: "user", content: "x" }],
  });

  it("sends ping events while the model is slow", async () => {
    const app = appWith({ m: [{ chunks: textChunks("slow answer"), delayMs: 40 }] }, 10);
    const res = await app.request("/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: streamBody,
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text.startsWith("event: message_start\n")).toBe(true);
    expect(text.split("event: ping\n").length - 1).toBeGreaterThanOrEqual(3);
    expect(text.trim().endsWith('event: message_stop\ndata: {"type":"message_stop"}')).toBe(true);
  });

  it("sends an SSE error event when the stream breaks after the first token", async () => {
    const app = appWith({ m: [{ chunks: textChunks("one two three"), failAfter: 1 }] }, 10_000);
    const res = await app.request("/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: streamBody,
    });
    const text = await res.text();
    expect(text).toContain('"text":"one "');
    expect(text).toContain("event: error\n");
    expect(text).toContain('"type":"api_error"');
    expect(text).not.toContain("message_stop");
  });

  it("aborts the provider call when the client disconnects mid-stream", async () => {
    const records: RequestRecord[] = [];
    // The provider sends one token and then stays silent until the request is aborted.
    const app = appWith({ m: [{ chunks: textChunks("a b c"), hangAfter: 1 }] }, 10_000, records);
    const res = await app.request("/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: streamBody,
    });
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("text_delta")) seen += decoder.decode((await reader.read()).value);
    await reader.cancel();
    await expect.poll(() => records.map((r) => r.status)).toEqual(["cancelled"]);
  });
});
