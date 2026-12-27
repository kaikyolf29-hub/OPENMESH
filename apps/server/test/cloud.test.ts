import { constants, createHmac, generateKeyPairSync, publicEncrypt } from "node:crypto";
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
  /** PaymentIntent -> the Checkout Session it paid, as Stripe's session list answers it. */
  const sessionsByIntent = new Map<string, string>();
  const stripe = (async (url: string | URL | Request, init?: RequestInit) => {
    stripeCalls.push({ url: String(url), body: String(init?.body) });
    const lookup = new URL(String(url));
    if (lookup.pathname === "/v1/checkout/sessions" && lookup.searchParams.has("payment_intent")) {
      const intent = lookup.searchParams.get("payment_intent") ?? "";
      if (intent === "pi_stripe_down") return Response.json({ error: {} }, { status: 500 });
      const id = sessionsByIntent.get(intent);
      return Response.json({ object: "list", data: id ? [{ id }] : [] });
    }
    return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  }) as typeof fetch;
  const app = createCloudApp({ fetch: stripe });
  const call = (path: string, init: RequestInit = {}) => app.request(path, init, env);
  return { env, db, app, call, stripeCalls, sessionsByIntent };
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
  it("accepts the configured workers.dev origin after adding a custom domain", async () => {
    const { env, app } = await setup();
    const legacy = "https://openmesh.account.workers.dev";
    await signIn((path, init) => app.request(path, init, env));
    const fromAlias = (origin: string) =>
      app.request(
        `${legacy}/api/auth/sign-in/email`,
        {
          method: "POST",
          headers: { origin, "content-type": "application/json", cookie: "probe=1" },
          body: JSON.stringify({
            email: "ana@example.com",
            password: "correct horse battery",
            callbackURL: origin,
          }),
        },
        { ...env, WORKERS_DEV_URL: legacy },
      );
    expect((await fromAlias(legacy)).status).toBe(200);
    expect((await fromAlias("https://other.account.workers.dev")).status).toBe(403);
  });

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
    // Outside Brazil the site shows and charges US$.
    expect(form.get("currency")).toBe("usd");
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

  it("revokes the Pro license on a full refund or a lost dispute, and only then", async () => {
    const { call, db, sessionsByIntent } = await setup();
    const user = await signIn(call);
    const userId = (await db.prepare("select id from user").first<{ id: string }>())?.id;
    const license = async () =>
      ((await (await call("/v1/account", { headers: user })).json()) as { license: unknown }).license;
    const revokedAt = async (id: string) => {
      const row = await db
        .prepare("select revoked_at from licenses where id = ?")
        .bind(id)
        .first<{ revoked_at: number | null }>();
      return row?.revoked_at;
    };
    const buy = async (session: string, intent: string) => {
      sessionsByIntent.set(intent, session);
      await call(
        "/v1/stripe/webhook",
        stripeEvent("checkout.session.completed", {
          id: session,
          client_reference_id: userId,
          payment_status: "paid",
        }),
      );
      expect(await license()).not.toBeNull();
    };
    const send = async (type: string, object: Record<string, unknown>) =>
      (await call("/v1/stripe/webhook", stripeEvent(type, object))).status;

    await buy("cs_refund", "pi_refund");
    // A partial refund keeps the license.
    expect(await send("charge.refunded", { payment_intent: "pi_refund", refunded: false })).toBe(200);
    expect(await license()).not.toBeNull();
    // A refund of another product on the same Stripe account changes nothing.
    expect(await send("charge.refunded", { payment_intent: "pi_other_product", refunded: true })).toBe(200);
    expect(await license()).not.toBeNull();
    // When Stripe can't answer, the webhook fails so Stripe delivers the event again later.
    expect(await send("charge.refunded", { payment_intent: "pi_stripe_down", refunded: true })).toBe(500);
    expect(await license()).not.toBeNull();

    // The full refund takes the license back, on the account and for the Desktop.
    expect(await send("charge.refunded", { payment_intent: "pi_refund", refunded: true })).toBe(200);
    expect(await license()).toBeNull();
    const first = await revokedAt("lic_cs_refund");
    expect(first).toEqual(expect.any(Number));
    // A retried delivery keeps the first revocation time.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await send("charge.refunded", { payment_intent: "pi_refund", refunded: true })).toBe(200);
    expect(await revokedAt("lic_cs_refund")).toBe(first);
    // The person can buy Pro again.
    expect((await call("/v1/account/checkout", { method: "POST", headers: user })).status).toBe(200);

    // A dispute only counts once it's lost: an open or won one keeps the license.
    await buy("cs_dispute", "pi_dispute");
    const opened = { payment_intent: "pi_dispute", status: "needs_response" };
    expect(await send("charge.dispute.created", opened)).toBe(200);
    expect(await send("charge.dispute.closed", { payment_intent: "pi_dispute", status: "won" })).toBe(200);
    expect(await license()).not.toBeNull();
    expect(await send("charge.dispute.closed", { payment_intent: "pi_dispute", status: "lost" })).toBe(200);
    expect(await license()).toBeNull();
    expect(await revokedAt("lic_cs_dispute")).toEqual(expect.any(Number));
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

describe("account emails and regional price", { timeout: 30_000 }, () => {
  /** A request as Cloudflare delivers it, with the visitor's country in `cf`. */
  const fromCountry = (path: string, country: string, init: RequestInit = {}) => {
    const request = new Request(`${ORIGIN}${path}`, init);
    Object.defineProperty(request, "cf", { value: { country } });
    return request;
  };

  it("shows and charges reais in Brazil and dollars elsewhere", async () => {
    const { app, env, call, stripeCalls } = await setup();
    expect(await (await app.request(fromCountry("/v1/region", "BR"), undefined, env)).json()).toEqual({
      country: "BR",
      currency: "brl",
    });
    expect(await (await call("/v1/region")).json()).toEqual({ country: null, currency: "usd" });
    const user = await signIn(call);
    await app.request(
      fromCountry("/v1/account/checkout", "BR", { method: "POST", headers: user }),
      undefined,
      env,
    );
    expect(new URLSearchParams(stripeCalls[0]?.body).get("currency")).toBe("brl");
  });

  it("says password reset is off until a sender is configured", async () => {
    const { call } = await setup();
    const response = await call("/api/auth/request-password-reset", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email: "ana@example.com", redirectTo: `${ORIGIN}/reset-password` }),
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe("RESET_PASSWORD_DISABLED");
  });

  it("emails a reset link with the sealed Resend key and lets the new password in", async () => {
    const { env, call, stripeCalls } = await setup();
    const seal = generateKeyPairSync("rsa", { modulusLength: 2048 });
    env.SEAL_PRIVATE_KEY = seal.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    env.RESEND_KEY_SEALED = publicEncrypt(
      { key: seal.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from("re_test_key"),
    ).toString("base64");
    env.EMAIL_FROM = "OpenMesh <conta@openmesh.test>";
    const sealKey = await call("/v1/seal-key");
    expect(await sealKey.text()).toContain("BEGIN PUBLIC KEY");

    await signIn(call);
    const json = { "content-type": "application/json", origin: ORIGIN };
    const asked = await call("/api/auth/request-password-reset", {
      method: "POST",
      headers: { ...json, "accept-language": "pt-BR,pt;q=0.9" },
      body: JSON.stringify({ email: "ana@example.com", redirectTo: `${ORIGIN}/reset-password` }),
    });
    expect(asked.status).toBe(200);
    const sent = stripeCalls.find((c) => c.url === "https://api.resend.com/emails");
    expect(sent).toBeDefined();
    const email = JSON.parse(sent?.body ?? "{}") as {
      to: string[];
      from: string;
      subject: string;
      text: string;
    };
    expect(email.to).toEqual(["ana@example.com"]);
    expect(email.from).toBe(env.EMAIL_FROM);
    expect(email.subject).toBe("Redefina sua senha do OpenMesh");
    const link = email.text.match(/https:\/\/\S+/)?.[0] ?? "";

    // The link checks the token and lands on the site's reset page with it.
    const landing = await call(link.replace(ORIGIN, ""), { redirect: "manual" });
    const target = new URL(landing.headers.get("location") ?? "");
    expect(target.pathname).toBe("/reset-password");
    const token = target.searchParams.get("token");
    const reset = await call("/api/auth/reset-password", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token, newPassword: "a brand new password" }),
    });
    expect(reset.status).toBe(200);
    // Used once only.
    const again = await call("/api/auth/reset-password", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token, newPassword: "another password" }),
    });
    expect(again.status).toBe(400);

    const signInWith = (password: string) =>
      call("/api/auth/sign-in/email", {
        method: "POST",
        headers: json,
        body: JSON.stringify({ email: "ana@example.com", password }),
      });
    expect((await signInWith("correct horse battery")).status).toBe(401);
    expect((await signInWith("a brand new password")).status).toBe(200);
  });

  it("changes the password of a signed-in user only with the current one", async () => {
    const { call } = await setup();
    const user = await signIn(call);
    const change = (currentPassword: string) =>
      call("/api/auth/change-password", {
        method: "POST",
        headers: { ...user, "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          currentPassword,
          newPassword: "fresh password 123",
          revokeOtherSessions: true,
        }),
      });
    const wrong = await change("not my password");
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { code: string }).code).toBe("INVALID_PASSWORD");
    expect((await change("correct horse battery")).status).toBe(200);
  });
});
