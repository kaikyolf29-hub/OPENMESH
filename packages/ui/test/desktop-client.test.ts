import { describe, expect, it } from "vitest";
import { inspectorCall, toRouteRecord } from "../src/desktop-client.js";
import { previewClient } from "../src/preview-client.js";

describe("Pro commands over the Inspector API", () => {
  it("maps each Pro command to its route and unwraps lists", () => {
    const usage = inspectorCall("usage", { from: 10, limit: 200 });
    expect(usage?.call).toEqual({ method: "GET", path: "usage", query: { from: 10, limit: 200 } });
    const save = inspectorCall("save_budgets", []);
    expect(save?.call).toEqual({ method: "PUT", path: "budgets", body: { data: [] } });
    expect(save?.unwrap({ data: ["rule"] })).toEqual(["rule"]);
    expect(inspectorCall("activate_license", { license: " OM-1 " })?.call.body).toEqual({ key: " OM-1 " });
    expect(inspectorCall("snapshot", undefined)).toBeUndefined();
    expect(inspectorCall("set_privacy", { noTraining: true })).toBeUndefined();
  });

  it("shows history rows with the real model that answered", () => {
    const record = toRouteRecord({
      requestId: "r1",
      createdAt: 5,
      client: "api",
      virtualModel: "mesh-pro",
      effort: "deep",
      intent: "code",
      status: "ok",
      finalProvider: "openai",
      finalModel: "gpt-5.2",
      tokensIn: 1,
      tokensOut: 2,
      latencyMs: 30,
      attemptsCount: 1,
      costMicros: 4210,
      savedMicros: 0,
      attempts: [
        {
          seq: 1,
          provider: "openai",
          model: "gpt-5.2",
          outcome: "ok",
          latencyMs: 30,
          tokensIn: 1,
          tokensOut: 2,
          costMicros: 4210,
        },
      ],
    });
    expect(record).toMatchObject({
      id: "r1",
      at: 5,
      provider: "openai",
      realModel: "gpt-5.2",
      costMicros: 4210,
    });
    expect(record.attempts).toEqual([{ provider: "openai", model: "gpt-5.2", outcome: "ok", latencyMs: 30 }]);
  });

  it("keeps spend when the preview replaces spending limits and rejects empty limits", async () => {
    const client = previewClient();
    const [first] = await client.run("budgets", undefined);
    if (!first) throw new Error("preview has a budget");
    const { spentMicros, reservedMicros, alerted, periodStart, ...rule } = first;
    const saved = await client.run("save_budgets", [{ ...rule, limitMicros: 20_000_000 }]);
    expect(saved[0]).toMatchObject({ limitMicros: 20_000_000, spentMicros });
    await expect(client.run("save_budgets", [{ ...rule, limitMicros: 0 }])).rejects.toBe("invalid");
    await client.run("set_privacy", { noTraining: true });
    expect((await client.run("snapshot", undefined)).noTraining).toBe(true);
  });
});
