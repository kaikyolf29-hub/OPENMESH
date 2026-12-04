import { describe, expect, it } from "vitest";
import type { NormalizedChatRequest } from "../../src/contracts/index.js";
import {
  createOpenAIAdapter,
  createOpenAIWireAdapter,
  failureFromStatus,
  messageFromWire,
  messageToWire,
  parseSse,
  readOpenAIRateLimitHeaders,
  toOpenAIChatBody,
} from "../../src/providers/index.js";
import { chatCompletionBodySchema, toRouteRequest } from "../../src/server/index.js";
import { sseResponse } from "../helpers.js";
import { collectChunks, conversation, cred, fixture } from "./fixtures.js";

describe("OpenAI wire conversion", () => {
  it("round-trips messages, images and tool calls", () => {
    const wire = conversation.map(messageToWire);
    expect(wire[1]?.content).toEqual([
      { type: "text", text: "Weather where this photo was taken?" },
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
    ]);
    expect(wire[2]?.tool_calls).toEqual([
      { id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Recife"}' } },
    ]);
    expect(wire[3]).toEqual({ role: "tool", content: '{"temp":31}', tool_call_id: "call_1" });
    expect(wire.map(messageFromWire)).toEqual(conversation);
  });

  it("builds a streaming body with tools, limits and pass-through extras", () => {
    const req: NormalizedChatRequest = {
      model: "gpt-test",
      messages: conversation,
      tools: [{ name: "get_weather", description: "Weather", parameters: { type: "object" } }],
      toolChoice: { name: "get_weather" },
      maxTokens: 100,
      temperature: 0.2,
      stop: ["END"],
      responseFormat: { type: "json_schema", schema: { type: "object" } },
      extra: { seed: 7 },
    };
    const body = toOpenAIChatBody(req, { stream: true, maxTokensField: "max_completion_tokens" });
    expect(body).toMatchObject({
      model: "gpt-test",
      stream: true,
      stream_options: { include_usage: true },
      tool_choice: { type: "function", function: { name: "get_weather" } },
      max_completion_tokens: 100,
      temperature: 0.2,
      stop: ["END"],
      seed: 7,
      response_format: { type: "json_schema", json_schema: { name: "response", schema: { type: "object" } } },
    });
    expect(body.max_tokens).toBeUndefined();
  });
});

describe("OpenAI adapter streaming", () => {
  it("parses the recorded stream: text, tool call, usage, finish reason", async () => {
    const seen: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
    const adapter = createOpenAIAdapter({
      fetch: async (url, init) => {
        seen.push({
          url: String(url),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          auth: new Headers(init?.headers).get("authorization"),
        });
        return sseResponse(fixture("openai/stream-text-tool.sse"), {
          headers: { "content-type": "text/event-stream", "x-ratelimit-remaining-requests": "99" },
        });
      },
    });
    const out = await collectChunks(
      adapter.chat(
        { model: "gpt-test", messages: conversation },
        cred("openai"),
        new AbortController().signal,
      ),
    );
    expect(seen[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(seen[0]?.auth).toBe("Bearer test-key-not-real-0000");
    expect(out).toEqual({
      text: "Checking the weather.",
      reasoning: "",
      toolCalls: [{ id: "call_abc", name: "get_weather", arguments: '{"city":"Recife"}' }],
      usage: { inputTokens: 42, outputTokens: 17, cachedInputTokens: 8 },
      finish: "tool_calls",
    });
  });

  it("reads reasoning_content and ignores SSE comments", async () => {
    const adapter = createOpenAIWireAdapter({
      id: "compat",
      tier: "free",
      defaultBaseUrl: "http://localhost:9999/v1/",
      fetch: async () => sseResponse(fixture("openai/stream-reasoning.sse"), {}, 5),
    });
    const out = await collectChunks(
      adapter.chat({ model: "m", messages: [] }, cred("compat"), new AbortController().signal),
    );
    expect(out).toMatchObject({ text: "42", reasoning: "Let me think.", finish: "stop" });
  });

  it("fails when the stream ends without a finish reason", async () => {
    const adapter = createOpenAIWireAdapter({
      id: "compat",
      tier: "free",
      defaultBaseUrl: "http://x/v1",
      fetch: async () => sseResponse('data: {"choices":[{"delta":{"content":"cut"}}]}\n\n'),
    });
    await expect(
      collectChunks(adapter.chat({ model: "m", messages: [] }, cred("compat"), new AbortController().signal)),
    ).rejects.toMatchObject({
      name: "ProviderStreamError",
    });
  });

  it("classifies HTTP errors", async () => {
    const respond = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      createOpenAIAdapter({ fetch: async () => new Response(JSON.stringify(body), { status, headers }) });
    const failureFor = async (status: number, body: unknown, headers: Record<string, string> = {}) => {
      const adapter = respond(status, body, headers);
      try {
        await collectChunks(
          adapter.chat({ model: "m", messages: [] }, cred("openai"), new AbortController().signal),
        );
      } catch (err) {
        return adapter.classifyError(err);
      }
      throw new Error("expected failure");
    };
    expect(
      await failureFor(429, { error: { code: "rate_limit_exceeded" } }, { "retry-after": "2" }),
    ).toMatchObject({
      kind: "rate_limit",
      retryAfterMs: 2000,
    });
    expect(
      await failureFor(429, {
        error: { code: "insufficient_quota", message: "You exceeded your current quota" },
      }),
    ).toMatchObject({
      kind: "no_credit",
    });
    expect(await failureFor(401, { error: { code: "invalid_api_key" } })).toMatchObject({
      kind: "auth",
      code: "invalid_api_key",
    });
    expect(await failureFor(503, { error: "overloaded" })).toMatchObject({ kind: "server", httpStatus: 503 });
    expect(await failureFor(400, { error: { message: "bad" } })).toMatchObject({ kind: "bad_request" });
  });

  it("classifies network failures and timeouts", () => {
    const adapter = createOpenAIAdapter();
    expect(adapter.classifyError(new TypeError("fetch failed"))).toMatchObject({
      kind: "unavailable",
      code: "network",
    });
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    expect(adapter.classifyError(timeout)).toMatchObject({ kind: "timeout" });
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(adapter.classifyError(abort)).toMatchObject({ kind: "cancelled" });
  });

  it("maps statuses the router cares about", () => {
    expect(failureFromStatus(402).kind).toBe("no_credit");
    expect(failureFromStatus(403, { body: "billing hard limit reached, add credit" }).kind).toBe("no_credit");
    expect(failureFromStatus(403, { body: "forbidden" }).kind).toBe("auth");
    expect(failureFromStatus(409).kind).toBe("busy");
    expect(failureFromStatus(504).kind).toBe("timeout");
    expect(failureFromStatus(529).kind).toBe("server");
    expect(failureFromStatus(499).kind).toBe("cancelled");
  });
});

describe("rate-limit headers and SSE parsing", () => {
  it("reads x-ratelimit-* headers", () => {
    const now = 1_000_000;
    const snap = readOpenAIRateLimitHeaders(
      new Headers({
        "x-ratelimit-limit-requests": "60",
        "x-ratelimit-remaining-requests": "0",
        "x-ratelimit-reset-requests": "1m30s",
        "x-ratelimit-limit-tokens": "10000",
        "x-ratelimit-remaining-tokens": "9000",
      }),
      now,
    );
    expect(snap).toEqual({
      requestsLimit: 60,
      requestsRemaining: 0,
      tokensLimit: 10000,
      tokensRemaining: 9000,
      resetAt: now + 90_000,
    });
    expect(readOpenAIRateLimitHeaders(new Headers())).toBeUndefined();
  });

  it("waits for the latest reset when both counters are exhausted", () => {
    const now = 1_000_000;
    const snap = readOpenAIRateLimitHeaders(
      new Headers({
        "x-ratelimit-remaining-requests": "0",
        "x-ratelimit-reset-requests": "1s",
        "x-ratelimit-remaining-tokens": "0",
        "x-ratelimit-reset-tokens": "60s",
      }),
      now,
    );
    expect(snap?.resetAt).toBe(now + 60_000);
  });

  it("handles CRLF split across chunks and multi-line data", async () => {
    const text = "event: a\r\ndata: one\r\ndata: two\r\n\r\ndata: three\n\n";
    const events = [];
    for await (const e of parseSse(sseResponse(text, {}, 1).body as ReadableStream<Uint8Array>))
      events.push(e);
    expect(events).toEqual([{ event: "a", data: "one\ntwo" }, { data: "three" }]);
  });
});

describe("structured output settings", () => {
  it("keeps the client's json_schema name and strict flag through the server and the wire body", () => {
    const body = chatCompletionBodySchema.parse({
      model: "modal-m1.0-pro",
      messages: [{ role: "user", content: "hi" }],
      response_format: {
        type: "json_schema",
        json_schema: { name: "person", strict: true, schema: { type: "object" } },
      },
    });
    const routed = toRouteRequest(body);
    const wire = toOpenAIChatBody({ ...routed, model: "gpt-x" });
    expect(wire.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "person", strict: true, schema: { type: "object" } },
    });
  });
});
