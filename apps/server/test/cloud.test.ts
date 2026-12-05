import { createHmac, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { openSqlite } from "@openmesh/db";
import { LicenseManager } from "@openmesh/pro-features";
import { Miniflare } from "miniflare";
import { afterAll, describe, expect, it } from "vitest";
import { type CloudEnv, createCloudApp } from "../src/cloud.js";
import type { D1Database } from "../src/d1.js";

const keys = generateKeyPairSync("ed25519");
const PRIVATE_PEM = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PUBLIC_PEM = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const ORIGIN = "https://openmesh.test";
const WEBHOOK_SECRET = "whsec_test_secret";

const workers: Miniflare[] = [];
afterAll(() => Promise.all(workers.map((mf) => mf.dispose())));

async function setup() {
  // A real D1 (workerd) through Miniflare, migrated with the same SQL as production.
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: ["DB"] });
  workers.push(mf);
  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  const sql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
  const statements = sql
    .split(";\n")
    .map((s) => s.replace(/^--.*$/gm, "").trim())
    .filter(Boolean);
  await db.batch(statements.map((s) => db.prepare(s)));
  const env: CloudEnv = {
    DB: db,
    PUBLIC_URL: ORIGIN,
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
    // No LICENSE_PUBLIC_KEY: production derives it from the private key.
    LICENSE_PRIVATE_KEY: PRIVATE_PEM,
    STRIPE_SECRET_KEY: "sk_test_x",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_ID: "price_pro",
  };
  const stripeCalls: { url: string; body: string }[] = [];
  const stripe = (async (url: string | URL | Request, init?: RequestInit) => {
    stripeCalls.push({ url: String(url), body: String(init?.body) });
    return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  }) as typeof fetch;
  const app = createCloudApp({ fetch: stripe });
  const call = (path: string, init: RequestInit = {}) => app.request(path, init, env);
  return { env, db, app, call, stripeCalls };
}

type Call = Awaited<ReturnType<typeof setup>>["call"];

/** Signs up, then signs in the way the Desktop does (no cookies, bearer token back). */
async function signIn(call: Call, email = "ana@example.com") {
  const credentials = JSON.stringify({ email, password: "correct horse battery", name: "Ana" });
  const headers = { "content-type": "application/json", origin: ORIGIN };
  expect((await call("/api/auth/sign-up/email", { method: "POST", headers, body: credentials })).status).toBe(
    200,
  );
  const response = await call("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: credentials,
  });
  expect(response.status).toBe(200);
  const token = response.headers.get("set-auth-token");
  expect(token).toBeTruthy();
  return { authorization: `Bearer ${token}` };
}

function stripeEvent(type: string, object: Record<string, unknown>, secret = WEBHOOK_SECRET) {
  const body = JSON.stringify({ id: `evt_${type}`, type, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return { method: "POST", headers: { "stripe-signature": `t=${t},v1=${v1}` }, body };
}

describe("cloud worker (Stage 3)", { timeout: 30_000 }, () => {
  it("keeps account data private to signed-in users", async () => {
    const { call } = await setup();
    expect((await call("/v1/account")).status).toBe(401);
    expect((await call("/v1/account/sync")).status).toBe(401);
    expect((await call("/v1/account", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
  });

  it("syncs routing profiles and limits between Web and Desktop", async () => {
    const { call } = await setup();
    const desktop = await signIn(call);
    expect(await (await call("/v1/account/sync", { headers: desktop })).json()).toEqual({
      data: null,
      updatedAt: null,
    });
    const data = {
      profiles: { "mesh-pro": { mode: "priority", defaultEffort: "deep", candidates: [] } },
      budgets: [{ id: "b1", scope: { kind: "global" }, period: "month", limitMicros: 5_000_000 }],
      noTraining: true,
    };
    const put = await call("/v1/account/sync", {
      method: "PUT",
      headers: { ...desktop, "content-type": "application/json" },
      body: JSON.stringify({ data }),
    });
    expect(put.status).toBe(200);
    const saved = (await (await call("/v1/account/sync", { headers: desktop })).json()) as { data: unknown };
    expect(saved.data).toEqual(data);
    // Anything outside profiles, limits and the privacy switch is refused (no secrets in the cloud).
    const extra = await call("/v1/account/sync", {
      method: "PUT",
      headers: desktop,
      body: JSON.stringify({ data: { providers: [{ secret: "sk-live" }] } }),
    });
    expect(extra.status).toBe(400);
    // Another account sees nothing of it.
    const other = await signIn(call, "bia@example.com");
    expect(
      ((await (await call("/v1/account/sync", { headers: other })).json()) as { data: unknown }).data,
    ).toBe(null);
  });

  it("sells Pro through Stripe Checkout and issues one license per paid session", async () => {
    const { call, db, stripeCalls } = await setup();
    const user = await signIn(call);
    const account = async () =>
      (await (await call("/v1/account", { headers: user })).json()) as {
        license: { key: string; plan: string } | null;
        checkout: boolean;
      };
    expect(await account()).toMatchObject({ license: null, checkout: true });

    const checkout = await call("/v1/account/checkout", { method: "POST", headers: user });
    expect(await checkout.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const form = new URLSearchParams(stripeCalls[0]?.body);
    expect(form.get("mode")).toBe("payment");
    expect(form.get("line_items[0][price]")).toBe("price_pro");
    expect(form.get("allow_promotion_codes")).toBe("true");
    const userId = form.get("client_reference_id");
    expect(userId).toBeTruthy();

    // A forged or unpaid event issues nothing.
    const session = { id: "cs_test_1", client_reference_id: userId, payment_status: "paid" };
    expect(
      (await call("/v1/stripe/webhook", stripeEvent("checkout.session.completed", session, "whsec_x")))
        .status,
    ).toBe(400);
    await call(
      "/v1/stripe/webhook",
      stripeEvent("checkout.session.completed", { ...session, payment_status: "unpaid" }),
    );
    expect((await account()).license).toBeNull();

    // Stripe retries deliveries: the second one must not create another license.
    for (let i = 0; i < 2; i++) {
      const paid = await call("/v1/stripe/webhook", stripeEvent("checkout.session.completed", session));
      expect(paid.status).toBe(200);
    }
    const { license } = await account();
    expect(license?.plan).toBe("pro");
    expect(license?.key).toMatch(/^OM-[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    expect((await call("/v1/account/checkout", { method: "POST", headers: user })).status).toBe(409);

    // A 100% promotion code makes a free order: still a Pro license.
    const other = await signIn(call, "bia@example.com");
    const otherId = (
      await db.prepare("select id from user where email = ?").bind("bia@example.com").first<{ id: string }>()
    )?.id;
    await call(
      "/v1/stripe/webhook",
      stripeEvent("checkout.session.completed", {
        id: "cs_free",
        client_reference_id: otherId,
        payment_status: "no_payment_required",
      }),
    );
    const free = (await (await call("/v1/account", { headers: other })).json()) as {
      license: { plan: string };
    };
    expect(free.license?.plan).toBe("pro");
  });

  it("activates the account's license on the Desktop with the existing client", async () => {
    const { call, db } = await setup();
    const user = await signIn(call);
    const me = (await (await call("/v1/account", { headers: user })).json()) as { license: unknown };
    expect(me.license).toBeNull();
    const userId = (await db.prepare("select id from user").first<{ id: string }>())?.id;
    await call(
      "/v1/stripe/webhook",
      stripeEvent("checkout.session.async_payment_succeeded", {
        id: "cs_boleto",
        client_reference_id: userId,
      }),
    );
    const { license } = (await (await call("/v1/account", { headers: user })).json()) as {
      license: { key: string };
    };
    // The key the Desktop is built with is the one the server signs with.
    expect(await (await call("/v1/licenses/public-key")).text()).toBe(PUBLIC_PEM);
    const stored = await db
      .prepare("select license_key_hash from licenses")
      .first<{ license_key_hash: string }>();
    expect(stored?.license_key_hash).not.toContain(license.key);

    const fetcher = (async (url: string | URL | Request, init?: RequestInit) =>
      call(new URL(String(url)).pathname, init)) as typeof fetch;
    const desktop = (device: string) =>
      new LicenseManager({
        db: openSqlite(":memory:").db,
        publicKey: PUBLIC_PEM,
        serverUrl: ORIGIN,
        fingerprint: () => device,
        fetcher,
      });
    const first = desktop("device-aaaa-1");
    expect(await first.activate(license.key)).toMatchObject({ state: "active", plan: "pro" });
    expect((await first.activate(license.key)).state).toBe("active");
    expect((await first.refresh(true)).state).toBe("active");
    const results = await Promise.allSettled(
      ["device-bbbb-2", "device-cccc-3", "device-dddd-4"].map((d) => desktop(d).activate(license.key)),
    );
    // Three activations per license: the first device plus two of these three.
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    await expect(desktop("device-eeee-5").activate("OM-NOPE")).rejects.toMatchObject({
      code: "license_invalid",
    });
  });
});

describe("desktop downloads", { timeout: 30_000 }, () => {
  it("serves the installer named by the manifest and 404s the rest", async () => {
    const mf = new Miniflare({ modules: true, script: "export default {}", r2Buckets: ["DOWNLOADS"] });
    workers.push(mf);
    const bucket = await mf.getR2Bucket("DOWNLOADS");
    const app = createCloudApp();
    const env = { DOWNLOADS: bucket } as unknown as CloudEnv;
    expect((await app.request("/download/windows", {}, env)).status).toBe(404);

    const key = "desktop/0.1.0/abc1234/OpenMesh-0.1.0-windows-x64-setup.exe";
    await bucket.put(key, "MZ-installer");
    const files = { windows: { key, name: "OpenMesh-0.1.0-windows-x64-setup.exe" } };
    await bucket.put("desktop/latest.json", JSON.stringify({ version: "0.1.0", files }));

    const res = await app.request("/download/windows", {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="OpenMesh-0.1.0-windows-x64-setup.exe"',
    );
    expect(await res.text()).toBe("MZ-installer");
    expect(await (await app.request("/download/latest.json", {}, env)).json()).toEqual({ files });
    for (const name of ["linux", "constructor", "__proto__"])
      expect((await app.request(`/download/${name}`, {}, env)).status).toBe(404);
    // Without the binding (deploy token lacked R2) the route answers 404, not 500.
    expect((await app.request("/download/windows", {}, {} as CloudEnv)).status).toBe(404);
  });
});
