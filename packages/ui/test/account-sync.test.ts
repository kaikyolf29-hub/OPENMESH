import { describe, expect, it } from "vitest";
import { pushAccount, SYNCED_AT, syncAccount, syncingClient } from "../src/account-sync.js";
import { previewClient } from "../src/preview-client.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const memoryStore = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

describe("account sync", () => {
  it("activates the account's license, then pushes this device's settings the first time", async () => {
    const client = previewClient();
    await client.run("account_sign_in", { email: "ana@example.com", password: "correct horse" });
    const store = memoryStore();
    expect(await syncAccount(client, store)).toBe("pushed");
    expect((await client.run("snapshot", undefined)).license).toBe("active");
    const remote = await client.run("account_sync", {});
    expect(remote.data?.profiles).toEqual((await client.run("snapshot", undefined)).profiles);
    expect(remote.data?.budgets?.[0]).not.toHaveProperty("spentMicros");
    expect(store.getItem(SYNCED_AT)).toBe(String(remote.updatedAt));
  });

  it("takes the account's settings when another device changed them since the last sync", async () => {
    const client = previewClient();
    await client.run("account_sign_in", { email: "ana@example.com", password: "correct horse" });
    const store = memoryStore();
    await syncAccount(client, store);
    // Another device saves new settings later.
    const local = await client.run("snapshot", undefined);
    const profile = {
      ...local.profiles["mesh-go"],
      defaultEffort: "deep" as const,
      candidates: [],
      mode: "auto" as const,
    };
    store.setItem(SYNCED_AT, "1");
    await client.run("account_sync", {
      data: { profiles: { "mesh-go": profile }, noTraining: true, budgets: [] },
    });
    expect(await syncAccount(client, store)).toBe("pulled");
    const after = await client.run("snapshot", undefined);
    expect(after.profiles["mesh-go"]?.defaultEffort).toBe("deep");
    expect(after.noTraining).toBe(true);
    expect(await client.run("budgets", undefined)).toEqual([]);
  });

  it("sends saved changes only while signed in", async () => {
    const native = previewClient();
    let signedIn = false;
    const client = syncingClient(native, () => signedIn, { store: memoryStore(), delayMs: 10 });
    await client.run("set_privacy", { noTraining: true });
    await settle();
    await native.run("account_sign_in", { email: "ana@example.com", password: "correct horse" });
    expect((await native.run("account_sync", {})).data).toBeNull();
    signedIn = true;
    await client.run("set_privacy", { noTraining: false });
    await settle();
    expect((await native.run("account_sync", {})).data?.noTraining).toBe(false);
  });

  it("refuses to sync when signed out", async () => {
    await expect(pushAccount(previewClient(), memoryStore())).rejects.toBe("signedOut");
  });
});
