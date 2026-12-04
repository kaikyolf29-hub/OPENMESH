import { describe, expect, it } from "vitest";
import type { NormalizedChatRequest } from "../../src/contracts/index.js";
import {
  anthropicEffort,
  createAnthropicAdapter,
  LruCache,
  readAnthropicRateLimitHeaders,
  toAnthropicRequest,
} from "../../src/providers/index.js";
import { sseResponse } from "../helpers.js";
import { collectChunks, conversation, cred, fixture } from "./fixtures.js";

describe("Anthropic request conversion", () => {
  it("moves system to the top level, maps images, tool calls and tool results", () => {
    const body = toAnthropicRequest({
      model: "claude-opus-5-5",
      messages: conversation,
      tools: [
        {
          name: "get_weather",
          description: "Weather",
          parameters: { type: "object", properties: { city: { type: "string" } } },
        },
      ],
      toolChoice: "required",
      temperature: 0.3,
      stop: ["END"],
      reasoning: true,
    });
    expect(body.system).toEqual([{ type: "text", text: "You are a weather bot." }]);
    expect(body.max_tokens).toBe(16_000);
    expect(body.stream).toBe(true);
    // A forced tool call ("required" -> any) turns thinking off: Anthropic rejects the combination.
    expect(body.thinking).toBeUndefined();
    expect(body.tool_choice).toEqual({ type: "any" });
    expect(body.stop_sequences).toEqual(["END"]);
    expect("temperature" in body).toBe(false);
    expect(body.tools?.[0]).toMatchObject({ name: "get_weather", input_schema: { type: "object" } });
    expect(body.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Weather where this photo was taken?" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking." },
          { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Recife" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "call_1", content: '{"temp":31}' },
          { type: "text", text: "Thanks!" },
        ],
      },
    ]);
  });

  it("uses adaptive thinking on current models", () => {
    const body = toAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [],
      reasoning: true,
      toolChoice: "auto",
    });
    expect(body.thinking).toEqual({ type: "adaptive", display: "summarized" });
  });

  it("uses budget thinking only on older models", () => {
    const body = toAnthropicRequest({
      model: "claude-3-7-sonnet-20250219",
      messages: [],
      reasoning: true,
      maxTokens: 4000,
    });
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 3999 });
  });

  it("leaves thinking off when a tool call is forced", () => {
    for (const model of ["claude-3-7-sonnet-20250219", "claude-opus-5-5"]) {
      for (const toolChoice of ["required", { name: "lookup" }] as const) {
        const body = toAnthropicRequest({
          model,
          messages: [],
          reasoning: true,
          maxTokens: 4000,
          tools: [{ name: "lookup", parameters: { type: "object" } }],
          toolChoice,
        });
        expect(body.thinking).toBeUndefined();
      }
    }
  });

  it("leaves budget thinking off when the output limit cannot hold the minimum budget", () => {
    for (const maxTokens of [512, 1024]) {
      const body = toAnthropicRequest({
        model: "claude-3-7-sonnet-20250219",
        messages: [],
        reasoning: true,
        maxTokens,
      });
      expect(body.thinking).toBeUndefined();
    }
    const body = toAnthropicRequest({
      model: "claude-3-7-sonnet-20250219",
      messages: [],
      reasoning: true,
      maxTokens: 1025,
    });
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 1024 });
  });
});

describe("Anthropic effort, strict tools and documents", () => {
  it("sends the effort to models that have the control", () => {
    const effortOf = (model: string, effort: "instant" | "balanced" | "deep" | "max") =>
      toAnthropicRequest({ model, messages: [], effort }).output_config?.effort;
    expect(
      ["instant", "balanced", "deep", "max"].map((e) => effortOf("claude-opus-5-5", e as never)),
    ).toEqual(["low", "medium", "high", "max"]);
    expect(effortOf("claude-sonnet-4-6", "deep")).toBe("high");
    // Opus 4.5 has effort but no `max` level; older models have no effort at all.
    expect(effortOf("claude-opus-4-5-20251101", "max")).toBe("high");
    expect(effortOf("claude-sonnet-4-5", "deep")).toBeUndefined();
    expect(anthropicEffort("claude-haiku-4-5", "instant")).toBeUndefined();
    expect(toAnthropicRequest({ model: "claude-opus-5-5", messages: [] }).output_config).toBeUndefined();
  });

  it("keeps the effort next to a structured output format", () => {
    const body = toAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [],
      effort: "instant",
      responseFormat: { type: "json_schema", schema: { type: "object" } },
    });
    expect(body.output_config).toEqual({
      effort: "low",
      format: { type: "json_schema", schema: { type: "object" } },
    });
  });

  it("passes strict tool use through", () => {
    const body = toAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [],
      tools: [
        { name: "a", parameters: { type: "object" }, strict: true },
        { name: "b", parameters: { type: "object" } },
      ],
    });
    expect(body.tools?.map((t) => ("strict" in t ? t.strict : undefined))).toEqual([true, undefined]);
  });

  it("sends PDFs and text files as document blocks, also inside tool results", () => {
    const pdf = {
      type: "document",
      mediaType: "application/pdf",
      data: "JVBERi0=",
      name: "report.pdf",
    } as const;
    const body = toAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [
        {
          role: "user",
          content: [
            pdf,
            { type: "document", mediaType: "text/csv", data: Buffer.from("a,b\n1,2").toString("base64") },
            { type: "document", mediaType: "application/zip", data: "UEsDBA==" },
            { type: "text", text: "Read these." },
          ],
        },
        { role: "assistant", content: null, toolCalls: [{ id: "toolu_1", name: "Read", arguments: "{}" }] },
        { role: "tool", toolCallId: "toolu_1", content: [pdf] },
      ],
    });
    expect(body.messages[0]?.content).toEqual([
      {
        type: "document",
        title: "report.pdf",
        source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" },
      },
      { type: "document", source: { type: "text", media_type: "text/plain", data: "a,b\n1,2" } },
      {
        type: "text",
        text: '[Content of type "document application/zip" was left out: the model answering this request cannot read it.]',
      },
      { type: "text", text: "Read these." },
    ]);
    expect(body.messages[2]?.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "toolu_1",
        content: [
          {
            type: "document",
            title: "report.pdf",
            source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" },
          },
        ],
      },
    ]);
  });
});

describe("Anthropic adapter streaming (official SDK with injected fetch)", () => {
  it("parses the recorded stream and replays thinking with the tool call on the next turn", async () => {
    const requests: { url: string; body: Record<string, unknown>; key: string | null }[] = [];
    const cache = new LruCache<never>();
    const adapter = createAnthropicAdapter({
      thinkingCache: cache as never,
      fetch: async (url, init) => {
        requests.push({
          url: String(url),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          // SDK 1.x sends the key as a bearer token (older versions used x-api-key).
          key: new Headers(init?.headers).get("x-api-key") ?? new Headers(init?.headers).get("authorization"),
        });
        return sseResponse(fixture("anthropic/stream-thinking-tool.sse"), {
          headers: {
            "content-type": "text/event-stream",
            "anthropic-ratelimit-requests-remaining": "49",
            "anthropic-ratelimit-requests-limit": "50",
          },
        });
      },
    });
    const out = await collectChunks(
      adapter.chat(
        {
          model: "claude-opus-5-5",
          messages: [{ role: "user", content: "Weather in Recife?" }],
          reasoning: true,
        },
        cred("anthropic"),
        new AbortController().signal,
      ),
    );
    expect(requests[0]?.url).toMatch(/\/v1\/messages$/);
    expect(requests[0]?.key).toContain("test-key-not-real-0000");
    expect(requests[0]?.body).toMatchObject({
      model: "claude-opus-5-5",
      stream: true,
      thinking: { type: "adaptive" },
    });
    expect(out).toEqual({
      text: "Checking the weather.",
      reasoning: "Need the weather tool.",
      toolCalls: [{ id: "toolu_01", name: "get_weather", arguments: '{"city": "Recife"}' }],
      usage: { inputTokens: 50, outputTokens: 25, cachedInputTokens: 20 },
      finish: "tool_calls",
    });

    // Next turn: the client (OpenAI format) does not send thinking back; the adapter re-inserts it.
    const turn: NormalizedChatRequest = {
      model: "claude-opus-5-5",
      messages: [
        { role: "user", content: "Weather in Recife?" },
        {
          role: "assistant",
          content: "Checking the weather.",
          toolCalls: [{ id: "toolu_01", name: "get_weather", arguments: '{"city":"Recife"}' }],
        },
        { role: "tool", toolCallId: "toolu_01", content: "31C" },
      ],
    };
    const next = toAnthropicRequest(turn, cache as never);
    // The spending cap sees those restored bytes before the call.
    expect(adapter.restoredInputBytes?.(turn)).toBe(
      "Need the weather tool.".length + "sig-thinking-1".length,
    );
    expect(next.messages[1]?.content).toEqual([
      { type: "thinking", thinking: "Need the weather tool.", signature: "sig-thinking-1" },
      { type: "text", text: "Checking the weather." },
      { type: "tool_use", id: "toolu_01", name: "get_weather", input: { city: "Recife" } },
    ]);
  });

  it("classifies SDK errors: 429 with Retry-After, billing, overloaded, bad key", async () => {
    const failureFor = async (status: number, type: string, headers: Record<string, string> = {}) => {
      const adapter = createAnthropicAdapter({
        fetch: async () =>
          new Response(JSON.stringify({ type: "error", error: { type, message: `${type} happened` } }), {
            status,
            headers: { "content-type": "application/json", ...headers },
          }),
      });
      try {
        await collectChunks(
          adapter.chat(
            { model: "claude-opus-5-5", messages: [{ role: "user", content: "hi" }] },
            cred("anthropic"),
            new AbortController().signal,
          ),
        );
      } catch (err) {
        return adapter.classifyError(err);
      }
      throw new Error("expected failure");
    };
    expect(await failureFor(429, "rate_limit_error", { "retry-after": "7" })).toMatchObject({
      kind: "rate_limit",
      retryAfterMs: 7000,
    });
    expect(await failureFor(400, "billing_error")).toMatchObject({ kind: "no_credit" });
    expect(await failureFor(402, "billing_error")).toMatchObject({ kind: "no_credit" });
    expect(await failureFor(529, "overloaded_error")).toMatchObject({ kind: "server", httpStatus: 529 });
    expect(await failureFor(401, "authentication_error")).toMatchObject({ kind: "auth" });
    expect(await failureFor(400, "invalid_request_error")).toMatchObject({ kind: "bad_request" });
  });

  it("rejects audio input as a bad request (it must be transcribed first)", async () => {
    const adapter = createAnthropicAdapter({ fetch: async () => new Response("{}") });
    let failure: unknown;
    try {
      await collectChunks(
        adapter.chat(
          {
            model: "claude-opus-5-5",
            messages: [{ role: "user", content: [{ type: "audio", data: "AAAA", format: "wav" }] }],
          },
          cred("anthropic"),
          new AbortController().signal,
        ),
      );
    } catch (err) {
      failure = adapter.classifyError(err);
    }
    expect(failure).toMatchObject({ kind: "bad_request", code: "unsupported_input" });
  });

  it("reads anthropic-ratelimit-* headers", () => {
    expect(
      readAnthropicRateLimitHeaders(
        new Headers({
          "anthropic-ratelimit-requests-limit": "50",
          "anthropic-ratelimit-requests-remaining": "0",
          "anthropic-ratelimit-requests-reset": "2026-12-04T00:01:00Z",
        }),
      ),
    ).toEqual({
      window: "minute",
      requestsLimit: 50,
      requestsRemaining: 0,
      resetAt: Date.parse("2026-12-04T00:01:00Z"),
    });
  });

  it("uses the latest reset among exhausted counters", () => {
    const snap = readAnthropicRateLimitHeaders(
      new Headers({
        "anthropic-ratelimit-requests-remaining": "0",
        "anthropic-ratelimit-requests-reset": "2026-12-04T00:00:01Z",
        "anthropic-ratelimit-tokens-remaining": "0",
        "anthropic-ratelimit-tokens-reset": "2026-12-04T00:01:00Z",
      }),
    );
    expect(snap?.resetAt).toBe(Date.parse("2026-12-04T00:01:00Z"));
  });
});
