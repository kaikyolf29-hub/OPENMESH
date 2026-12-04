import { describe, expect, it } from "vitest";
import {
  createGeminiAdapter,
  GEMINI_SKIP_SIGNATURE,
  geminiThinkingLevel,
  LruCache,
  toGeminiRequest,
} from "../../src/providers/index.js";
import { sseResponse } from "../helpers.js";
import { collectChunks, conversation, cred, fixture } from "./fixtures.js";

describe("Gemini request conversion", () => {
  it("maps system, inline images, function calls and responses", () => {
    const body = toGeminiRequest({
      model: "gemini-test",
      messages: conversation,
      tools: [{ name: "get_weather", parameters: { type: "object" } }],
      toolChoice: { name: "get_weather" },
      maxTokens: 200,
      responseFormat: { type: "json_object" },
      reasoning: true,
    });
    expect(body.systemInstruction).toEqual({ parts: [{ text: "You are a weather bot." }] });
    expect(body.contents).toEqual([
      {
        role: "user",
        parts: [
          { text: "Weather where this photo was taken?" },
          { inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } },
        ],
      },
      {
        role: "model",
        parts: [
          { text: "Checking." },
          {
            functionCall: { name: "get_weather", args: { city: "Recife" } },
            thoughtSignature: GEMINI_SKIP_SIGNATURE,
          },
        ],
      },
      {
        role: "user",
        parts: [{ functionResponse: { name: "get_weather", response: { temp: 31 } } }, { text: "Thanks!" }],
      },
    ]);
    expect(body.tools).toEqual([
      { functionDeclarations: [{ name: "get_weather", parametersJsonSchema: { type: "object" } }] },
    ]);
    expect(body.toolConfig).toEqual({
      functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["get_weather"] },
    });
    expect(body.generationConfig).toEqual({
      maxOutputTokens: 200,
      responseMimeType: "application/json",
      thinkingConfig: { includeThoughts: true },
    });
  });
});

describe("Gemini thinking level and documents", () => {
  it("sets LOW/HIGH thinking levels on Gemini 3 models and keeps the default at balanced", () => {
    const levelOf = (model: string, effort: "instant" | "balanced" | "deep" | "max") =>
      toGeminiRequest({ model, messages: [{ role: "user", content: "x" }], effort }).generationConfig
        ?.thinkingConfig?.thinkingLevel;
    expect(
      ["instant", "balanced", "deep", "max"].map((e) => levelOf("gemini-3-pro-preview", e as never)),
    ).toEqual(["LOW", undefined, "HIGH", "HIGH"]);
    expect(levelOf("models/gemini-3.1-flash", "instant")).toBe("LOW");
    // Gemini 2.5 uses thinking budgets: its default stays.
    expect(geminiThinkingLevel("gemini-2.5-flash", "deep")).toBeUndefined();
    const deep = toGeminiRequest({
      model: "gemini-3-pro-preview",
      messages: [{ role: "user", content: "x" }],
      effort: "deep",
      reasoning: true,
    });
    expect(deep.generationConfig?.thinkingConfig).toEqual({ includeThoughts: true, thinkingLevel: "HIGH" });
  });

  it("inlines PDFs and sends text documents as text", () => {
    const body = toGeminiRequest({
      model: "gemini-3-pro-preview",
      messages: [
        {
          role: "user",
          content: [
            { type: "document", mediaType: "application/pdf", data: "JVBERi0=" },
            { type: "document", mediaType: "text/plain", data: Buffer.from("hello").toString("base64") },
          ],
        },
      ],
    });
    expect(body.contents[0]?.parts).toEqual([
      { inlineData: { mimeType: "application/pdf", data: "JVBERi0=" } },
      { text: "hello" },
    ]);
  });
});

describe("Gemini adapter streaming", () => {
  it("parses the recorded stream and sends the thought signature back on the next turn", async () => {
    const signatures = new LruCache<string>();
    const seen: { url: string; key: string | null }[] = [];
    const adapter = createGeminiAdapter({
      signatureCache: signatures,
      fetch: async (url, init) => {
        seen.push({ url: String(url), key: new Headers(init?.headers).get("x-goog-api-key") });
        return sseResponse(fixture("gemini/stream-tool.sse"));
      },
    });
    const out = await collectChunks(
      adapter.chat(
        { model: "gemini-test", messages: [{ role: "user", content: "Weather?" }] },
        cred("gemini"),
        new AbortController().signal,
      ),
    );
    expect(seen[0]).toEqual({
      url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse",
      key: "test-key-not-real-0000",
    });
    expect(out.text).toBe("Checking the weather.");
    expect(out.reasoning).toBe("Let me check.");
    expect(out.finish).toBe("tool_calls");
    expect(out.usage).toEqual({ inputTokens: 12, outputTokens: 13 });
    const call = out.toolCalls[0];
    expect(call).toMatchObject({ name: "get_weather", arguments: '{"city":"Recife"}' });
    expect(call?.id).toMatch(/^call_/);

    const next = toGeminiRequest(
      {
        model: "gemini-test",
        messages: [
          { role: "user", content: "Weather?" },
          {
            role: "assistant",
            content: null,
            toolCalls: [{ id: call?.id ?? "", name: "get_weather", arguments: call?.arguments ?? "" }],
          },
          { role: "tool", toolCallId: call?.id ?? "", content: "31C" },
        ],
      },
      signatures,
    );
    expect(next.contents[1]?.parts[0]?.thoughtSignature).toBe("gem-sig-1");
    expect(next.contents[2]?.parts[0]).toEqual({
      functionResponse: { name: "get_weather", response: { result: "31C" } },
    });
  });

  it("classifies quota and key errors", async () => {
    const failureFor = async (status: number, body: unknown) => {
      const adapter = createGeminiAdapter({
        fetch: async () => new Response(JSON.stringify(body), { status }),
      });
      try {
        await collectChunks(
          adapter.chat({ model: "g", messages: [] }, cred("gemini"), new AbortController().signal),
        );
      } catch (err) {
        return adapter.classifyError(err);
      }
      throw new Error("expected failure");
    };
    expect(
      await failureFor(429, {
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message:
            "You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generate_content_free_tier_requests. Please retry in 41.2s.",
        },
      }),
    ).toMatchObject({
      kind: "rate_limit",
      retryAfterMs: 41200,
    });
    expect(
      await failureFor(429, {
        error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Your prepayment credits are depleted." },
      }),
    ).toMatchObject({
      kind: "no_credit",
    });
    expect(
      await failureFor(429, {
        error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Too many requests" },
      }),
    ).toMatchObject({
      kind: "rate_limit",
    });
    expect(
      await failureFor(400, {
        error: {
          code: 400,
          status: "INVALID_ARGUMENT",
          message: "API key not valid. Please pass a valid API key.",
        },
      }),
    ).toMatchObject({
      kind: "auth",
    });
    expect(await failureFor(503, { error: { code: 503, status: "UNAVAILABLE" } })).toMatchObject({
      kind: "server",
    });
  });
});
