import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { silentLogger } from "../src/logging/index.js";
import { Router } from "../src/router/index.js";
import { createApp } from "../src/server/index.js";
import { responsesBody, responsesRequest } from "../src/server/responses-input.js";
import { credentialsOf, makeConfig, mockAdapter, type Step, textChunks } from "./helpers.js";

function setup(steps: Step[], boundModel?: string) {
  const model = boundModel ?? "local-fixture";
  const config = makeConfig({
    credentials: [{ id: "fixture", provider: "mock", tier: "local" }],
    profiles: { "mesh-go": { mode: "direct", lockedModel: { credential: "fixture", model } } },
  });
  const adapter = mockAdapter("mock", { [model]: steps }, "local");
  const router = new Router({
    config,
    credentials: credentialsOf(config),
    adapters: new Map([["mock", adapter]]),
    logger: silentLogger,
    sameCandidateRetries: 0,
  });
  const apiKey = crypto.randomUUID();
  const app = createApp({ router, apiKey, logger: silentLogger, ...(boundModel && { boundModel }) });
  const client = new OpenAI({
    apiKey,
    baseURL: "http://openmesh.test/v1",
    maxRetries: 0,
    fetch: async (url, init) => app.fetch(new Request(url, init)),
  });
  const post = (body: unknown, key: string = apiKey) =>
    app.request("/v1/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { adapter, client, post };
}

describe("Responses API", () => {
  it("accepts SDK input and returns the model, output text, usage and reasoning effort", async () => {
    const { client, adapter } = setup([{ chunks: textChunks("Olá mundo") }]);
    const { data, response } = await client.responses
      .create({
        model: "mesh-go",
        instructions: "Be brief.",
        input: [
          { role: "developer", content: "Speak Portuguese." },
          {
            role: "user",
            content: [
              { type: "input_text", text: "Describe." },
              { type: "input_image", image_url: "https://example.org/image.png", detail: "low" },
            ],
          },
        ],
        reasoning: { effort: "high" },
        max_output_tokens: 44,
        store: false,
      })
      .withResponse();
    expect(data.output_text).toBe("Olá mundo");
    expect(data).toMatchObject({
      model: "mesh-go",
      status: "completed",
      store: false,
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    });
    expect(response.headers.get("x-openmesh-effort")).toBe("deep");
    expect(adapter.calls[0]?.request).toMatchObject({
      model: "local-fixture",
      maxTokens: 44,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "system", content: "Speak Portuguese." },
        {
          role: "user",
          content: [
            { type: "text", text: "Describe." },
            { type: "image", url: "https://example.org/image.png", detail: "low" },
          ],
        },
      ],
    });
  });

  it("reassembles streamed reasoning, text and interleaved functions in the official SDK, then replays their outputs", async () => {
    const { client, adapter } = setup(
      [
        {
          chunks: [
            { type: "reasoning", text: "Check both." },
            { type: "text", text: "Checking." },
            { type: "tool_call", index: 0, id: "call_a", argumentsDelta: '{"key"' },
            { type: "tool_call", index: 0, name: "get", argumentsDelta: ":" },
            { type: "tool_call", index: 1, id: "call_b", name: "get", argumentsDelta: '{"key":' },
            { type: "tool_call", index: 0, argumentsDelta: '"a"}' },
            { type: "tool_call", index: 1, argumentsDelta: '"b"}' },
            { type: "done", finishReason: "tool_calls" },
          ],
        },
        { chunks: textChunks("Finished.") },
      ],
      "local/fixture-v1",
    );
    const model = "local/fixture-v1";
    const input = [{ role: "user" as const, content: "Check both." }];
    const tools = [
      {
        type: "function" as const,
        name: "get",
        description: "Read a value.",
        parameters: { type: "object", properties: { key: { type: "string" } } },
        strict: false,
      },
    ];
    const stream = client.responses.stream({ model, input, tools, store: false });
    const types: string[] = [];
    const seq: number[] = [];
    stream.on("event", (event) => {
      types.push(event.type);
      seq.push(event.sequence_number);
    });
    const final = await stream.finalResponse();
    expect(final.model).toBe(model);
    expect(types.filter((t) => t === "response.output_item.done")).toHaveLength(4);
    expect(types.indexOf("response.reasoning_summary_text.done")).toBeLessThan(
      types.indexOf("response.output_text.delta"),
    );
    expect(types.indexOf("response.output_text.done")).toBeLessThan(
      types.indexOf("response.function_call_arguments.delta"),
    );
    expect(seq).toEqual(seq.map((_, index) => index));
    expect(types.slice(0, 2)).toEqual(["response.created", "response.in_progress"]);
    expect(types.at(-1)).toBe("response.completed");
    expect(final.output).toMatchObject([
      { type: "reasoning", summary: [{ text: "Check both." }] },
      { type: "message", content: [{ text: "Checking." }] },
      { type: "function_call", call_id: "call_a", name: "get", arguments: '{"key":"a"}' },
      { type: "function_call", call_id: "call_b", name: "get", arguments: '{"key":"b"}' },
    ]);
    const next = await client.responses.create({
      model,
      tools,
      store: false,
      input: [
        ...input,
        ...final.output.filter(
          (item) => item.type === "message" || item.type === "reasoning" || item.type === "function_call",
        ),
        { type: "function_call_output", call_id: "call_a", output: "One" },
        { type: "function_call_output", call_id: "call_b", output: "Two" },
      ],
    });
    expect(next.output_text).toBe("Finished.");
    expect(adapter.calls[1]?.request.messages.slice(-2)).toEqual([
      { role: "tool", toolCallId: "call_a", content: "One" },
      { role: "tool", toolCallId: "call_b", content: "Two" },
    ]);
  });

  it("keeps namespace functions distinct when flattening requests and replaying tool calls", () => {
    const converted = responsesRequest(
      responsesBody.parse({
        model: "mesh-go",
        input: [{ type: "function_call", namespace: "repo", name: "read", call_id: "call", arguments: "{}" }],
        tools: [
          { type: "function", name: "read" },
          { type: "namespace", name: "repo", tools: [{ type: "function", name: "read" }] },
        ],
        tool_choice: { type: "function", name: "read", namespace: "repo" },
      }),
    );
    const name = converted?.request.tools?.[1]?.name;
    expect(name).toMatch(/^read__[0-9a-f]{12}$/);
    expect(converted?.names.get(name ?? "")).toEqual({ name: "read", namespace: "repo" });
    expect(converted?.request.messages[0]?.toolCalls?.[0]?.name).toBe(name);
    expect(converted?.request.toolChoice).toEqual({ name });
  });

  it("reports truncated output and a provider failure after partial SSE without a successful terminal event", async () => {
    const { client } = setup([
      {
        chunks: [
          { type: "text", text: "part" },
          { type: "done", finishReason: "length" },
        ],
      },
    ]);
    expect(await client.responses.create({ model: "mesh-go", input: "Hi" })).toMatchObject({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [{ status: "incomplete" }],
    });
    const { post } = setup([{ chunks: textChunks("some text"), failAfter: 1 }]);
    const res = await post({ model: "mesh-go", input: "hi", stream: true });
    const sse = await res.text();
    expect(sse).toContain("event: response.output_text.delta\n");
    expect(sse).toContain("event: response.failed\n");
    expect(sse).not.toContain("event: response.completed\n");
  });

  it("authenticates before routing and rejects out-of-scope models, hosted tools, stored sessions and invalid input", async () => {
    const { post, adapter } = setup([{ chunks: textChunks("ok") }], "fixture");
    expect((await post({ model: "fixture", input: "hello" }, "invalid")).status).toBe(401);
    expect((await post({ model: "mesh-go", input: "hello" })).status).toBe(404);
    for (const extra of [
      { store: true },
      { previous_response_id: "resp_1" },
      { tools: [{ type: "web_search" }] },
      { input: [{ type: "item_reference", id: "old" }] },
    ]) {
      const res = await post({ model: "fixture", input: "hello", ...extra });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { type: "invalid_request_error" } });
    }
    expect(adapter.calls).toHaveLength(0);
  });
});
