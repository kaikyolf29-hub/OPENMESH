import { generateKeyPairSync } from "node:crypto";
import { openSqlite, sqliteSchema } from "@openmesh/db";
import { describe, expect, it } from "vitest";
import { LicenseManager } from "../src/license.js";
import { verifyLicenseToken } from "../src/license-token.js";
import { DEVICE, licenseServer, PUBLIC_PEM, tokenFor } from "./helpers.js";

const offline: typeof fetch = async () => {
  throw new TypeError("fetch failed");
};

function manager(
  db = openSqlite(":memory:").db,
  over: Partial<ConstructorParameters<typeof LicenseManager>[0]> = {},
) {
  return new LicenseManager({
    db,
    publicKey: PUBLIC_PEM,
    serverUrl: "https://license.test",
    fingerprint: () => DEVICE,
    fetcher: licenseServer(),
    ...over,
  });
}

describe("license (F2-06)", () => {
  it("activates once online, then validates offline from the encrypted cache", async () => {
    const { db } = openSqlite(":memory:");
    const sent: unknown[] = [];
    const online = manager(db, {
      fetcher: async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ token: tokenFor() });
      },
    });
    expect(await online.load()).toEqual({ state: "inactive" });
    expect(await online.activate("  OM-KEY  ")).toMatchObject({
      state: "active",
      plan: "pro",
      licenseId: "lic_test",
    });
    expect(sent).toEqual([{ key: "OM-KEY", device: DEVICE }]);

    const [row] = await db.select().from(sqliteSchema.settings);
    expect(row?.value).not.toContain("eyJ"); // no readable token on disk

    const later = manager(db, { fetcher: offline });
    expect(await later.load()).toMatchObject({ state: "active" });
    expect(await later.refresh(true)).toMatchObject({ state: "active" });
  });

  it("rejects a tampered token, another key and another device", async () => {
    const [h, p, s] = tokenFor().split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(p as string, "base64url").toString()), plan: "max" }),
    ).toString("base64url");
    expect(verifyLicenseToken(`${h}.${forged}.${s}`, PUBLIC_PEM)).toBeUndefined();
    expect(
      verifyLicenseToken(`${Buffer.from('{"alg":"none"}').toString("base64url")}.${p}.`, PUBLIC_PEM),
    ).toBeUndefined();

    const other = generateKeyPairSync("ed25519").privateKey;
    await expect(
      manager(undefined, { fetcher: licenseServer(() => tokenFor({}, other)) }).activate("k"),
    ).rejects.toMatchObject({
      status: 400,
      code: "license_invalid",
    });
    await expect(
      manager(undefined, { fetcher: licenseServer(() => tokenFor({ dev: "x" })) }).activate("k"),
    ).rejects.toMatchObject({
      code: "license_invalid",
    });

    // A database copied to another machine does not decrypt there.
    const { db } = openSqlite(":memory:");
    await manager(db).activate("k");
    expect(await manager(db, { fingerprint: () => "other-device" }).load()).toEqual({ state: "invalid" });
  });

  it("maps server answers to errors", async () => {
    const answer =
      (status: number, body: unknown): typeof fetch =>
      async () =>
        Response.json(body, { status });
    await expect(
      manager(undefined, { fetcher: answer(409, { code: "activation_limit" }) }).activate("k"),
    ).rejects.toMatchObject({ status: 409, code: "activation_limit" });
    await expect(
      manager(undefined, { fetcher: answer(409, { code: "license_revoked" }) }).activate("k"),
    ).rejects.toMatchObject({ code: "license_revoked" });
    await expect(manager(undefined, { fetcher: answer(404, {}) }).activate("k")).rejects.toMatchObject({
      code: "license_invalid",
    });
    await expect(manager(undefined, { fetcher: answer(503, {}) }).activate("k")).rejects.toMatchObject({
      status: 502,
      code: "license_unreachable",
    });
    await expect(manager(undefined, { fetcher: offline }).activate("k")).rejects.toMatchObject({
      code: "license_unreachable",
    });
  });

  it("turns off on revocation and on expiry", async () => {
    const { db } = openSqlite(":memory:");
    let now = 1_000_000;
    let revoked = false;
    const events: unknown[] = [];
    const m = manager(db, {
      now: () => now,
      publish: (e) => events.push(e),
      fetcher: async () =>
        revoked
          ? Response.json({ code: "license_revoked" }, { status: 409 })
          : Response.json({ token: tokenFor({ exp: 5_000 }) }),
    });
    await m.activate("k");
    expect(m.isActive()).toBe(true);
    revoked = true;
    expect((await m.refresh()).state).toBe("active"); // not due yet
    now += 25 * 60 * 60 * 1000;
    expect((await m.refresh()).state).toBe("revoked");
    expect(await manager(db, { now: () => now }).load()).toMatchObject({ state: "revoked" });
    expect(events.map((e) => (e as { license: { state: string } }).license.state)).toEqual([
      "active",
      "revoked",
    ]);

    let clock = 4_000_000;
    const expiring = manager(undefined, {
      now: () => clock,
      fetcher: licenseServer(() => tokenFor({ exp: 5_000 })),
    });
    expect((await expiring.activate("k")).state).toBe("active");
    clock = 5_000_001;
    expect(expiring.status()).toMatchObject({ state: "expired", expiresAt: 5_000_000 });
    expect(expiring.isActive()).toBe(false);
  });
});
