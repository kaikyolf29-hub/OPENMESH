import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { Credential, NormalizedChatRequest, NormalizedChunk } from "../src/contracts/index.js";
import { OpenAICompatibleAdapter } from "../src/providers/openai-compatible/index.js";
import { readOpenAIQuota } from "../src/providers/openai-compatible/quota.js";
import {
  createFreeProvider,
  FREE_PROVIDER_PRESETS,
  type FreeProviderPreset,
} from "../src/providers/presets.js";
import { providerServer } from "./provider-server.js";

const req: NormalizedChatRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Hello" }],
};
const credential: Credential = { id: "test", provider: "openai-compatible", tier: "paid" };

async function readChunks(chunks: AsyncIterable<NormalizedChunk>) {
  const result: NormalizedChunk[] = [];
  for await (const chunk of chunks) result.push(chunk);
  return result;
}

describe("OpenAI-compatible adapter", () => {
  it.each(Object.keys(FREE_PROVIDER_PRESETS) as FreeProviderPreset[])(
    "uses the %s preset with a server",
    async (id) => {
      const preset = FREE_PROVIDER_PRESETS[id];
      const expected = new URL(preset.baseUrl);
      const requests = new Map<string, string | undefined>();
      let sentBody: unknown;
      const server = await providerServer(async (request, response) => {
        requests.set(request.url ?? "", request.headers.authorization);
        if (request.method === "GET") {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ data: [{ id: preset.suggestedModels[0] }] }));
          return;
        }
        request.setEncoding("utf8");
        let body = "";
        for await (const part of request) body += part;
        sentBody = JSON.parse(body);
        response.writeHead(200, {
          "Content-Type": "text/event-stream",
          "x-ratelimit-remaining-requests": "12",
        });
        response.write(": ping\r\n\r\n");
        const frame = Buffer.from('data: {"choices":[{"delta":{"content":"olá"}}]}\r\n\r\n');
        response.write(frame.subarray(0, frame.indexOf(0xc3) + 1));
        await delay(2);
        response.write(frame.subarray(frame.indexOf(0xc3) + 1));
        response.end('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
      try {
        const upstreams: string[] = [];
        const adapter = createFreeProvider(id, {
          fetch: (url, init) => {
            const upstream = new URL(String(url));
            upstreams.push(upstream.origin);
            return fetch(server.origin + upstream.pathname, init);
          },
        });
        const cred = { id, provider: id, tier: "free" as const, getSecret: async () => "test-key" };
        expect(await adapter.listModels(cred)).toEqual([{ id: preset.suggestedModels[0], provider: id }]);
        expect(await readChunks(adapter.chat(req, cred, new AbortController().signal))).toEqual([
          { type: "text", text: "olá" },
          { type: "done", finishReason: "stop" },
        ]);
        expect(upstreams).toEqual([expected.origin, expected.origin]);
        expect(requests.get(`${expected.pathname}/models`)).toBe("Bearer test-key");
        expect(requests.get(`${expected.pathname}/chat/completions`)).toBe("Bearer test-key");
        expect(sentBody).toMatchObject({ stream: true, model: req.model, messages: req.messages });
      } finally {
        await server.close();
      }
    },
  );

  it("normalizes usage, reasoning and fragmented tool calls, and reads quota headers", async () => {
    const quotas: Headers[] = [];
    const adapter = new OpenAICompatibleAdapter({
      baseUrl: "https://example.test/v1",
      onResponse: ({ headers }) => quotas.push(headers),
      fetch: async () =>
        new Response(
          [
            'data: {"choices":[{"delta":{"reasoning_content":"think","tool_calls":[{"index":0,"id":"id"}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"lookup","arguments":"{"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":3}}}\n\n',
            "data: [DONE]\n\n",
          ].join(""),
          {
            headers: {
              "content-type": "text/event-stream",
              "x-ratelimit-remaining-requests": "0",
              "x-ratelimit-reset-requests": "1m2.5s",
              "x-ratelimit-remaining-tokens": "123",
            },
          },
        ),
    });
    expect(await readChunks(adapter.chat(req, credential, new AbortController().signal))).toEqual([
      { type: "reasoning", text: "think" },
      { type: "tool_call", index: 0, id: "id", argumentsDelta: "" },
      { type: "tool_call", index: 0, name: "lookup", argumentsDelta: "{" },
      { type: "tool_call", index: 0, argumentsDelta: "}" },
      { type: "usage", usage: { inputTokens: 8, outputTokens: 5, cachedInputTokens: 3 } },
      { type: "done", finishReason: "tool_calls" },
    ]);
    expect(adapter.readQuota(quotas[0] as Headers, 1000)).toEqual({
      requestsRemaining: 0,
      tokensRemaining: 123,
      resetAt: 63_500,
    });
  });

  it.each([
    [401, "auth"],
    [429, "rate_limit"],
    [503, "server"],
    [504, "timeout"],
  ])("classifies HTTP %i without exposing the upstream error body", async (status, kind) => {
    const adapter = new OpenAICompatibleAdapter({
      baseUrl: "https://example.test",
      fetch: async () =>
        new Response("upstream may echo a secret", { status, headers: { "retry-after": "2" } }),
    });
    const result = readChunks(adapter.chat(req, credential, new AbortController().signal));
    await expect(result).rejects.toMatchObject({
      message: kind,
      failure: { kind, httpStatus: status, retryAfterMs: 2000 },
    });
  });

  it("uses a configured endpoint and classifies a timeout", async () => {
    const adapter = new OpenAICompatibleAdapter({
      fetch: async (url) => {
        expect(String(url)).toBe("https://example.test/custom/v1/chat/completions");
        throw new DOMException("timeout", "TimeoutError");
      },
    });
    const custom = { ...credential, baseUrl: "https://example.test/custom/v1/" };
    await expect(readChunks(adapter.chat(req, custom, new AbortController().signal))).rejects.toMatchObject({
      failure: { kind: "timeout" },
    });
  });

  it("carries document text and strict schemas through the shared request format", async () => {
    let sentBody: unknown;
    const adapter = new OpenAICompatibleAdapter({
      baseUrl: "https://example.test/v1",
      fetch: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("Missing request body");
        sentBody = JSON.parse(init.body);
        return Response.json({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }] });
      },
    });
    const schema = { type: "object" };
    await readChunks(
      adapter.chat(
        {
          ...req,
          messages: [
            {
              role: "user",
              content: [{ type: "document", mediaType: "text/plain", data: "c2hhcmVkIGNvbnRyYWN0" }],
            },
          ],
          tools: [{ name: "validate", parameters: schema, strict: true }],
          responseFormat: { type: "json_schema", name: "checked_result", schema, strict: true },
        },
        credential,
        new AbortController().signal,
      ),
    );
    expect(sentBody).toMatchObject({
      stream: true,
      messages: [{ content: [{ type: "text", text: expect.stringContaining("shared contract") }] }],
      tools: [{ type: "function", function: { name: "validate", strict: true } }],
      response_format: {
        type: "json_schema",
        json_schema: { name: "checked_result", schema, strict: true },
      },
    });
    expect(sentBody).not.toHaveProperty("stream_options");
  });

  it("waits for the last exhausted quota window to reset", () => {
    const headers = new Headers({
      "x-ratelimit-remaining-requests": "0",
      "x-ratelimit-remaining-tokens": "0",
      "x-ratelimit-reset-requests": "1s",
      "x-ratelimit-reset-tokens": "60s",
    });
    expect(readOpenAIQuota(headers, 1000)).toMatchObject({ resetAt: 61_000 });
  });

  it.each(["context_length_exceeded", "private-upstream-value"])(
    "copies only the public context overflow code from an HTTP 400 response",
    async (code) => {
      const adapter = new OpenAICompatibleAdapter({
        baseUrl: "https://example.test/v1",
        fetch: async () =>
          Response.json({ error: { code, message: "private upstream body" } }, { status: 400 }),
      });
      const overflow = code === "context_length_exceeded";
      await expect(
        readChunks(adapter.chat(req, credential, new AbortController().signal)),
      ).rejects.toMatchObject({
        message: overflow ? code : "bad_request",
        failure: { kind: "bad_request", httpStatus: 400, ...(overflow && { code }) },
      });
    },
  );
});
