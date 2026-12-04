import { sqliteSchema } from "@openmesh/db";
import { describe, expect, it } from "vitest";
import { createPro } from "../src/index.js";
import {
  activePro,
  collect,
  DEVICE,
  licenseServer,
  makeConfig,
  mockAdapter,
  PUBLIC_PEM,
  textChunks,
} from "./helpers.js";

const config = makeConfig({
  credentials: [
    { id: "paid", provider: "openai", tier: "paid" },
    { id: "free", provider: "groq", tier: "free" },
  ],
  profiles: {
    "mesh-go": {
      mode: "priority",
      candidates: [
        { credential: "paid", model: "gpt-6.2-sol" },
        { credential: "free", model: "gpt-oss-120b" },
      ],
    },
  },
});
const ask = { messages: [{ role: "user" as const, content: "hi" }] };

describe("history (F2-02)", () => {
  it("one request with one fallback writes 1 request row and 2 attempt rows, with costs", async () => {
    const openai = mockAdapter("openai", { "gpt-6.2-sol": [{ fail: 503 }] });
    const groq = mockAdapter("groq", { "gpt-oss-120b": [{ chunks: textChunks("ok") }] });
    const { pro, router } = await activePro(config, [openai, groq]);
    await collect(router.route({ virtualModel: "mesh-go", request: ask, effort: "balanced" }));

    const { db } = pro.database;
    const requests = await db.select().from(sqliteSchema.requests);
    const attempts = await db.select().from(sqliteSchema.requestAttempts);
    expect(requests).toHaveLength(1);
    expect(attempts).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      status: "ok",
      finalProvider: "groq",
      attemptsCount: 2,
      costMicros: 0,
    });
    // Saved: 1000 in + 500 out at the reference price ($2 / $10 per 1M) = 2000 + 5000 micros.
    expect(requests[0]?.savedMicros).toBe(7000);
    expect(attempts.map((a) => a.outcome).sort()).toEqual(["ok", "server"]);

    const page = await pro.inspector.usage({});
    expect(page.data[0]?.attempts.map((a) => a.provider)).toEqual(["openai", "groq"]);
    pro.close();
  });

  it("pages newest first with a cursor and sums by provider", async () => {
    const pro = await createPro({
      dbPath: ":memory:",
      license: { publicKey: PUBLIC_PEM, serverUrl: "https://license.test", fingerprint: () => DEVICE },
      fetcher: licenseServer(),
    });
    for (let i = 0; i < 5; i++) {
      await pro.history.record(
        {
          requestId: `r${i}`,
          createdAt: 1_000 + i,
          client: "api",
          virtualModel: "mesh-pro",
          effort: "balanced",
          intent: "chat",
          status: i === 4 ? "failed" : "ok",
          finalProvider: i % 2 ? "openai" : "anthropic",
          attempts: [],
          latencyMs: 10,
          usage: { inputTokens: 10, outputTokens: 5 },
        },
        { attempts: [], costMicros: 100, savedMicros: 0 },
      );
    }
    const first = await pro.history.usage({ limit: 2 });
    expect(first.data.map((r) => r.requestId)).toEqual(["r4", "r3"]);
    const second = await pro.history.usage({ limit: 2, cursor: first.nextCursor as string });
    expect(second.data.map((r) => r.requestId)).toEqual(["r2", "r1"]);
    const last = await pro.history.usage({ limit: 2, cursor: second.nextCursor as string });
    expect(last.data.map((r) => r.requestId)).toEqual(["r0"]);
    expect(last.nextCursor).toBeUndefined();

    const summary = await pro.history.summary({ groupBy: "provider" });
    expect(summary.totals).toMatchObject({ requests: 5, failed: 1, costMicros: 500, tokensIn: 50 });
    expect(summary.groups.map((g) => [g.key, g.requests])).toEqual([
      ["anthropic", 3],
      ["openai", 2],
    ]);
    // Inactive license: Pro data stays closed.
    await expect(pro.inspector.usage({})).rejects.toMatchObject({ status: 402, code: "pro_required" });
    pro.close();
  });
});
