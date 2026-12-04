import { describe, expect, it } from "vitest";
import { omittedContentNote } from "../src/providers/shared/content.js";
import {
  effortHintFromMessages,
  estimateInputTokens,
  MessagesBlockBuilder,
  messagesBodySchema,
  messagesResponse,
  toRouteRequestFromMessages,
  usageToMessages,
} from "../src/server/anthropic-api.js";
import { aliasMatches, isPromptTooLong, resolveRequestedModel } from "../src/server/routing.js";
import { makeConfig } from "./helpers.js";

const parse = (body: unknown) => messagesBodySchema.parse(body);

describe("Messages request -> normalized request", () => {
  it("keeps each system block as its own message, in order, with cache hints", () => {
    const req = toRouteRequestFromMessages(
      parse({
        model: "mesh-pro",
        max_tokens: 100,
        system: [
          { type: "text", text: "attribution" },
          { type: "text", text: "You are helpful.", cache_control: { type: "ephemeral" } },
        ],
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    expect(req.messages).toEqual([
      { role: "system", content: "attribution" },
      { role: "system", content: "You are helpful.", cacheHint: true },
      { role: "user", content: "hi" },
    ]);
    expect(req.maxTokens).toBe(100);
  });

  it("converts images, tool results (with errors), tool calls and mid-conversation system turns", () => {
    const req = toRouteRequestFromMessages(
      parse({
        model: "mesh-pro",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What is this?" },
              { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
              { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "hmm", signature: "sig-from-another-provider" },
              { type: "text", text: "Checking." },
              { type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.txt" } },
              { type: "tool_use", id: "toolu_2", name: "read", input: { path: "b.txt" } },
            ],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "toolu_1", content: "file a" },
              {
                type: "tool_result",
                tool_use_id: "toolu_2",
                is_error: true,
                content: [{ type: "text", text: "not found" }],
              },
              { type: "text", text: "Go on." },
            ],
          },
          { role: "system", content: "Be brief from now on." },
        ],
      }),
    );
    expect(req.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "What is this?" },
          { type: "image", url: "data:image/png;base64,AAAA" },
          { type: "image", url: "https://example.com/a.png" },
        ],
      },
      {
        role: "assistant",
        content: "Checking.",
        toolCalls: [
          { id: "toolu_1", name: "read", arguments: '{"path":"a.txt"}' },
          { id: "toolu_2", name: "read", arguments: '{"path":"b.txt"}' },
        ],
      },
      { role: "tool", toolCallId: "toolu_1", content: "file a" },
      { role: "tool", toolCallId: "toolu_2", content: "[error] not found" },
      { role: "user", content: "Go on." },
      { role: "system", content: "Be brief from now on." },
    ]);
  });

  it("uses null content for an assistant turn that only calls tools", () => {
    const req = toRouteRequestFromMessages(
      parse({
        model: "mesh-pro",
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: [{ type: "tool_use", id: "t", name: "f", input: {} }] },
        ],
      }),
    );
    expect(req.messages[1]).toEqual({
      role: "assistant",
      content: null,
      toolCalls: [{ id: "t", name: "f", arguments: "{}" }],
    });
  });

  it("turns plain-text documents into text and leaves a note for PDFs and unknown blocks", () => {
    const req = toRouteRequestFromMessages(
      parse({
        model: "mesh-pro",
        messages: [
          {
            role: "user",
            content: [
              { type: "document", source: { type: "text", media_type: "text/plain", data: "notes" } },
              { type: "text", text: " and " },
              { type: "container_upload", file_id: "f" },
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "x" } },
              { type: "text", text: "Found it." },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_9",
                content: [
                  {
                    type: "document",
                    source: { type: "base64", media_type: "application/pdf", data: "JVBE" },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(req.messages).toEqual([
      { role: "user", content: `notes and ${omittedContentNote("container_upload")}` },
      { role: "assistant", content: "Found it." },
      {
        role: "tool",
        toolCallId: "toolu_9",
        content: [{ type: "document", mediaType: "application/pdf", data: "JVBE" }],
      },
    ]);
  });

  it("carries strict tools and base64 documents with their title", () => {
    const req = toRouteRequestFromMessages(
      parse({
        model: "mesh-pro",
        messages: [
          {
            role: "user",
            content: [
              {
                type: "document",
                title: "notes.txt",
                source: { type: "base64", media_type: "text/plain", data: "aGk=" },
              },
            ],
          },
        ],
        tools: [{ name: "a", input_schema: { type: "object" }, strict: true }],
      }),
    );
    expect(req.tools).toEqual([{ name: "a", parameters: { type: "object" }, strict: true }]);
    expect(req.messages).toEqual([
      {
        role: "user",
        content: [{ type: "document", mediaType: "text/plain", data: "aGk=", name: "notes.txt" }],
      },
    ]);
  });

  it("maps tools, tool_choice, sampling, thinking and structured output", () => {
    const body = parse({
      model: "mesh-pro",
      messages: [{ role: "user", content: "x" }],
      tools: [
        { name: "get_weather", description: "Weather", input_schema: { type: "object" } },
        { type: "web_search_20260209", name: "web_search" },
      ],
      tool_choice: { type: "any" },
      temperature: 0.2,
      top_p: 0.9,
      stop_sequences: ["END"],
      thinking: { type: "disabled" },
      output_config: { format: { type: "json_schema", schema: { type: "object" } } },
      metadata: { user_id: "ignored" },
    });
    const req = toRouteRequestFromMessages(body);
    expect(req.tools).toEqual([
      { name: "get_weather", description: "Weather", parameters: { type: "object" } },
    ]);
    expect(req.toolChoice).toBe("required");
    expect(req).toMatchObject({ temperature: 0.2, topP: 0.9, stop: ["END"], reasoning: false });
    expect(req.responseFormat).toEqual({ type: "json_schema", schema: { type: "object" } });
    expect(effortHintFromMessages(body)).toBe("none");

    const named = toRouteRequestFromMessages(
      parse({ ...body, tool_choice: { type: "tool", name: "get_weather" } }),
    );
    expect(named.toolChoice).toEqual({ name: "get_weather" });
    expect(toRouteRequestFromMessages(parse({ ...body, tool_choice: { type: "none" } })).toolChoice).toBe(
      "none",
    );
    expect(effortHintFromMessages(parse({ ...body, output_config: { effort: "low" } }))).toBe("low");
  });

  it("turns thinking on when the client asks for it, except at instant effort", () => {
    const base = { model: "mesh-pro", messages: [{ role: "user", content: "x" }] };
    const enabled = parse({ ...base, thinking: { type: "enabled", budget_tokens: 4096 } });
    const adaptive = parse({ ...base, thinking: { type: "adaptive" } });
    expect(toRouteRequestFromMessages(enabled, "balanced").reasoning).toBe(true);
    expect(toRouteRequestFromMessages(adaptive, "deep").reasoning).toBe(true);
    // Instant picks fast models without thinking; the router turns it off.
    expect(toRouteRequestFromMessages(adaptive, "instant").reasoning).toBeUndefined();
    expect(toRouteRequestFromMessages(parse(base), "balanced").reasoning).toBeUndefined();
    expect(
      toRouteRequestFromMessages(parse({ ...base, thinking: { type: "disabled" } }), "max").reasoning,
    ).toBe(false);
  });

  it("rejects malformed known blocks instead of treating them as unknown", () => {
    const bad = messagesBodySchema.safeParse({
      model: "mesh-pro",
      messages: [{ role: "user", content: [{ type: "image" }] }],
    });
    expect(bad.success).toBe(false);
    const badTool = messagesBodySchema.safeParse({
      model: "mesh-pro",
      messages: [{ role: "user", content: [{ type: "tool_result" }] }],
    });
    expect(badTool.success).toBe(false);
    // Genuinely unknown types still pass validation (and become a note for the model).
    expect(
      messagesBodySchema.safeParse({
        model: "mesh-pro",
        messages: [{ role: "user", content: [{ type: "search_result", source: "x" }] }],
      }).success,
    ).toBe(true);
  });

  it("reports cache reads apart from the rest of the input, as Anthropic does", () => {
    expect(usageToMessages({ inputTokens: 1000, outputTokens: 50, cachedInputTokens: 800 })).toEqual({
      input_tokens: 200,
      output_tokens: 50,
      cache_read_input_tokens: 800,
    });
    expect(usageToMessages({ inputTokens: 10, outputTokens: 5 })).toEqual({
      input_tokens: 10,
      output_tokens: 5,
    });
  });

  it("estimates input tokens from text and images", () => {
    const n = estimateInputTokens(
      parse({
        model: "x",
        system: "a".repeat(40),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "b".repeat(40), cache_control: { type: "ephemeral" } },
              { type: "image", source: { type: "url", url: "https://example.com/i.png" } },
            ],
          },
        ],
      }),
    );
    // 40 + 40 text characters + "user" + "text" type strings, plus one image.
    expect(n).toBeGreaterThanOrEqual(20 + 1600);
    expect(n).toBeLessThan(20 + 1600 + 10);
  });
});

describe("MessagesBlockBuilder", () => {
  it("emits one block per kind change, never interleaved, with streaming deltas", () => {
    const b = new MessagesBlockBuilder();
    const events = [
      ...b.push({ type: "reasoning", text: "Let me think" }),
      ...b.push({ type: "text", text: "Hello" }),
      ...b.push({ type: "text", text: " there" }),
      ...b.push({ type: "tool_call", index: 0, id: "call_1", name: "f", argumentsDelta: '{"a":' }),
      ...b.push({ type: "tool_call", index: 0, argumentsDelta: "1}" }),
      ...b.push({ type: "tool_call", index: 1, id: "call_2", name: "g", argumentsDelta: "{oops" }),
      ...b.push({ type: "usage", usage: { inputTokens: 3, outputTokens: 4 } }),
      ...b.push({ type: "done", finishReason: "tool_calls" }),
      ...b.close(),
    ];
    expect(events.map((e) => `${e.event}:${(e.data as { index?: number }).index ?? ""}`)).toEqual([
      "content_block_start:0",
      "content_block_delta:0",
      "content_block_stop:0",
      "content_block_start:1",
      "content_block_delta:1",
      "content_block_delta:1",
      "content_block_stop:1",
      "content_block_start:2",
      "content_block_delta:2",
      "content_block_delta:2",
      "content_block_stop:2",
      "content_block_start:3",
      "content_block_delta:3",
      "content_block_stop:3",
    ]);
    expect(events[3]?.data).toEqual({
      type: "content_block_start",
      index: 1,
      content_block: { type: "text", text: "" },
    });
    expect(events[8]?.data).toMatchObject({ delta: { type: "input_json_delta", partial_json: '{"a":' } });
    expect(b.blocks).toEqual([
      { type: "thinking", thinking: "Let me think", signature: "" },
      { type: "text", text: "Hello there" },
      { type: "tool_use", id: "call_1", name: "f", input: { a: 1 } },
      { type: "tool_use", id: "call_2", name: "g", input: { _raw: "{oops" } },
    ]);

    const res = messagesResponse("msg_1", "mesh-pro", b, undefined);
    expect(res).toMatchObject({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "mesh-pro",
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 4 },
    });
  });

  it("keeps parallel tool calls whole when the provider interleaves their fragments", () => {
    const b = new MessagesBlockBuilder();
    const events = [
      ...b.push({ type: "tool_call", index: 0, id: "call_a", name: "read", argumentsDelta: '{"path":' }),
      ...b.push({ type: "tool_call", index: 1, id: "call_b", name: "grep", argumentsDelta: '{"q":' }),
      ...b.push({ type: "tool_call", index: 0, argumentsDelta: '"a.txt"}' }),
      ...b.push({ type: "tool_call", index: 1, argumentsDelta: '"x"}' }),
      ...b.push({ type: "done", finishReason: "tool_calls" }),
      ...b.close(),
    ];
    expect(b.blocks).toEqual([
      { type: "tool_use", id: "call_a", name: "read", input: { path: "a.txt" } },
      { type: "tool_use", id: "call_b", name: "grep", input: { q: "x" } },
    ]);
    // The first call streams live; the second is sent whole once the first is closed.
    expect(events.map((e) => `${e.event}:${(e.data as { index?: number }).index ?? ""}`)).toEqual([
      "content_block_start:0",
      "content_block_delta:0",
      "content_block_delta:0",
      "content_block_stop:0",
      "content_block_start:1",
      "content_block_delta:1",
      "content_block_stop:1",
    ]);
    expect(events[5]?.data).toMatchObject({ delta: { partial_json: '{"q":"x"}' } });
  });

  it("waits for the tool name before opening a tool block", () => {
    const b = new MessagesBlockBuilder();
    const early = b.push({ type: "tool_call", index: 0, id: "call_1", argumentsDelta: "" });
    expect(early).toEqual([]);
    const opened = [
      ...b.push({ type: "tool_call", index: 0, name: "write", argumentsDelta: '{"a":1}' }),
      ...b.push({ type: "text", text: "done" }),
      ...b.close(),
    ];
    expect(opened[0]?.data).toMatchObject({
      content_block: { type: "tool_use", id: "call_1", name: "write" },
    });
    expect(b.blocks).toEqual([
      { type: "tool_use", id: "call_1", name: "write", input: { a: 1 } },
      { type: "text", text: "done" },
    ]);
  });

  it("gives tool calls without an id a fresh toolu_ id", () => {
    const b = new MessagesBlockBuilder();
    b.push({ type: "tool_call", index: 0, name: "f", argumentsDelta: "" });
    b.close();
    expect((b.blocks[0] as { id: string }).id).toMatch(/^toolu_[0-9a-f]{32}$/);
    expect((b.blocks[0] as { input: unknown }).input).toEqual({});
  });
});

describe("model names and aliases", () => {
  const aliases = makeConfig({}).server.modelAliases;

  it("matches glob patterns case-insensitively", () => {
    expect(aliasMatches("claude-*haiku*", "claude-haiku-4-5-20251001")).toBe(true);
    expect(aliasMatches("claude-*haiku*", "CLAUDE-3-5-HAIKU-latest")).toBe(true);
    expect(aliasMatches("claude-*haiku*", "claude-sonnet-4-5")).toBe(false);
    expect(aliasMatches("gpt-4.1", "gpt-4x1")).toBe(false);
  });

  it("prefers virtual ids, then the first matching alias", () => {
    expect(resolveRequestedModel("mesh-go:deep", aliases)).toEqual({
      id: "mesh-go",
      effort: "deep",
      responseName: "mesh-go:deep",
    });
    expect(resolveRequestedModel("claude-haiku-4-5", aliases)).toEqual({
      id: "mesh-go",
      responseName: "mesh-go",
    });
    // A legacy id answers with the current name.
    expect(resolveRequestedModel("titan-t1-ultra:max", aliases)).toEqual({
      id: "mesh-pro",
      effort: "max",
      responseName: "mesh-pro:max",
    });
    expect(resolveRequestedModel("claude-opus-4-8", aliases)).toEqual({
      id: "mesh-pro",
      responseName: "mesh-pro",
    });
    expect(resolveRequestedModel("gpt-4o", aliases)).toBeUndefined();
    expect(resolveRequestedModel("gpt-4o", { "gpt-*": "mesh-pro:max" })).toEqual({
      id: "mesh-pro",
      effort: "max",
      responseName: "mesh-pro",
    });
  });

  it("rejects alias targets that are not virtual models", () => {
    expect(() => makeConfig({ server: { modelAliases: { "gpt-*": "gpt-4o" } } })).toThrow(
      /must be a virtual model/,
    );
    expect(() => makeConfig({ server: { modelAliases: { "gpt-*": "mesh-pro:turbo" } } })).toThrow();
    expect(makeConfig({ server: { modelAliases: {} } }).server.modelAliases).toEqual({});
  });
});

describe("prompt too long detection", () => {
  it("recognizes the wording of the main providers", () => {
    expect(
      isPromptTooLong({ kind: "bad_request", detail: "prompt is too long: 250000 tokens > 200000" }),
    ).toBe(true);
    expect(isPromptTooLong({ kind: "bad_request", code: "context_length_exceeded" })).toBe(true);
    expect(
      isPromptTooLong({
        kind: "bad_request",
        detail: "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
      }),
    ).toBe(true);
    expect(isPromptTooLong({ kind: "bad_request", httpStatus: 413 })).toBe(true);
    expect(isPromptTooLong({ kind: "bad_request", detail: "tools.0.name: invalid" })).toBe(false);
    expect(isPromptTooLong(undefined)).toBe(false);
  });
});
