import type { NormalizedChunk } from "@openmesh/core";
import { sqliteSchema } from "@openmesh/db";
import { describe, expect, it } from "vitest";
import { continuationNote } from "../src/failover.js";
import { activePro, collect, makeConfig, mockAdapter } from "./helpers.js";

const config = makeConfig({
  credentials: [
    { id: "oa", provider: "openai", tier: "paid" },
    { id: "an", provider: "anthropic", tier: "paid" },
  ],
  profiles: {
    "mesh-pro": {
      mode: "priority",
      candidates: [
        { credential: "oa", model: "gpt-6.2-sol" },
        { credential: "an", model: "claude-sonnet-5-5" },
      ],
    },
  },
});
const ask = { messages: [{ role: "user" as const, content: "Weather in Rio and Lima?" }] };

describe("stateful failover (F2-05)", () => {
  it("continues on another provider after a break, with a tool call pending", async () => {
    const openai = mockAdapter("openai", {
      "gpt-6.2-sol": [
        {
          chunks: [
            { type: "text", text: "Let me check. " },
            { type: "tool_call", index: 0, id: "call_1", name: "weather", argumentsDelta: '{"city":"Rio"}' },
            { type: "tool_call", index: 1, id: "call_2", name: "weather", argumentsDelta: '{"ci' },
            { type: "tool_call", index: 1, argumentsDelta: 'ty":"Lima"}' },
          ],
          failAfter: 3,
        },
      ],
    });
    const anthropic = mockAdapter("anthropic", {
      "claude-sonnet-5-5": [
        {
          chunks: [
            { type: "tool_call", index: 0, id: "toolu_8", name: "weather", argumentsDelta: '{"city":"Rio"}' },
            {
              type: "tool_call",
              index: 1,
              id: "toolu_9",
              name: "weather",
              argumentsDelta: '{"city":"Lima"}',
            },
            { type: "usage", usage: { inputTokens: 50, outputTokens: 10 } },
            { type: "done", finishReason: "tool_calls" },
          ],
        },
      ],
    });
    const { pro, router } = await activePro(config, [openai, anthropic]);
    const events = await collect(
      router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" }),
    );

    // The client saw the text once and only the replacement's calls: the cut-off ones never left the router.
    const chunks = events.flatMap((e): NormalizedChunk[] => (e.type === "chunk" ? [e.chunk] : []));
    expect(chunks.filter((c) => c.type === "text").map((c) => c.type === "text" && c.text)).toEqual([
      "Let me check. ",
    ]);
    const calls = chunks.flatMap((c) => (c.type === "tool_call" && c.id ? [[c.index, c.id]] : []));
    expect(calls).toEqual([
      [0, "toolu_8"],
      [1, "toolu_9"],
    ]);

    // The replacement model got the conversation so far and redoes the pending calls itself.
    const resumed = anthropic.calls[0];
    expect(resumed?.model).toBe("claude-sonnet-5-5");
    expect(resumed?.messages.slice(0, 2)).toEqual([
      ask.messages[0],
      { role: "assistant", content: "Let me check. " },
    ]);
    expect(resumed?.messages[2]).toEqual({
      role: "user",
      content: continuationNote("Let me check. ", []),
    });

    const [checkpoint] = await pro.database.db.select().from(sqliteSchema.failoverCheckpoints);
    expect(checkpoint).toMatchObject({
      fromProvider: "openai",
      toProvider: "anthropic",
      partialOutput: "Let me check. ",
    });
    const end = events.at(-1);
    expect(end?.type === "end" && end.record.finalProvider).toBe("anthropic");
    pro.close();
  });

  it("a second switch continues from the client's messages, without repeating output", async () => {
    const chain = makeConfig({
      credentials: [
        { id: "oa", provider: "openai", tier: "paid" },
        { id: "an", provider: "anthropic", tier: "paid" },
        { id: "ge", provider: "gemini", tier: "paid" },
      ],
      profiles: {
        "mesh-pro": {
          mode: "priority",
          candidates: [
            { credential: "oa", model: "gpt-6.2-sol" },
            { credential: "an", model: "claude-sonnet-5-5" },
            { credential: "ge", model: "gemini-3.8-flash" },
          ],
        },
      },
    });
    const breaking = (id: string, model: string, text: string) =>
      mockAdapter(id, {
        [model]: [
          {
            chunks: [
              { type: "text", text },
              { type: "text", text: "lost" },
            ],
            failAfter: 1,
          },
        ],
      });
    const gemini = mockAdapter("gemini", {
      "gemini-3.8-flash": [{ chunks: [{ type: "text", text: "THIRD" }] }],
    });
    const { pro, router } = await activePro(chain, [
      breaking("openai", "gpt-6.2-sol", "FIRST "),
      breaking("anthropic", "claude-sonnet-5-5", "SECOND "),
      gemini,
    ]);
    await collect(router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" }));
    expect(gemini.calls[0]?.messages).toEqual([
      ask.messages[0],
      { role: "assistant", content: "FIRST SECOND " },
      { role: "user", content: continuationNote("FIRST SECOND ", []) },
    ]);
    pro.close();
  });

  it("a budget downgrade during a switch continues the stream on Mesh Go", async () => {
    const tiered = makeConfig({
      credentials: [
        { id: "oa", provider: "openai", tier: "paid" },
        { id: "an", provider: "anthropic", tier: "paid" },
        { id: "gq", provider: "groq", tier: "free" },
      ],
      profiles: {
        "mesh-pro": {
          mode: "priority",
          candidates: [
            { credential: "oa", model: "gpt-6.2-sol" },
            { credential: "an", model: "claude-sonnet-5-5" },
          ],
        },
        "mesh-go": { mode: "priority", candidates: [{ credential: "gq", model: "gpt-oss-120b" }] },
      },
    });
    const anthropic = mockAdapter("anthropic", {
      "claude-sonnet-5-5": [{ chunks: [{ type: "text", text: "never" }] }],
    });
    const groq = mockAdapter("groq", { "gpt-oss-120b": [{ chunks: [{ type: "text", text: "rest" }] }] });
    const { pro, router, events } = await activePro(tiered, [
      mockAdapter("openai", {
        "gpt-6.2-sol": [
          {
            chunks: [
              { type: "text", text: "start " },
              { type: "text", text: "x" },
            ],
            failAfter: 1,
          },
        ],
      }),
      anthropic,
      groq,
    ]);
    // Enough for the first paid attempt (about 7,000 micros), not for a second one.
    await pro.inspector.setBudgets([
      {
        id: "cap",
        scope: "global",
        period: "day",
        limitMicros: 8_000,
        currency: "USD",
        action: "downgrade",
        alertThresholds: [100],
        enabled: true,
      },
    ]);
    const out = await collect(
      router.route({
        virtualModel: "mesh-pro",
        request: { messages: [{ role: "user", content: "x".repeat(1000) }], maxTokens: 500 },
        effort: "balanced",
      }),
    );
    const text = out.map((e) => (e.type === "chunk" && e.chunk.type === "text" ? e.chunk.text : "")).join("");
    expect(text).toBe("start rest");
    expect(anthropic.calls).toHaveLength(0);
    expect(groq.calls).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ type: "budget.action", action: "downgraded" }));
    pro.close();
  });

  it("fails cleanly when no other candidate is left", async () => {
    const solo = makeConfig({
      credentials: [{ id: "oa", provider: "openai", tier: "paid" }],
      profiles: {
        "mesh-pro": { mode: "priority", candidates: [{ credential: "oa", model: "gpt-6.2-sol" }] },
      },
    });
    const openai = mockAdapter("openai", {
      "gpt-6.2-sol": [
        {
          chunks: [
            { type: "text", text: "a" },
            { type: "text", text: "b" },
          ],
          failAfter: 1,
        },
      ],
    });
    const { pro, router } = await activePro(solo, [openai]);
    await expect(
      collect(router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" })),
    ).rejects.toThrow();
    expect(await pro.database.db.select().from(sqliteSchema.failoverCheckpoints)).toEqual([]);
    pro.close();
  });
});
