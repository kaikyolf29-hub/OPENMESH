// Deploys the OpenMesh cloud (site + API) to Cloudflare and creates whatever it is missing, so a
// fresh account only needs CLOUDFLARE_API_TOKEN (and STRIPE_SECRET_KEY to sell Pro):
// - the D1 database `openmesh` (found or created in the token's account), the workers.dev
//   subdomain, migrations and the Worker itself;
// - BETTER_AUTH_SECRET, the Ed25519 license key and the RSA seal key, generated once and kept only
//   in Cloudflare;
// - the regional lifetime price on Stripe, a 100% test coupon and the webhook.
// Optional env: CUSTOM_DOMAIN (a zone in the same Cloudflare account), CLOUDFLARE_ACCOUNT_ID.
// Run from apps/server after building apps/web: `pnpm deploy` (CI: .github/workflows/cloud-deploy.yml).
// Docs (checked 2026-12-04): https://developers.cloudflare.com/api/resources/workers/subresources/subdomains/
// https://docs.stripe.com/api/prices/create https://docs.stripe.com/api/webhook_endpoints/create
import { execFileSync } from "node:child_process";
import { constants, generateKeyPairSync, publicEncrypt, randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureProLifetimePrice } from "./stripe-price.mjs";

/** Public key that seals the test coupon code in the public deploy log (see below). */
const TEST_CODE_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAj3AjMfhIjqNE1y8tmA/O
dl+JDOkJjsMAIUpyk5eEFs5noivVL3XebZSb7zY5wLT0g/kYOHSztROGrVPaTkVA
uiSfvkaCEd87+a5AoB9wz4yPCX6KEeDcHFSLs+fnBHZcKb0IfJba6+R9w0NguByh
SHH/hOel5YIVlyrD9nAYXX9RSkoQ2mQ5OFswOIwRl0ilQ+IGrbYbIdvyXd4HUtlc
YLJX5x3tLApHUsSWTvxy1hijO6UqQsoWEnbblgou8qRjc9ajZ/BC3rEtUDkff0NW
oOOPfUP2POeQcX4QCE0y8bjUUc+vKvcgICseVmyS//PoYN3QxixQMtG6yIuaBI7u
EQIDAQAB
-----END PUBLIC KEY-----`;
const env = process.env;
const log = (line) => process.stdout.write(`${line}\n`);
const token = env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error("CLOUDFLARE_API_TOKEN is not set");

async function cf(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  const body = await res.json();
  return { ok: res.ok && body.success, status: res.status, result: body.result, errors: body.errors };
}

// A token for "all accounts" may see several: the first is used unless CLOUDFLARE_ACCOUNT_ID says.
const accounts = (await cf("/accounts")).result ?? [];
const account = accounts.find((a) => a.id === env.CLOUDFLARE_ACCOUNT_ID) ?? accounts[0];
if (!account) throw new Error("The Cloudflare token cannot see any account");
const accountId = account.id;
log(`Cloudflare account: ${account.name} (${accounts.length} visible to the token)`);
const wranglerEnv = { ...env, CLOUDFLARE_ACCOUNT_ID: accountId };

// The database lives in whatever account the token belongs to: find it by name or create it.
const listed = await cf(`/accounts/${accountId}/d1/database?name=openmesh`);
let databaseId = listed.result?.find((db) => db.name === "openmesh")?.uuid;
if (!databaseId) {
  const made = await cf(`/accounts/${accountId}/d1/database`, {
    method: "POST",
    body: JSON.stringify({ name: "openmesh" }),
  });
  if (!made.ok) throw new Error(`D1: ${JSON.stringify(made.errors)}`);
  databaseId = made.result.uuid;
}
const config = new URL("../wrangler.jsonc", import.meta.url);
writeFileSync(
  config,
  readFileSync(config, "utf8").replace(/"database_id": "[^"]*"/, `"database_id": "${databaseId}"`),
);
// The bucket for Desktop installers. A token without "Workers R2 Storage: Edit" still deploys the
// site and API: the binding is dropped and /download/* answers 404 until the token is fixed.
// https://developers.cloudflare.com/api/resources/r2/subresources/buckets/methods/create/
const bucket = "openmesh-downloads";
const hasBucket =
  (await cf(`/accounts/${accountId}/r2/buckets/${bucket}`)).ok ||
  (await cf(`/accounts/${accountId}/r2/buckets`, { method: "POST", body: JSON.stringify({ name: bucket }) }))
    .ok;
if (!hasBucket) {
  log(
    `::warning::No R2 access for ${bucket}: give the token "Workers R2 Storage: Edit" to publish downloads.`,
  );
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace(
      /\n\s*\/\/ Desktop installers[^\n]*\n[^\n]*\n\s*"r2_buckets": \[[^\n]*\],/,
      "",
    ),
  );
}
const wrangler = (args, options = {}) =>
  execFileSync("pnpm", ["exec", "wrangler", ...args], { env: wranglerEnv, stdio: "inherit", ...options });

const customDomain =
  env.CUSTOM_DOMAIN || (env.GITHUB_REPOSITORY === "kaikyolf29-hub/OPENMESH" ? "kaiky.space" : undefined);
let sub = await cf(`/accounts/${accountId}/workers/subdomain`);
if (!sub.ok) {
  sub = await cf(`/accounts/${accountId}/workers/subdomain`, {
    method: "PUT",
    body: JSON.stringify({ subdomain: `openmesh-${accountId.slice(0, 8)}` }),
  });
  if (!sub.ok) throw new Error(`workers.dev subdomain: ${JSON.stringify(sub.errors)}`);
}
const workersOrigin = `https://openmesh.${sub.result.subdomain}.workers.dev`;
const origin = customDomain ? `https://${customDomain}` : workersOrigin;
log(`Deploying to ${origin}`);

// Read secret names without deploying new site assets against the previous checkout price.
// https://developers.cloudflare.com/api/workers/secrets/methods/list/
const boundSecrets = await cf(`/accounts/${accountId}/workers/scripts/openmesh/secrets`);
if (!boundSecrets.ok && boundSecrets.status !== 404)
  throw new Error(`Cannot list Worker secrets: ${JSON.stringify(boundSecrets.errors)}`);
const existing = new Set((boundSecrets.result ?? []).map((secret) => secret.name));
if (existing.has("STRIPE_PRICE_ID") && !env.STRIPE_SECRET_KEY)
  throw new Error("STRIPE_SECRET_KEY is required to synchronize the configured checkout price");
const secrets = {};
if (!existing.has("BETTER_AUTH_SECRET")) secrets.BETTER_AUTH_SECRET = randomBytes(32).toString("base64url");
if (!existing.has("LICENSE_PRIVATE_KEY")) {
  // Never replaced once set: every license token issued so far is signed with it.
  const { privateKey } = generateKeyPairSync("ed25519");
  secrets.LICENSE_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}
if (!existing.has("SEAL_PRIVATE_KEY")) {
  // Unseals secrets shipped encrypted in wrangler.jsonc (Resend key); public half at /v1/seal-key.
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  secrets.SEAL_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

let finalizeStripePrice;
if (env.STRIPE_SECRET_KEY) {
  const stripe = async (path, params) => {
    const res = await fetch(`https://api.stripe.com/v1${path}`, {
      method: params ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      ...(params && { body: new URLSearchParams(params) }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`Stripe ${path}: ${body.error?.message ?? res.status}`);
    return body;
  };
  secrets.STRIPE_SECRET_KEY = env.STRIPE_SECRET_KEY;
  // https://docs.stripe.com/payments/checkout/localize-prices/manual-currency-prices
  const price = await ensureProLifetimePrice(stripe);
  finalizeStripePrice = async () => {
    const product = await stripe(`/products/${price.product}`);
    if (product.default_price !== price.id)
      await stripe(`/products/${price.product}`, { default_price: price.id });
    const stale = await stripe(`/prices?product=${price.product}&active=true&limit=100`);
    for (const old of stale.data.filter((p) => p.id !== price.id))
      await stripe(`/prices/${old.id}`, { active: "false" });
    log(
      `Stripe Pro lifetime price: ${price.unit_amount} USD cents, ${price.currency_options.brl.unit_amount} BRL cents`,
    );
  };
  // A 100% coupon for testing a purchase end to end. The repository and its logs are public, so
  // the code is random and never printed: it shows in the Stripe dashboard under Coupons.
  const coupon = "openmesh-test-100";
  const hasCoupon = await fetch(`https://api.stripe.com/v1/coupons/${coupon}`, {
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
  }).then((res) => res.ok);
  if (!hasCoupon)
    await stripe("/coupons", {
      id: coupon,
      name: "OpenMesh teste 100%",
      percent_off: "100",
      duration: "once",
    });
  // Since API 2025-09-30 a promotion code points at its coupon through `promotion`:
  // https://docs.stripe.com/changelog/clover/2025-09-30/polymorphic-coupon
  const codes = await stripe("/promotion_codes?active=true&limit=100");
  const idOf = (value) => (typeof value === "string" ? value : value?.id);
  const hasCode = codes.data.some((c) => (idOf(c.promotion?.coupon) ?? idOf(c.coupon)) === coupon);
  if (!hasCode) {
    await stripe("/promotion_codes", {
      "promotion[type]": "coupon",
      "promotion[coupon]": coupon,
      code: `TESTE${randomBytes(4).toString("hex").toUpperCase()}`,
      max_redemptions: "5",
      expires_at: String(Math.floor(Date.now() / 1000) + 14 * 24 * 3600),
    });
    log(`Created a promotion code for ${coupon} (see the Stripe dashboard)`);
  }
  // The logs are public: each active test code is printed only encrypted to the maintainer's key.
  // shortcut: test-coupon helper, remove once openmesh-test-100 expires.
  const active = (await stripe("/promotion_codes?active=true&limit=100")).data.filter(
    (c) => (idOf(c.promotion?.coupon) ?? idOf(c.coupon)) === coupon,
  );
  for (const c of active) {
    const sealed = publicEncrypt(
      { key: TEST_CODE_KEY, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(c.code),
    ).toString("base64");
    log(`Test code ${c.id} (used ${c.times_redeemed}/${c.max_redemptions ?? "∞"}): sealed ${sealed}`);
  }

  secrets.STRIPE_PRICE_ID = price.id;
  if (!existing.has("STRIPE_WEBHOOK_SECRET")) {
    // A signing secret is only shown at creation, so an old endpoint for this URL is replaced.
    const url = `${origin}/v1/stripe/webhook`;
    const endpoints = await stripe("/webhook_endpoints?limit=100");
    for (const old of endpoints.data.filter((e) => e.url === url)) {
      await fetch(`https://api.stripe.com/v1/webhook_endpoints/${old.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
      });
    }
    const hook = await stripe("/webhook_endpoints", {
      url,
      "enabled_events[0]": "checkout.session.completed",
      "enabled_events[1]": "checkout.session.async_payment_succeeded",
    });
    secrets.STRIPE_WEBHOOK_SECRET = hook.secret;
  }
}

wrangler(["d1", "migrations", "apply", "openmesh", "--remote"]);
const deploy = [
  "deploy",
  "--var",
  `PUBLIC_URL:${origin}`,
  "--var",
  `WORKERS_DEV_URL:${workersOrigin}`,
  ...(customDomain ? ["--domain", customDomain] : []),
];
if (Object.keys(secrets).length) {
  const dir = mkdtempSync(join(tmpdir(), "openmesh-"));
  const file = join(dir, "secrets.json");
  try {
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
    // Publish the site and its matching checkout price in one Worker version.
    // https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code
    wrangler([...deploy, "--secrets-file", file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  log(`Set secrets: ${Object.keys(secrets).join(", ")}`);
} else wrangler(deploy);
await finalizeStripePrice?.();

// New secrets roll out as a new version: wait for it before reading the public key.
let publicKey = "";
for (let i = 0; i < 20 && !publicKey.includes("PUBLIC KEY"); i++) {
  if (i) await new Promise((done) => setTimeout(done, 3000));
  publicKey = await fetch(`${origin}/v1/licenses/public-key`)
    .then((res) => res.text())
    .catch(() => "");
}
const summary = [
  `Site and API: ${origin}`,
  "Desktop build values (public):",
  `OPENMESH_LICENSE_SERVER=${origin}`,
  "OPENMESH_LICENSE_PUBLIC_KEY:",
  publicKey,
].join("\n");
log(summary);
if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
