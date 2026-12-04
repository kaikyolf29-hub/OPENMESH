import type { AttemptContext, BudgetRule, RequestRecord, RouterEvent } from "@openmesh/core";
import { sqliteSchema } from "@openmesh/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REFERENCE_MODEL,
  estimateInputTokens,
  PRICE_SEED,
  PriceBook,
  requestCosts,
} from "../src/index.js";
import { activePro, collect, makeConfig, mockAdapter, textChunks, tokenFor } from "./helpers.js";

const config = makeConfig({
  credentials: [
    { id: "paid", provider: "openai", tier: "paid" },
    { id: "free", provider: "groq", tier: "free" },
  ],
  profiles: {
    "mesh-pro": { mode: "priority", candidates: [{ credential: "paid", model: "gpt-6.2-sol" }] },
    "mesh-go": { mode: "priority", candidates: [{ credential: "free", model: "gpt-oss-120b" }] },
  },
});

// At most 1,016 input tokens by the upper bound, more than the 1,000 the mock reports.
const ask = { messages: [{ role: "user" as const, content: "x".repeat(1000) }], maxTokens: 500 };
// Each answer: 1000 in at $2/1M + 500 out at $10/1M = 7,000 micros.
const adapters = () => [
  mockAdapter("openai", { "gpt-6.2-sol": [{ chunks: textChunks("paid answer") }] }),
  mockAdapter("groq", { "gpt-oss-120b": [{ chunks: textChunks("free answer") }] }),
];
const rule = (over: Partial<BudgetRule>): BudgetRule => ({
  id: "cap",
  scope: "global",
  period: "day",
  limitMicros: 50_000,
  currency: "USD",
  action: "hard_stop",
  alertThresholds: [50, 80, 100],
  enabled: true,
  ...over,
});
const send = (
  router: Awaited<ReturnType<typeof activePro>>["router"],
  virtualModel: "mesh-pro" | "mesh-go" = "mesh-pro",
) => collect(router.route({ virtualModel, request: structuredClone(ask), effort: "balanced" }));
const typed = (events: unknown[], type: string) =>
  events.filter((e) => (e as { type: string }).type === type);

describe("spending cap (F2-04)", () => {
  it("keeps rules saved under a renamed virtual model id on the same line", async () => {
    const { pro } = await activePro(config, adapters());
    const { scopeRef: _ref, ...saved } = rule({ id: "media", scope: "virtual_model" });
    await pro.database.db.insert(sqliteSchema.budgets).values([
      { ...saved, scopeRef: "mesh-s1" },
      { ...saved, id: "provider", scope: "provider", scopeRef: "mesh-s1" },
    ]);
    await pro.budget.load();
    const refs = (await pro.budget.states()).map((s) => [s.id, s.scopeRef]);
    expect(refs).toEqual(
      expect.arrayContaining([
        ["media", "kanata-3.1"],
        ["provider", "mesh-s1"],
      ]),
    );
  });

  it("10 concurrent requests never go over the cap", async () => {
    const { pro, router } = await activePro(config, adapters());
    await pro.inspector.setBudgets([rule({})]);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => send(router)));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const rows = await pro.database.db.select().from(sqliteSchema.requests);
    const spent = rows.reduce((sum, r) => sum + r.costMicros, 0);
    expect(ok).toBeGreaterThan(0);
    expect(ok).toBeLessThan(10);
    expect(spent).toBeLessThanOrEqual(50_000);
    expect(rows.filter((r) => r.status === "blocked")).toHaveLength(10 - ok);
    const [state] = await pro.inspector.budgets();
    expect(state?.reservedMicros).toBe(0);
    expect(state?.spentMicros).toBe(spent);
    pro.close();
  });

  it("a downgrade rule answers through Mesh Go", async () => {
    const { pro, router, events } = await activePro(config, adapters());
    await pro.inspector.setBudgets([
      rule({ scope: "virtual_model", scopeRef: "mesh-pro", limitMicros: 1, action: "downgrade" }),
    ]);
    const out: RouterEvent[] = await send(router);
    const end = out.at(-1);
    expect(end?.type === "end" && end.record).toMatchObject({
      finalProvider: "groq",
      budgetAction: "downgraded",
    });
    expect(typed(events, "budget.action")).toMatchObject([{ action: "downgraded", budgetId: "cap" }]);
    pro.close();
  });

  it("alerts once per threshold and period, and blocks at the limit", async () => {
    const { pro, router, events } = await activePro(config, adapters());
    await pro.inspector.setBudgets([rule({ limitMicros: 20_000 })]);
    for (let i = 0; i < 3; i++) await send(router);
    await expect(send(router)).rejects.toMatchObject({ messageKey: "pro.budget.blocked" });
    await expect(send(router)).rejects.toMatchObject({ messageKey: "pro.budget.blocked" });
    expect(typed(events, "budget.alert").map((e) => (e as { threshold: number }).threshold)).toEqual([
      50, 80,
    ]);
    const [state] = await pro.inspector.budgets();
    expect(state?.alerted).toEqual([50, 80]);
    expect(state?.spentMicros).toBeLessThanOrEqual(20_000);
    pro.close();
  });

  it("rejects an invalid rule and keeps the old ones", async () => {
    const { pro } = await activePro(config, adapters());
    await pro.inspector.setBudgets([rule({})]);
    await expect(pro.inspector.setBudgets([rule({ scope: "provider" })])).rejects.toMatchObject({
      status: 400,
      code: "invalid_budget",
      params: { path: "0.scopeRef" },
    });
    expect((await pro.inspector.budgets()).map((b) => b.id)).toEqual(["cap"]);
    pro.close();
  });
});

describe("cost accounting (review fixes)", () => {
  it("never estimates fewer input tokens than UTF-8 bytes, so CJK text is not under-reserved", () => {
    const text = "日本語のテキスト".repeat(100);
    const estimate = estimateInputTokens({ model: "m", messages: [{ role: "user", content: text }] });
    expect(estimate).toBeGreaterThanOrEqual(Buffer.byteLength(text, "utf8"));
  });

  it("counts an attempt as paid when a paid credential could have served it", () => {
    const mixed = makeConfig({
      credentials: [
        { id: "free-first", provider: "openai", tier: "free" },
        { id: "paid", provider: "openai", tier: "paid" },
      ],
      profiles: {
        "mesh-go": { mode: "priority", candidates: [{ credential: "free-first", model: "gpt-6-luna" }] },
        "mesh-pro": { mode: "priority", candidates: [{ credential: "paid", model: "gpt-6.2-sol" }] },
      },
    });
    const usage = { inputTokens: 1000, outputTokens: 500 };
    const record = (model: string): RequestRecord => ({
      requestId: "r",
      createdAt: Date.UTC(2026, 11, 10),
      client: "api",
      virtualModel: "mesh-pro",
      effort: "balanced",
      intent: "chat",
      status: "ok",
      attempts: [{ seq: 1, provider: "openai", model, outcome: "ok", latencyMs: 1, usage }],
      latencyMs: 1,
    });
    const prices = new PriceBook(PRICE_SEED);
    expect(requestCosts(record("gpt-6.2-sol"), mixed, prices, DEFAULT_REFERENCE_MODEL)).toMatchObject({
      costMicros: 7000,
      savedMicros: 0,
    });
    expect(requestCosts(record("gpt-6-luna"), mixed, prices, DEFAULT_REFERENCE_MODEL)).toMatchObject({
      costMicros: 0,
      savedMicros: 7000,
    });
  });

  it("never charges an attempt that stopped before reaching the provider", () => {
    const record = (reachedProvider: boolean): RequestRecord => ({
      requestId: "r",
      createdAt: Date.UTC(2026, 11, 10),
      client: "api",
      virtualModel: "mesh-pro",
      effort: "balanced",
      intent: "chat",
      status: "failed",
      attempts: [
        {
          seq: 1,
          provider: "openai",
          model: "gpt-6.2-sol",
          outcome: "timeout",
          latencyMs: 1,
          reachedProvider,
        },
      ],
      latencyMs: 1,
    });
    const prices = new PriceBook(PRICE_SEED);
    expect(requestCosts(record(false), config, prices, DEFAULT_REFERENCE_MODEL).unmetered).toEqual([]);
    expect(requestCosts(record(true), config, prices, DEFAULT_REFERENCE_MODEL).unmetered).toEqual([0]);
    // A refusal (bad key, quota, bad request) comes before any generation.
    const refused = record(true);
    for (const outcome of ["auth", "rate_limit", "no_credit", "bad_request"] as const) {
      refused.attempts[0] = { ...refused.attempts[0], outcome } as (typeof refused.attempts)[0];
      expect(requestCosts(refused, config, prices, DEFAULT_REFERENCE_MODEL).unmetered).toEqual([]);
    }
  });

  it("reserves for an image at least the most any documented model charges", () => {
    const image = estimateInputTokens({
      model: "gpt-6-astra",
      messages: [{ role: "user", content: [{ type: "image", url: "https://example.test/a.png" }] }],
    });
    // gpt-6-astra at original detail: 30,000 patches x 1.2; gpt-4o-mini tiles: 2,833 + 8 x 5,667.
    expect(image).toBeGreaterThanOrEqual(Math.max(36_000, 2_833 + 8 * 5_667));
  });

  it("counts a structured-output schema as input", () => {
    const messages = [{ role: "user" as const, content: "hi" }];
    const schema = {
      type: "object",
      properties: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, { type: "string" }])),
    };
    const plain = estimateInputTokens({ model: "m", messages });
    const structured = estimateInputTokens({
      model: "m",
      messages,
      responseFormat: { type: "json_schema", schema },
    });
    expect(structured - plain).toBeGreaterThanOrEqual(Buffer.byteLength(JSON.stringify(schema)));
  });

  it("an unmetered attempt keeps its own reservation even when another provider answers", async () => {
    const two = makeConfig({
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
    const { pro, router } = await activePro(two, [
      mockAdapter("openai", {
        "gpt-6.2-sol": [
          {
            chunks: [
              { type: "text", text: "cut " },
              { type: "text", text: "x" },
            ],
            failAfter: 1,
          },
        ],
      }),
      mockAdapter("anthropic", { "claude-sonnet-5-5": [{ chunks: textChunks("rest") }] }),
    ]);
    await pro.inspector.setBudgets([rule({ id: "oa-cap", scope: "provider", scopeRef: "openai" })]);
    await send(router);
    const attempts = await pro.database.db.select().from(sqliteSchema.requestAttempts);
    const openai = attempts.find((a) => a.provider === "openai");
    // Up to 1,016 input tokens at $2/1M plus 500 output tokens at $10/1M were reserved for it.
    expect(openai?.costMicros).toBe(Math.ceil((1016 * 2_000_000) / 1_000_000) + 5000);
    const [state] = await pro.inspector.budgets();
    expect(state).toMatchObject({ spentMicros: openai?.costMicros, reservedMicros: 0 });
    pro.close();
  });

  it("a paid stream cut before its usage keeps its reservation as spend", async () => {
    const cut = mockAdapter("openai", {
      "gpt-6.2-sol": [
        {
          chunks: [
            { type: "text", text: "half an" },
            { type: "text", text: " answer" },
          ],
          failAfter: 1,
        },
      ],
    });
    const { pro, router } = await activePro(config, [cut]);
    await pro.inspector.setBudgets([rule({})]);
    await expect(send(router)).rejects.toThrow();
    const [row] = await pro.database.db.select().from(sqliteSchema.requests);
    // Reserved: up to 1,016 input tokens at $2/1M plus 500 output tokens at $10/1M.
    expect(row?.costMicros).toBeGreaterThanOrEqual(7000);
    const [state] = await pro.inspector.budgets();
    expect(state).toMatchObject({ spentMicros: row?.costMicros, reservedMicros: 0 });
    pro.close();
  });

  it("a reservation orphaned by a crash still counts as spend in its period", async () => {
    const now = new Date(2026, 11, 20, 12).getTime();
    const { pro } = await activePro(config, adapters(), { now: () => now });
    await pro.inspector.setBudgets([rule({ period: "month" })]);
    const { db } = pro.database;
    // Any open reservation at startup was left by a process that stopped, however recent.
    const old = now - 60_000;
    await db.insert(sqliteSchema.requests).values({
      id: "recorded",
      createdAt: old,
      client: "test",
      virtualModelId: "mesh-pro",
      effort: "balanced",
      intent: "chat",
      status: "ok",
      latencyMs: 1,
      attemptsCount: 1,
      costMicros: 7000,
    });
    // The crash hit after "recorded" reached history and before "lost" did.
    await db.insert(sqliteSchema.budgetReservations).values([
      {
        id: "r1",
        budgetId: "cap",
        requestId: "recorded",
        reservedMicros: 9000,
        status: "open",
        createdAt: old,
      },
      {
        id: "r2",
        budgetId: "cap",
        requestId: "lost",
        reservedMicros: 30_000,
        status: "open",
        createdAt: old,
      },
    ]);
    await pro.budget.sweep();
    const [state] = await pro.inspector.budgets();
    expect(state).toMatchObject({ spentMicros: 37_000, reservedMicros: 0 });
    // The same cap under a new id keeps the orphaned spend.
    await pro.inspector.setBudgets([rule({ id: "cap-2", period: "month" })]);
    const [renamed] = await pro.inspector.budgets();
    expect(renamed).toMatchObject({ id: "cap-2", spentMicros: 37_000 });
    pro.close();
  });

  it("prices Kanata 3.1 media jobs from the price book and keeps them under the cap", async () => {
    const { pro } = await activePro(config, adapters());
    // $1 a day: a 3D model ($0.55 at most) fits once, a 10 s video ($1.40) never does.
    await pro.inspector.setBudgets([rule({ limitMicros: 1_000_000 })]);
    const job = (requestId: string, kind: "video" | "3d", model: string): AttemptContext => ({
      requestId,
      virtualModel: "kanata-3.1",
      effort: "balanced",
      intent: kind,
      candidate: { credentialId: "fal", provider: "fal", model, tier: "paid" },
      request: { kind, prompt: "a chair", model },
      attempt: 1,
    });
    const mesh = "tripo3d/h3.1/text-to-3d";
    const video = "fal-ai/kling-video/v2.6/pro/text-to-video";
    expect(await pro.budget.preflight(job("video", "video", video))).toMatchObject({ block: {} });
    expect(await pro.budget.preflight(job("chair-1", "3d", mesh))).toBe("proceed");
    expect(await pro.budget.preflight(job("chair-2", "3d", mesh))).toMatchObject({ block: {} });
    // An unpriced model cannot be checked, so the cap refuses it.
    expect(await pro.budget.preflight(job("other", "3d", "someone/else"))).toMatchObject({ block: {} });
    pro.close();
  });

  it("a rule replaced under a new id still sees requests in flight", async () => {
    const { pro } = await activePro(config, adapters());
    await pro.inspector.setBudgets([rule({ id: "old", limitMicros: 10_000 })]);
    const attempt = (requestId: string): AttemptContext => ({
      requestId,
      virtualModel: "mesh-pro",
      effort: "balanced",
      intent: "chat",
      candidate: { credentialId: "paid", provider: "openai", model: "gpt-6.2-sol", tier: "paid" },
      request: { model: "gpt-6.2-sol", ...structuredClone(ask) },
      attempt: 1,
    });
    // Thinking the adapter restores counts as input: 5,000 bytes at $2/1M leave no room under $0.01.
    expect(await pro.budget.preflight({ ...attempt("thinking"), restoredInputBytes: 5000 })).toMatchObject({
      block: {},
    });
    // Reserves about 7,032 micros, then the cap is replaced while that request is still running.
    expect(await pro.budget.preflight(attempt("first"))).toBe("proceed");
    await pro.inspector.setBudgets([rule({ id: "new", limitMicros: 10_000 })]);
    expect(await pro.budget.preflight(attempt("second"))).toMatchObject({ block: {} });
    pro.close();
  });

  it("an attempt reserved by a rule added mid-request keeps its charge when unmetered", async () => {
    const { pro } = await activePro(config, adapters());
    const ctx: AttemptContext = {
      requestId: "late",
      virtualModel: "mesh-pro",
      effort: "balanced",
      intent: "chat",
      candidate: { credentialId: "paid", provider: "openai", model: "gpt-6.2-sol", tier: "paid" },
      request: { model: "gpt-6.2-sol", ...structuredClone(ask) },
      attempt: 1,
    };
    expect(await pro.budget.preflight(ctx)).toBe("proceed");
    await pro.inspector.setBudgets([rule({})]);
    let charged = 0;
    await pro.budget.settle("late", async (reservedFor) => {
      charged = reservedFor(1);
    });
    expect(charged).toBe(Math.ceil((1016 * 2_000_000) / 1_000_000) + 5000);
  });

  it("settles a request admitted before the license turned off", async () => {
    let revoked = false;
    const { pro } = await activePro(config, adapters(), {
      now: () => Date.UTC(2026, 11, 10),
      fetcher: async () =>
        revoked
          ? Response.json({ code: "license_revoked" }, { status: 409 })
          : Response.json({ token: tokenFor() }),
    });
    await pro.inspector.setBudgets([rule({})]);
    const ctx: AttemptContext = {
      requestId: "admitted",
      virtualModel: "mesh-pro",
      effort: "balanced",
      intent: "chat",
      candidate: { credentialId: "paid", provider: "openai", model: "gpt-6.2-sol", tier: "paid" },
      request: { model: "gpt-6.2-sol", ...structuredClone(ask) },
      attempt: 1,
    };
    expect(await pro.hooks.beforeAttempt?.(ctx)).toBe("proceed");
    revoked = true;
    expect((await pro.license.refresh(true)).state).toBe("revoked");
    await pro.hooks.afterRequest?.({
      requestId: "admitted",
      createdAt: Date.UTC(2026, 11, 10),
      client: "api",
      virtualModel: "mesh-pro",
      effort: "balanced",
      intent: "chat",
      status: "ok",
      attempts: [
        {
          seq: 1,
          provider: "openai",
          model: "gpt-6.2-sol",
          outcome: "ok",
          latencyMs: 1,
          usage: { inputTokens: 1000, outputTokens: 500 },
        },
      ],
      latencyMs: 1,
    });
    const open = await pro.database.db
      .select()
      .from(sqliteSchema.budgetReservations)
      .where(eq(sqliteSchema.budgetReservations.status, "open"));
    expect(open).toEqual([]);
    const [row] = await pro.database.db.select().from(sqliteSchema.requests);
    expect(row?.costMicros).toBe(7000);
    pro.close();
  });
});
