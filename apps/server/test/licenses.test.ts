import { generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migratePg, openSqlite, pgSchema } from "@openmesh/db";
import { LicenseManager } from "@openmesh/pro-features";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { type LicenseDb, LicenseService, licenseRoutes } from "../src/licenses.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PUBLIC_PEM = publicKey.export({ type: "spki", format: "pem" }).toString();

async function setup() {
  const db = drizzle(new PGlite(), { schema: pgSchema }) as unknown as LicenseDb;
  await migratePg(db);
  const service = new LicenseService({ db, privateKey, publicKey });
  const app = licenseRoutes(service);
  // The Desktop client talks to the routes through a fetch that never leaves the process.
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) =>
    app.request(new URL(String(url)).pathname, init)) as typeof fetch;
  const client = (device: string) =>
    new LicenseManager({
      db: openSqlite(":memory:").db,
      publicKey: PUBLIC_PEM,
      serverUrl: "https://license.test",
      fingerprint: () => device,
      fetcher,
    });
  return { db, service, app, client };
}

// Each test boots PGlite (Postgres in WASM), which takes several seconds on a CI runner.
describe("license server (F2-06)", { timeout: 30_000 }, () => {
  it("issues a key, activates a device and validates it offline on the client", async () => {
    const { service, client, db } = await setup();
    const { key, licenseId } = await service.issue({ plan: "pro", source: "purchase" });
    expect(key).toMatch(/^OM-[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    const [row] = await db.select().from(pgSchema.licenses);
    expect(row?.licenseKeyHash).not.toContain(key);

    const desktop = client("device-aaaa-1");
    expect(await desktop.activate(key)).toMatchObject({ state: "active", plan: "pro", licenseId });
    // Activating the same device again does not use another slot.
    expect((await desktop.activate(key)).state).toBe("active");
    expect(await db.select().from(pgSchema.licenseActivations)).toHaveLength(1);
  });

  it("enforces the activation limit, even for simultaneous devices", async () => {
    const { service, client } = await setup();
    const { key } = await service.issue({ plan: "pro", source: "purchase", maxActivations: 2 });
    const results = await Promise.allSettled(
      ["d-111111", "d-222222", "d-333333"].map((d) => client(d).activate(key)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toMatchObject({
      status: 409,
      code: "activation_limit",
    });
  });

  it("refuses unknown keys and reports revocation on the next check", async () => {
    const { service, client } = await setup();
    await expect(client("device-bbbb-1").activate("OM-NOPE")).rejects.toMatchObject({
      code: "license_invalid",
    });
    const { key, licenseId } = await service.issue({ plan: "pro", source: "bundle" });
    const desktop = client("device-bbbb-1");
    await desktop.activate(key);
    await service.revoke(licenseId);
    expect((await desktop.refresh(true)).state).toBe("revoked");
    await expect(client("device-cccc-1").activate(key)).rejects.toMatchObject({ code: "license_revoked" });
  });

  it("refresh refuses a token signed by another key and bad bodies", async () => {
    const { service, app, db } = await setup();
    const impostor = new LicenseService({ db, ...generateKeyPairSync("ed25519") });
    const { key } = await impostor.issue({ plan: "pro", source: "purchase" });
    const forged = await impostor.activate(key, "device-dddd-1");
    expect(forged.status).toBe(200);
    expect(await service.refresh((forged.body as { token: string }).token)).toEqual({
      status: 400,
      body: { code: "license_invalid" },
    });
    const res = await app.request("/v1/licenses/activate", { method: "POST", body: "nope" });
    expect(res.status).toBe(400);
  });
});
