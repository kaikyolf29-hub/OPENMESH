import type { BudgetRule, RouterEvent } from "@openmesh/core";
import { sqliteSchema } from "@openmesh/db";
import { describe, expect, it } from "vitest";
import { activePro, collect, makeConfig, mockAdapter, textChunks } from "./helpers.js";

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

// ~1,016 estimated input tokens, more than the 1,000 the mock reports, so the estimate is an upper bound.
const ask = { messages: [{ role: "user" as const, content: "x".repeat(4000) }], maxTokens: 500 };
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
