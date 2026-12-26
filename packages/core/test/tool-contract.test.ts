import { expect, it } from "vitest";
import type { NormalizedChunk } from "../src/contracts/index.js";
import { silentLogger } from "../src/logging/index.js";
import { ignisSchema } from "../src/providers/ignis/index.js";
import { Router } from "../src/router/index.js";
import { createApp } from "../src/server/index.js";
import { matches } from "../src/server/tool-contract.js";
import { credentialsOf, makeConfig, mockAdapter, textChunks } from "./helpers.js";

const pair = {
  type: "array",
  prefixItems: [{ type: "number" }, { type: "number" }],
  items: false,
  minItems: 2,
  maxItems: 2,
};
const parameters = {
  type: "object",
  properties: {
    arquivos: { type: "array", items: { type: "string" } },
    opcoes: { type: "object", additionalProperties: { type: "boolean" } },
    p: pair,
  },
  required: ["arquivos", "opcoes"],
  additionalProperties: false,
};
const good = { arquivos: ['"ação".txt', "b.txt"], opcoes: { ler: true } };
const tools = [{ type: "function", function: { name: "ler", parameters } }];
function fixture(chunks: NormalizedChunk[] = textChunks("ok")) {
  const config = makeConfig({
    credentials: [{ id: "fixture", provider: "mock", tier: "local" }],
    profiles: { "mesh-go": { mode: "direct", lockedModel: { credential: "fixture", model: "q" } } },
  });
  const adapter = mockAdapter("mock", { q: [{ chunks }, { chunks }, { chunks }] }, "local");
  const router = new Router({
    config,
    credentials: credentialsOf(config),
    adapters: new Map([["mock", adapter]]),
    logger: silentLogger,
  });
  const apiKey = crypto.randomUUID();
  const app = createApp({ router, apiKey, logger: silentLogger });
  const post = (body: object, path = "chat/completions", session = "a") =>
    app.request("/v1/" + path, {
      method: "POST",
      headers: {
        authorization: "Bearer " + apiKey,
        "content-type": "application/json",
        "x-session-id": session,
        "x-request-id": "req-1",
      },
      body: JSON.stringify({ model: "mesh-go", ...body }),
    });
  return { post, adapter };
}
const replay = (args: unknown) => ({
  tools,
  messages: [
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "x", function: { name: "ler", arguments: args } }],
    },
  ],
});
const anthropic = (input: unknown) => ({
  max_tokens: 20,
  messages: [{ role: "assistant", content: [{ type: "tool_use", name: "ler", id: "t", input }] }],
});
it("rejects malformed history in all three protocols before selecting an adapter", async () => {
  const { post, adapter } = fixture();
  for (const data of [
    "[]",
    "null",
    "42",
    "true",
    JSON.stringify(JSON.stringify(good)),
    '{"a":',
    JSON.stringify({ ...good, p: [2] }),
    JSON.stringify({ ...good, opcoes: { ler: 1 } }),
  ]) {
    const result = await post(replay(data));
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({
      error: { type: "invalid_request_error", param: "messages.0.tool_calls.0.function.arguments" },
    });
    expect((await post(anthropic(data), "messages")).status).toBe(400);
  }
  expect((await post(replay(good))).status).toBe(400);
  expect(
    (
      await post(
        { input: [{ type: "function_call", name: "ler", call_id: "x", arguments: "[]" }] },
        "responses",
      )
    ).status,
  ).toBe(400);
  expect(adapter.calls).toHaveLength(0);
  expect((await post(replay(JSON.stringify(good)))).status).toBe(200);
  expect((await post(anthropic(good), "messages")).status).toBe(200);
  expect(adapter.calls[0]?.request.messages[0]?.toolCalls?.[0]?.arguments).toEqual(JSON.stringify(good));
});
const turn = { messages: [{ role: "user", content: "teste" }], tools };
const deltas: NormalizedChunk[] = [
  { type: "reasoning", text: "ler({})" },
  { type: "tool_call", index: 0, id: "x", name: "ler", argumentsDelta: JSON.stringify(good).slice(0, 15) },
  { type: "tool_call", index: 1, id: "y", name: "ler", argumentsDelta: '{"arquivos":' },
  { type: "tool_call", index: 0, argumentsDelta: JSON.stringify(good).slice(15) },
  { type: "tool_call", index: 1, argumentsDelta: '[],"opcoes":{},"p":[2.5,-3]}' },
  { type: "done", finishReason: "tool_calls" },
  { type: "done", finishReason: "tool_calls" },
];
it("validates the completed parallel turn once per session and request", async () => {
  const { post } = fixture(deltas);
  const res = await post(turn);
  expect(res.status).toBe(200);
  const j = (await res.json()) as {
    choices: { message: { tool_calls: { id: string; function: { arguments: string } }[] } }[];
  };
  const calls = j.choices[0]?.message.tool_calls ?? [];
  expect(calls.map((x) => x.id)).toEqual(["x", "y"]);
  expect(JSON.parse(calls[0]?.function.arguments ?? "")).toEqual(good);
  expect((await post(turn)).status).toBe(502);
  expect((await post(turn, "chat/completions", "second")).status).toBe(200);
});
it("fails closed on an incomplete argument, changed id or wrong tuple and never emits an action", async () => {
  for (const chunks of [
    deltas.slice(0, 3),
    [...deltas.slice(0, 3), { type: "tool_call", index: 0, id: "changed", argumentsDelta: "}" } as const],
    [
      {
        type: "tool_call",
        index: 0,
        id: "x",
        name: "ler",
        argumentsDelta: JSON.stringify({ ...good, p: [3] }),
      } as const,
    ],
  ]) {
    const { post, adapter } = fixture([...chunks, { type: "done", finishReason: "tool_calls" }]);
    const res = await post({ ...turn, stream: true });
    const stream = await res.text();
    expect(stream).toContain("error");
    expect(stream).not.toContain('"tool_calls":');
    expect(adapter.calls).toHaveLength(1);
  }
});
it("says that the answer was cut instead of failing or sending half a call", async () => {
  const { post } = fixture([...deltas.slice(0, 3), { type: "done", finishReason: "length" }]);
  const res = await post(turn);
  expect(res.status).toBe(200);
  const { choices } = (await res.json()) as { choices: { finish_reason: string; message: object }[] };
  expect(choices[0]?.finish_reason).toBe("length");
  expect(choices[0]?.message).not.toHaveProperty("tool_calls");
});
it("lets calls through when the schema uses rules that only the client can check", () => {
  const call = { regra: "abc", n: 1 };
  for (const extra of [
    { properties: { regra: { type: "string", pattern: "^a" }, n: { type: "integer" } } },
    { properties: { n: { type: "integer" } }, patternProperties: { "^r": {} }, additionalProperties: false },
    { propertyNames: { maxLength: 9 } },
    { properties: { regra: { not: { pattern: "^b" } } } },
    { properties: { regra: { $ref: "https://example.com/s.json" } } },
  ])
    expect(matches(call, { type: "object", ...extra })).toBe(true);
  // A property that is only named like a rule is still checked.
  const named = { type: "object", properties: { pattern: { type: "string" } } };
  expect([matches({ pattern: "x" }, named), matches({ pattern: 1 }, named)]).toEqual([true, false]);
});
it("preserves closed tuples in tool schemas and structured output", async () => {
  for (const value of [[1], [1, 2, 3], [1, "2"], null, []]) {
    expect(matches(value, pair)).toBe(false);
    const { post } = fixture(textChunks(JSON.stringify(value)));
    expect(
      (
        await post({
          ...turn,
          response_format: {
            type: "json_schema",
            json_schema: { name: "point", schema: pair, strict: true },
          },
        })
      ).status,
    ).toBe(502);
  }
  expect(matches([1, 2], pair)).toBe(true);
  const { post } = fixture(textChunks("[1,2]"));
  expect(
    (
      await post({
        ...turn,
        response_format: { type: "json_schema", json_schema: { name: "point", schema: pair, strict: true } },
      })
    ).status,
  ).toBe(200);
});

it("converts only the equivalent pair dialect and leaves the original client schema unchanged", () => {
  const out = ignisSchema(parameters) as typeof parameters;
  expect(out.properties.p).toEqual({ type: "array", minItems: 2, maxItems: 2, items: { type: "number" } });
  expect(parameters.properties.p.items).toBe(false);
  for (const p of [[], [1], [1, 2], [1, "2"], [1, 2, 3]])
    expect(matches(p, out.properties.p)).toBe(matches(p, pair));
  const mixed = { ...pair, prefixItems: [{ type: "number" }, { type: "string" }] };
  expect(ignisSchema(mixed)).toEqual(mixed);
});
