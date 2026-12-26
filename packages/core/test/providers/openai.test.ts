import { describe, expect, it } from "vitest";
import type { NormalizedChatRequest } from "../../src/contracts/index.js";
import {
  createOpenAIAdapter,
  createOpenAIWireAdapter,
  failureFromStatus,
  messageFromWire,
  messageToWire,
  openAIReadsPdf,
  openAIReasoningEffort,
  parseSse,
  readOpenAIRateLimitHeaders,
  toOpenAIChatBody,
} from "../../src/providers/index.js";
import { chatCompletionBodySchema, toRouteRequest } from "../../src/server/index.js";
import { sseResponse } from "../helpers.js";
import { collectChunks, conversation, cred, fixture } from "./fixtures.js";

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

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

  it("sends video only where the server takes it", () => {
    const body = {
      model: "m",
      messages: [{ role: "user", content: [{ type: "input_video", input_video: { data: "AAAA" } }] }],
    };
    const routed = toRouteRequest(chatCompletionBodySchema.parse(body));
    const sent = (video: boolean) => toOpenAIChatBody({ ...routed, model: "m" }, { video }).messages;
    expect(sent(true)).toEqual(body.messages);
    expect(JSON.stringify(sent(false))).toContain("left out");
    expect(JSON.stringify(sent(false))).not.toContain("AAAA");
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
      model: "mesh-go",
      messages: [{ role: "user", content: "hi" }],
      response_format: {
        type: "json_schema",
        json_schema: { name: "person", strict: true, schema: { type: "object" } },
      },
    });
    const routed = toRouteRequest(body);
    // The settings travel in the contract itself, not in `extra`.
    expect(routed.responseFormat).toEqual({
      type: "json_schema",
      name: "person",
      strict: true,
      schema: { type: "object" },
    });
    expect(routed.extra).toBeUndefined();
    const wire = toOpenAIChatBody({ ...routed, model: "gpt-x" });
    expect(wire.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "person", strict: true, schema: { type: "object" } },
    });
  });

  it("sends the schema description and per-tool strict flags from the contract", () => {
    const wire = toOpenAIChatBody({
      model: "gpt-x",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { name: "a", parameters: { type: "object" }, strict: true },
        { name: "b", parameters: { type: "object" } },
      ],
      responseFormat: {
        type: "json_schema",
        schema: {},
        name: "out",
        description: "The answer",
        strict: false,
      },
    });
    expect(wire.tools?.map((t) => t.function.strict)).toEqual([true, undefined]);
    expect(wire.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "out", description: "The answer", strict: false, schema: {} },
    });
  });

  it("reads strict tools from an OpenAI-format client", () => {
    const routed = toRouteRequest(
      chatCompletionBodySchema.parse({
        model: "mesh-go",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "a", parameters: { type: "object" }, strict: true } }],
      }),
    );
    expect(routed.tools).toEqual([{ name: "a", parameters: { type: "object" }, strict: true }]);
  });
});

describe("effort as reasoning_effort", () => {
  it("maps efforts to the low/medium/high values every reasoning model accepts", () => {
    for (const model of ["gpt-5", "gpt-5.2-pro", "o3", "o4-mini", "o3-mini-2025-01-31", "gpt-10"]) {
      expect(
        ["instant", "balanced", "deep", "max"].map((e) => openAIReasoningEffort(model, e as never)),
      ).toEqual(["low", "medium", "high", "high"]);
    }
  });

  it("leaves it out for models without the control", () => {
    for (const model of ["gpt-4o", "gpt-4.1-mini", "o1-mini", "o1-preview-2024-09-12", "gpt-5-chat-latest"]) {
      expect(openAIReasoningEffort(model, "deep")).toBeUndefined();
    }
  });

  it("is sent by the OpenAI preset and not by a plain OpenAI-compatible server", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fakeFetch = async (_url: unknown, init?: RequestInit): Promise<Response> => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseResponse(fixture("openai/stream-text-tool.sse"));
    };
    const request: NormalizedChatRequest = {
      model: "gpt-5",
      messages: [{ role: "user", content: "hi" }],
      effort: "deep",
    };
    const signal = new AbortController().signal;
    await collectChunks(createOpenAIAdapter({ fetch: fakeFetch }).chat(request, cred("openai"), signal));
    const compat = createOpenAIWireAdapter({
      id: "compat",
      tier: "free",
      defaultBaseUrl: "https://compat.example/v1",
      fetch: fakeFetch,
    });
    await collectChunks(compat.chat(request, cred("compat"), signal));
    await collectChunks(
      createOpenAIAdapter({ fetch: fakeFetch }).chat({ ...request, model: "gpt-4o" }, cred("openai"), signal),
    );
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["high", undefined, undefined]);
  });
});

describe("documents on the OpenAI wire", () => {
  const pdf = {
    type: "document",
    mediaType: "application/pdf",
    data: "JVBERi0=",
    name: "report.pdf",
  } as const;
  const notes = { type: "document", mediaType: "text/markdown", data: b64("# Notes\nok") } as const;
  const zip = { type: "document", mediaType: "application/zip", data: "UEsDBA==" } as const;
  const request: NormalizedChatRequest = {
    model: "gpt-5",
    messages: [
      { role: "user", content: [pdf, notes, zip, { type: "text", text: "Compare them." }] },
      { role: "tool", toolCallId: "call_1", content: [pdf] },
    ],
  };

  it("sends PDFs as file parts where the server reads them, and text documents as text", () => {
    const wire = toOpenAIChatBody(request, { documents: true });
    expect(wire.messages[0]?.content).toEqual([
      { type: "file", file: { file_data: "data:application/pdf;base64,JVBERi0=", filename: "report.pdf" } },
      { type: "text", text: "# Notes\nok" },
      {
        type: "text",
        text: '[Content of type "document application/zip" was left out: the model answering this request cannot read it.]',
      },
      { type: "text", text: "Compare them." },
    ]);
    // Tool messages take text only, so the PDF becomes a note there.
    expect(wire.messages[1]?.content).toEqual([
      {
        type: "text",
        text: '[Content of type "document application/pdf" was left out: the model answering this request cannot read it.]',
      },
    ]);
  });

  it("sends file parts from the OpenAI preset only to models that read PDFs", async () => {
    const bodies: { messages: { content: { type: string }[] }[] }[] = [];
    const adapter = createOpenAIAdapter({
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return sseResponse(fixture("openai/stream-text-tool.sse"));
      },
    });
    const signal = new AbortController().signal;
    for (const model of ["gpt-4o", "gpt-4"]) {
      await collectChunks(adapter.chat({ ...request, model }, cred("openai"), signal));
    }
    expect(bodies.map((b) => b.messages[0]?.content[0]?.type)).toEqual(["file", "text"]);
  });

  it("knows which OpenAI models read PDFs", () => {
    const reads = ["gpt-4o-mini", "gpt-4.1", "gpt-4-turbo-2024-04-09", "gpt-5", "o1", "o3", "o4-mini"];
    const textOnly = ["gpt-4", "gpt-4-0613", "gpt-4-turbo-preview", "gpt-3.5-turbo", "o1-mini", "o3-mini"];
    expect(reads.filter((m) => !openAIReadsPdf(m))).toEqual([]);
    expect(textOnly.filter((m) => openAIReadsPdf(m))).toEqual([]);
  });

  it("gives servers without file support a note in place of the PDF", () => {
    const wire = toOpenAIChatBody(request);
    const parts = wire.messages[0]?.content as { type: string; text?: string }[];
    expect(parts.map((p) => p.type)).toEqual(["text", "text", "text", "text"]);
    expect(parts[0]?.text).toContain("document application/pdf");
  });

  it("reads file parts from OpenAI-format clients as documents", () => {
    const routed = toRouteRequest(
      chatCompletionBodySchema.parse({
        model: "mesh-pro",
        messages: [
          {
            role: "user",
            content: [
              {
                type: "file",
                file: { file_data: "data:application/pdf;base64,JVBERi0=", filename: "a.pdf" },
              },
              { type: "file", file: { file_id: "file-abc" } },
            ],
          },
        ],
      }),
    );
    expect(routed.messages[0]?.content).toEqual([
      { type: "document", mediaType: "application/pdf", data: "JVBERi0=", name: "a.pdf" },
      {
        type: "text",
        text: '[Content of type "file" was left out: the model answering this request cannot read it.]',
      },
    ]);
  });
});
