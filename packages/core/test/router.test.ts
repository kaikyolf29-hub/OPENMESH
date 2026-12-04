import { describe, expect, it } from "vitest";
import type { NormalizedChatRequest, RequestRecord, RouterHooks, ToolCall } from "../src/contracts/index.js";
import { FakeClock } from "../src/resilience/index.js";
import { buildCandidates, Router, RouterError, type RouterEvent } from "../src/router/index.js";
import { collect, credentialsOf, makeConfig, mockAdapter, textChunks } from "./helpers.js";

const threeFree = makeConfig({
  credentials: [
    { id: "a", provider: "mock", tier: "free" },
    { id: "b", provider: "mock", tier: "free" },
    { id: "c", provider: "mock", tier: "free" },
  ],
  profiles: {
    "mesh-go": {
      mode: "priority",
      candidates: [
        { credential: "a", model: "m-a" },
        { credential: "b", model: "m-b" },
        { credential: "c", model: "m-c" },
      ],
    },
  },
});

function routerWith(
  adapter: ReturnType<typeof mockAdapter>,
  config = threeFree,
  extra: Partial<ConstructorParameters<typeof Router>[0]> = {},
) {
  return new Router({
    config,
    adapters: new Map([[adapter.id, adapter]]),
    credentials: credentialsOf(config),
    sameCandidateRetries: 0,
    backoff: { baseMs: 1, maxMs: 1 },
    ...extra,
  });
}

const ask = { messages: [{ role: "user" as const, content: "hello there" }] };

function textOf(events: RouterEvent[]): string {
  return events.map((e) => (e.type === "chunk" && e.chunk.type === "text" ? e.chunk.text : "")).join("");
}

describe("router fallback", () => {
  it("429 on the 1st and 503 on the 2nd ends on the 3rd candidate", async () => {
    const adapter = mockAdapter("mock", {
      "m-a": [{ fail: 429, headers: { "retry-after": "30" } }],
      "m-b": [{ fail: 503 }],
      "m-c": [{ chunks: textChunks("answer from c") }],
    });
    const router = routerWith(adapter);
    const events = await collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" }));

    expect(adapter.calls.map((c) => c.model)).toEqual(["m-a", "m-b", "m-c"]);
    const start = events.find((e) => e.type === "start");
    expect(start?.type === "start" && start.candidate.model).toBe("m-c");
    expect(textOf(events)).toBe("answer from c");
    const end = events.at(-1);
    expect(end?.type).toBe("end");
    if (end?.type === "end") {
      expect(end.record.status).toBe("ok");
      expect(end.record.virtualModel).toBe("mesh-go");
      expect(end.record.finalModel).toBe("m-c");
      expect(end.record.attempts.map((a) => a.outcome)).toEqual(["rate_limit", "server", "ok"]);
    }
    // The 429 opened a's circuit for the Retry-After window.
    expect(router.breaker.state("a")).toBe("open");
  });

  it("retries a transient failure once on the same candidate before moving on", async () => {
    const adapter = mockAdapter("mock", {
      "m-a": [{ fail: 500 }, { chunks: textChunks("second try") }],
    });
    const router = routerWith(adapter, threeFree, { sameCandidateRetries: 1 });
    const events = await collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" }));
    expect(adapter.calls.map((c) => c.model)).toEqual(["m-a", "m-a"]);
    expect(textOf(events)).toBe("second try");
  });

  it("does not retry auth errors and does not fall back after the first token", async () => {
    const adapter = mockAdapter("mock", {
      "m-a": [{ fail: 401 }],
      "m-b": [{ chunks: textChunks("partial answer here"), failAfter: 1 }],
      "m-c": [{ chunks: textChunks("never") }],
    });
    const router = routerWith(adapter, threeFree, { sameCandidateRetries: 1 });
    const events: RouterEvent[] = [];
    await expect(async () => {
      for await (const e of router.route({
        virtualModel: "mesh-go",
        request: ask,
        effort: "balanced",
      }))
        events.push(e);
    }).rejects.toMatchObject({ code: "stream_interrupted" });
    expect(adapter.calls.map((c) => c.model)).toEqual(["m-a", "m-b"]);
    expect(textOf(events)).toBe("partial ");
  });

  it("skips candidates with an open circuit and reports no_candidates with a retry hint", async () => {
    const clock = new FakeClock(1_000);
    const adapter = mockAdapter("mock", { "m-a": [{ fail: 429, headers: { "retry-after": "10" } }] });
    const config = makeConfig({
      credentials: [{ id: "a", provider: "mock", tier: "free" }],
      profiles: { "mesh-go": { candidates: [{ credential: "a", model: "m-a" }] } },
    });
    const router = routerWith(adapter, config, { clock });
    await expect(
      collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" })),
    ).rejects.toMatchObject({
      code: "all_failed",
    });
    const err = await collect(
      router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect((err as RouterError).code).toBe("no_candidates");
    expect((err as RouterError).extra.retryAfterMs).toBe(10_000);
    expect(adapter.calls).toHaveLength(1);
  });

  it("uses only the locked model in direct mode", async () => {
    const config = makeConfig({
      credentials: [
        { id: "a", provider: "mock", tier: "paid" },
        { id: "b", provider: "mock", tier: "paid" },
      ],
      profiles: {
        "mesh-pro": {
          mode: "direct",
          lockedModel: { credential: "b", model: "m-b" },
          candidates: [{ credential: "a", model: "m-a" }],
        },
      },
    });
    const adapter = mockAdapter("mock", { "m-a": [{ chunks: textChunks("a") }], "m-b": [{ fail: 503 }] });
    const router = routerWith(adapter, config);
    await expect(
      collect(router.route({ virtualModel: "mesh-pro", request: ask, effort: "max" })),
    ).rejects.toMatchObject({
      code: "all_failed",
    });
    expect(adapter.calls.map((c) => c.model)).toEqual(["m-b"]);
  });

  it("falls back to local Ignis models when every paid provider fails (offline fallback)", async () => {
    const config = makeConfig({
      credentials: [
        { id: "anthropic", provider: "mock", tier: "paid" },
        { id: "ignis", provider: "mock", tier: "local" },
      ],
      profiles: {
        "mesh-go": { candidates: [{ credential: "ignis", model: "qwen3-8b" }] },
        "mesh-pro": { candidates: [{ credential: "anthropic", model: "claude-x" }] },
      },
    });
    const adapter = mockAdapter("mock", {
      "claude-x": [{ fail: 402 }],
      "qwen3-8b": [{ chunks: textChunks("local answer") }],
    });
    const router = routerWith(adapter, config);
    const events = await collect(
      router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" }),
    );
    expect(textOf(events)).toBe("local answer");
    const plan = buildCandidates(config, {
      virtualModel: "mesh-pro",
      effort: "balanced",
      intent: "chat",
    });
    expect(plan.map((c) => [c.model, c.offlineFallback ?? false])).toEqual([
      ["claude-x", false],
      ["qwen3-8b", true],
    ]);
  });

  it("sets reasoning from the effort unless the request already says", async () => {
    const adapter = mockAdapter("mock", { "m-a": [{ chunks: textChunks("ok") }] });
    const router = routerWith(adapter);
    await collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "instant" }));
    await collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "deep" }));
    await collect(
      router.route({ virtualModel: "mesh-go", request: { ...ask, reasoning: false }, effort: "max" }),
    );
    expect(adapter.calls.map((c) => c.request.reasoning)).toEqual([false, true, false]);
    // The resolved effort reaches the adapter, which maps it to the provider's own control.
    expect(adapter.calls.map((c) => c.request.effort)).toEqual(["instant", "deep", "max"]);
  });
});

describe("candidate planning", () => {
  const config = makeConfig({
    credentials: [
      { id: "x", provider: "mock", tier: "free" },
      { id: "ignis", provider: "mock", tier: "local" },
    ],
    profiles: {
      "mesh-go": {
        mode: "auto",
        candidates: [
          { credential: "ignis", model: "small", efforts: ["instant"] },
          { credential: "x", model: "general" },
          { credential: "x", model: "coder", intents: ["code"] },
          { credential: "x", model: "off", enabled: false },
        ],
      },
    },
  });

  it("puts candidates that name the intent first in auto mode", () => {
    const plan = buildCandidates(config, {
      virtualModel: "mesh-go",
      effort: "balanced",
      intent: "code",
    });
    expect(plan.map((c) => c.model)).toEqual(["coder", "general", "small"]);
    expect(plan.at(-1)?.offlineFallback).toBe(true);
  });

  it("filters by effort and skips disabled candidates", () => {
    const plan = buildCandidates(config, {
      virtualModel: "mesh-go",
      effort: "instant",
      intent: "chat",
    });
    expect(plan.map((c) => c.model)).toEqual(["small", "general"]);
  });
});

describe("router hooks", () => {
  const config = makeConfig({
    credentials: [
      { id: "paid", provider: "mock", tier: "paid" },
      { id: "free", provider: "mock", tier: "free" },
    ],
    profiles: {
      "mesh-pro": { candidates: [{ credential: "paid", model: "big" }] },
      "mesh-go": { candidates: [{ credential: "free", model: "small" }] },
    },
  });

  it("blocks when beforeAttempt says so and records it", async () => {
    const records: unknown[] = [];
    const hooks: RouterHooks = {
      beforeAttempt: async () => ({ block: { reasonKey: "server.error.allFailed", params: { model: "x" } } }),
      afterRequest: async (r) => {
        records.push(r);
      },
    };
    const adapter = mockAdapter("mock", { big: [{ chunks: textChunks("no") }] });
    const router = routerWith(adapter, config, { hooks });
    await expect(
      collect(router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" })),
    ).rejects.toMatchObject({
      code: "blocked",
    });
    expect(adapter.calls).toHaveLength(0);
    expect(records).toMatchObject([{ status: "blocked", budgetAction: "blocked" }]);
  });

  it("downgrades to another virtual model's candidates, keeping the requested model in the record", async () => {
    const hooks: RouterHooks = {
      beforeAttempt: async (ctx) => (ctx.candidate.tier === "paid" ? { downgradeTo: "mesh-go" } : "proceed"),
    };
    const adapter = mockAdapter("mock", {
      big: [{ chunks: textChunks("no") }],
      small: [{ chunks: textChunks("cheap") }],
    });
    const router = routerWith(adapter, config, { hooks });
    const events = await collect(
      router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" }),
    );
    expect(textOf(events)).toBe("cheap");
    const end = events.at(-1);
    expect(end?.type === "end" && end.record).toMatchObject({
      virtualModel: "mesh-pro",
      budgetAction: "downgraded",
      finalModel: "small",
    });
  });

  it("lets onStreamFailure resume a broken stream on another candidate", async () => {
    let seenPartial = "";
    const hooks: RouterHooks = {
      onStreamFailure: async (ctx) => {
        seenPartial = ctx.partialText;
        return {
          candidate: { credentialId: "free", provider: "mock", model: "small", tier: "free" },
          request: { ...(ctx.request as NormalizedChatRequest), model: "small" },
        };
      },
    };
    const adapter = mockAdapter("mock", {
      big: [{ chunks: textChunks("one two three"), failAfter: 2 }],
      small: [{ chunks: textChunks("three") }],
    });
    const router = routerWith(adapter, config, { hooks });
    const events = await collect(
      router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" }),
    );
    expect(seenPartial).toBe("one two ");
    expect(events.some((e) => e.type === "switch")).toBe(true);
    expect(textOf(events)).toBe("one two three");
    expect(events.filter((e) => e.type === "start")).toHaveLength(1);
  });

  it("holds interleaved parallel tool calls until the attempt finishes", async () => {
    const call = (id: string | undefined, args: string, index: number) => ({
      type: "tool_call" as const,
      index,
      ...(id ? { id, name: "lookup" } : {}),
      argumentsDelta: args,
    });
    const hooks: RouterHooks = {
      onStreamFailure: async (ctx) => {
        expect(ctx.partialToolCalls).toEqual([]);
        return {
          candidate: { credentialId: "free", provider: "mock", model: "small", tier: "free" },
          request: { ...(ctx.request as NormalizedChatRequest), model: "small" },
        };
      },
    };
    const adapter = mockAdapter("mock", {
      // Deltas of two parallel calls arrive interleaved; the stream breaks before either is done.
      big: [
        {
          chunks: [
            { type: "text", text: "Looking up both. " },
            call("call_a", '{"a":', 0),
            call("call_x", '{"x":', 1),
            call(undefined, "1}", 0),
            call(undefined, "2}", 1),
          ],
          failAfter: 4,
        },
      ],
      small: [{ chunks: [call("call_b", '{"b":2}', 0), { type: "done", finishReason: "tool_calls" }] }],
    });
    const router = routerWith(adapter, config, { hooks });
    const events = await collect(
      router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" }),
    );
    const calls = events.flatMap((e) =>
      e.type === "chunk" && e.chunk.type === "tool_call" ? [e.chunk] : [],
    );
    expect(calls.map((c) => [c.index, c.id, c.argumentsDelta])).toEqual([[0, "call_b", '{"b":2}']]);
  });

  it("never sends a half-written tool call when the stream fails mid-arguments", async () => {
    let seen: ToolCall[] | undefined;
    const hooks: RouterHooks = {
      onStreamFailure: async (ctx) => {
        seen = ctx.partialToolCalls;
        return {
          candidate: { credentialId: "free", provider: "mock", model: "small", tier: "free" },
          request: { ...(ctx.request as NormalizedChatRequest), model: "small" },
        };
      },
    };
    const adapter = mockAdapter("mock", {
      big: [
        {
          chunks: [
            { type: "text", text: "Checking. " },
            { type: "tool_call", index: 0, id: "call_a", name: "lookup", argumentsDelta: '{"city":' },
            { type: "tool_call", index: 0, argumentsDelta: '"Rio"}' },
          ],
          failAfter: 2,
        },
      ],
      small: [
        {
          chunks: [
            { type: "tool_call", index: 0, id: "call_b", name: "lookup", argumentsDelta: '{"city":"Rio"}' },
          ],
        },
      ],
    });
    const router = routerWith(adapter, config, { hooks });
    const events = await collect(
      router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" }),
    );
    const chunks = events.flatMap((e) => (e.type === "chunk" ? [e.chunk] : []));
    expect(seen).toEqual([]);
    expect(chunks.filter((c) => c.type === "tool_call").map((c) => c.id)).toEqual(["call_b"]);
    expect(chunks[0]).toEqual({ type: "text", text: "Checking. " });
  });
});

describe("review fixes", () => {
  const config = makeConfig({
    credentials: [
      { id: "paid", provider: "mock", tier: "paid" },
      { id: "free", provider: "mock", tier: "free" },
    ],
    profiles: {
      "mesh-pro": { candidates: [{ credential: "paid", model: "big" }] },
      "mesh-go": { candidates: [{ credential: "free", model: "small" }] },
    },
  });

  it("runs the spending preflight before resuming on a replacement candidate", async () => {
    const checked: string[] = [];
    const hooks: RouterHooks = {
      beforeAttempt: async (ctx) => {
        checked.push(ctx.candidate.model);
        return ctx.candidate.model === "pricey"
          ? { block: { reasonKey: "server.error.allFailed" } }
          : "proceed";
      },
      onStreamFailure: async (ctx) => ({
        candidate: { credentialId: "paid", provider: "mock", model: "pricey", tier: "paid" },
        request: { ...(ctx.request as NormalizedChatRequest), model: "pricey" },
      }),
    };
    const adapter = mockAdapter("mock", {
      big: [{ chunks: textChunks("one two three"), failAfter: 1 }],
      pricey: [{ chunks: textChunks("should not run") }],
    });
    const router = routerWith(adapter, config, { hooks });
    await expect(
      collect(router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" })),
    ).rejects.toMatchObject({
      code: "stream_interrupted",
    });
    expect(checked).toEqual(["big", "pricey"]);
    expect(adapter.calls.map((c) => c.model)).toEqual(["big"]);
  });

  it("numbers stream-failure contexts across successive resumes", async () => {
    const seen: number[] = [];
    const hooks: RouterHooks = {
      onStreamFailure: async (ctx) => {
        seen.push(ctx.attempt);
        if (seen.length > 2) return undefined;
        return {
          candidate: { credentialId: "free", provider: "mock", model: "small", tier: "free" },
          request: { ...(ctx.request as NormalizedChatRequest), model: "small" },
        };
      },
    };
    const adapter = mockAdapter("mock", {
      big: [{ chunks: textChunks("one two three"), failAfter: 1 }],
      small: [{ chunks: textChunks("two three"), failAfter: 1 }],
    });
    const router = routerWith(adapter, config, { hooks });
    await expect(
      collect(router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" })),
    ).rejects.toMatchObject({ code: "stream_interrupted" });
    expect(seen).toEqual([1, 2, 3]);
  });

  it("does not resume on a replacement whose quota is exhausted", async () => {
    const hooks: RouterHooks = {
      onStreamFailure: async (ctx) => ({
        candidate: { credentialId: "free", provider: "mock", model: "small", tier: "free" },
        request: { ...(ctx.request as NormalizedChatRequest), model: "small" },
      }),
    };
    const adapter = mockAdapter("mock", {
      big: [{ chunks: textChunks("one two three"), failAfter: 1 }],
      small: [{ chunks: textChunks("should not run") }],
    });
    const router = routerWith(adapter, config, { hooks });
    router.quota.markExhausted("free", Date.now() + 60_000);
    await expect(
      collect(router.route({ virtualModel: "mesh-pro", request: ask, effort: "balanced" })),
    ).rejects.toMatchObject({ code: "stream_interrupted" });
    expect(adapter.calls.map((c) => c.model)).toEqual(["big"]);
  });

  it("gives back a half-open probe when the consumer closes the stream early", async () => {
    const clock = new FakeClock(0);
    const adapter = mockAdapter("mock", { small: [{ fail: 503 }, { chunks: textChunks("a b c d") }] });
    const router = routerWith(adapter, config, { clock });
    router.breaker.recordFailure("free", { kind: "unavailable" });
    clock.advance(60_000);
    expect(router.breaker.state("free")).toBe("half_open");

    const gen = router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" });
    // The first route attempt fails (503) while probing; probe is settled by the failure.
    await expect(collect(gen)).rejects.toBeInstanceOf(RouterError);
    clock.advance(600_000);
    expect(router.breaker.state("free")).toBe("half_open");

    const gen2 = router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" });
    const first = await gen2.next();
    expect(first.value).toMatchObject({ type: "start" });
    await gen2.return(undefined);
    // Closed mid-stream without a verdict: the probe is free again for the next request.
    expect(router.breaker.isAvailable("free")).toBe(true);
    expect(router.limiter.inFlight("free")).toBe(0);
  });
});

describe("router cancellation and timeouts", () => {
  it("treats a provider that never answers as a timeout and moves on", async () => {
    const adapter = mockAdapter("mock", { "m-a": [{ hang: true }], "m-b": [{ chunks: textChunks("b") }] });
    const router = routerWith(adapter, threeFree, { firstChunkTimeoutMs: 20 });
    const events = await collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" }));
    expect(textOf(events)).toBe("b");
    const end = events.at(-1);
    expect(end?.type === "end" && end.record.attempts[0]?.outcome).toBe("timeout");
  });

  it("rechecks the credential after waiting for a concurrency slot", async () => {
    const single = makeConfig({
      credentials: [{ id: "a", provider: "mock", tier: "free" }],
      profiles: { "mesh-go": { candidates: [{ credential: "a", model: "m-a" }] } },
    });
    const adapter = mockAdapter("mock", {
      "m-a": [{ fail: 429, headers: { "retry-after": "60" }, delayMs: 20 }, { chunks: textChunks("late") }],
    });
    const records: RequestRecord[] = [];
    const router = routerWith(adapter, single, {
      concurrencyFor: () => 1,
      hooks: { afterRequest: async (r) => void records.push(r) },
    });
    const run = () =>
      collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" })).catch(
        (e: unknown) => e,
      );
    const [first, second] = await Promise.all([run(), run()]);
    expect(first).toMatchObject({ code: "all_failed" });
    expect(second).toBeInstanceOf(RouterError);
    // Only the first request reached the provider; the queued one saw the exhausted quota.
    expect(adapter.calls).toHaveLength(1);
    // Billing needs to know which attempt never reached the provider.
    expect(records.map((r) => r.attempts[0]?.reachedProvider).sort()).toEqual([false, true]);
    expect(router.quota.isExhausted("a")).toBe(true);
    expect(router.limiter.inFlight("a")).toBe(0);
  });

  it("stops when the client aborts", async () => {
    const adapter = mockAdapter("mock", { "m-a": [{ hang: true }] });
    const router = routerWith(adapter);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    await expect(
      collect(
        router.route({
          virtualModel: "mesh-go",
          request: ask,
          effort: "balanced",
          signal: controller.signal,
        }),
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(adapter.calls).toHaveLength(1);
    expect(router.limiter.inFlight("a")).toBe(0);
  });

  it("does not call the provider when the client aborts during the spending preflight", async () => {
    const adapter = mockAdapter("mock", { "m-a": [{ chunks: textChunks("a") }] });
    const controller = new AbortController();
    const records: RequestRecord[] = [];
    const hooks: RouterHooks = {
      beforeAttempt: async () => {
        controller.abort();
        return "proceed";
      },
      afterRequest: async (record) => {
        records.push(record);
      },
    };
    const router = routerWith(adapter, threeFree, { hooks });
    await expect(
      collect(
        router.route({
          virtualModel: "mesh-go",
          request: ask,
          effort: "balanced",
          signal: controller.signal,
        }),
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(adapter.calls).toHaveLength(0);
    expect(records.map((r) => r.status)).toEqual(["cancelled"]);
    expect(router.limiter.inFlight("a")).toBe(0);
  });

  it("cancels an attempt whose signal was aborted before it started", async () => {
    const adapter = mockAdapter("mock", { "m-a": [{ chunks: textChunks("a") }] });
    const controller = new AbortController();
    controller.abort();
    const router = routerWith(adapter);
    await expect(
      collect(
        router.route({
          virtualModel: "mesh-go",
          request: ask,
          effort: "balanced",
          signal: controller.signal,
        }),
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(adapter.calls).toHaveLength(0);
  });

  it("keeps the tokens a failed attempt already reported", async () => {
    const usage = { type: "usage" as const, usage: { inputTokens: 12, outputTokens: 3 } };
    const adapter = mockAdapter("mock", {
      "m-a": [{ chunks: [{ type: "text", text: "partial" }, usage, ...textChunks("more")], failAfter: 2 }],
    });
    const records: RequestRecord[] = [];
    const router = routerWith(adapter, threeFree, {
      hooks: {
        afterRequest: async (record) => {
          records.push(record);
        },
      },
    });
    await expect(
      collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" })),
    ).rejects.toMatchObject({ code: "stream_interrupted" });
    expect(records[0]?.status).toBe("failed");
    expect(records[0]?.attempts[0]?.usage).toEqual({ inputTokens: 12, outputTokens: 3 });
    expect(records[0]?.usage).toEqual({ inputTokens: 12, outputTokens: 3 });
  });

  it("reports the request to afterRequest when the consumer closes the stream early", async () => {
    const adapter = mockAdapter("mock", { "m-a": [{ chunks: textChunks("a b c d") }] });
    const records: RequestRecord[] = [];
    const router = routerWith(adapter, threeFree, {
      hooks: {
        afterRequest: async (record) => {
          records.push(record);
        },
      },
    });
    const gen = router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" });
    expect((await gen.next()).value).toMatchObject({ type: "start" });
    expect((await gen.next()).value).toMatchObject({ type: "chunk" });
    await gen.return(undefined);
    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe("cancelled");
    expect(records[0]?.attempts.map((a) => a.outcome)).toEqual(["cancelled"]);
    expect(router.limiter.inFlight("a")).toBe(0);
  });
});
