import { createPublicKey } from "node:crypto";
import { betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { D1LicenseService } from "./cloud-licenses.js";
import type { D1Database } from "./d1.js";
import { localeOf, resetEmail, sendEmail, unseal } from "./email.js";
import { licenseRoutes } from "./license-routes.js";
import {
  checkoutSessionFor,
  createCheckout,
  paidSession,
  reversedPayment,
  verifyStripeEvent,
} from "./stripe.js";

/** Bindings and secrets of the Cloudflare Worker (apps/server/wrangler.jsonc). */
export interface CloudEnv {
  DB: D1Database;
  /** Public origin of the site, e.g. https://openmesh.example. */
  PUBLIC_URL: string;
  WORKERS_DEV_URL?: string;
  BETTER_AUTH_SECRET: string;
  LICENSE_PRIVATE_KEY: string;
  /** Optional: derived from the private key when unset. */
  LICENSE_PUBLIC_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_ID?: string;
  /** RSA private key (PEM) kept only in Cloudflare; unseals RESEND_KEY_SEALED. */
  SEAL_PRIVATE_KEY?: string;
  /** Resend API key encrypted to SEAL_PRIVATE_KEY; with EMAIL_FROM it turns on password reset. */
  RESEND_KEY_SEALED?: string;
  /** Sender of account emails, e.g. "OpenMesh <conta@openmesh.example>" (a Resend-verified domain). */
  EMAIL_FROM?: string;
  /** Optional R2 bucket with the Desktop installers (scripts/publish-downloads.mjs fills it). */
  DOWNLOADS?: R2Bucket;
}

/** The part of Cloudflare's R2 binding the download route uses (local type, see d1.ts). */
export interface R2Bucket {
  get(key: string): Promise<{ body: ReadableStream; size: number; text(): Promise<string> } | null>;
}

/** Written last by scripts/publish-downloads.mjs, so it only names files that are uploaded. */
const DOWNLOAD_MANIFEST = "desktop/latest.json";
type DownloadManifest = { files: Record<string, { key: string; name: string }> };

/** Origins of the Desktop webview (Tauri on macOS/Linux and on Windows). */
const DESKTOP_ORIGINS = ["tauri://localhost", "http://tauri.localhost"];

function authFor(env: CloudEnv, fetchImpl?: typeof fetch) {
  const { SEAL_PRIVATE_KEY: sealKey, RESEND_KEY_SEALED: sealed, EMAIL_FROM: from } = env;
  return betterAuth({
    database: env.DB,
    baseURL: env.PUBLIC_URL,
    secret: env.BETTER_AUTH_SECRET,
    advanced: { disableOriginCheck: false },
    trustedOrigins: [
      env.PUBLIC_URL,
      ...(env.WORKERS_DEV_URL ? [env.WORKERS_DEV_URL] : []),
      ...DESKTOP_ORIGINS,
    ],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      revokeSessionsOnPasswordReset: true,
      // Without a sender, Better Auth answers RESET_PASSWORD_DISABLED and the site says so.
      ...(sealKey &&
        sealed &&
        from && {
          sendResetPassword: async ({ user, url }, request) => {
            const message = resetEmail({ name: user.name, url, locale: localeOf(request) });
            const apiKey = await unseal(sealed, sealKey);
            await sendEmail({
              apiKey,
              from,
              to: user.email,
              ...message,
              ...(fetchImpl && { fetch: fetchImpl }),
            });
          },
        }),
    },
    // The Desktop signs in without cookies and sends `Authorization: Bearer`.
    plugins: [bearer()],
  });
}

const auths = new WeakMap<CloudEnv, ReturnType<typeof authFor>>();
const auth = (env: CloudEnv, fetchImpl?: typeof fetch) => {
  const value = auths.get(env) ?? authFor(env, fetchImpl);
  auths.set(env, value);
  return value;
};

/** The Ed25519 public key (PEM) that the Desktop checks license tokens with. */
const publicKeyOf = (env: CloudEnv) =>
  env.LICENSE_PUBLIC_KEY ||
  createPublicKey(env.LICENSE_PRIVATE_KEY).export({ type: "spki", format: "pem" }).toString();

const licensesFor = (env: CloudEnv) =>
  new D1LicenseService({
    db: env.DB,
    privateKey: env.LICENSE_PRIVATE_KEY,
    publicKey: publicKeyOf(env),
    keySecret: env.LICENSE_PRIVATE_KEY,
  });

/** What Web and Desktop share. Each app checks the values again when it applies them. */
const syncData = z
  .object({
    profiles: z.record(z.string().max(32), z.unknown()).optional(),
    budgets: z.array(z.unknown()).max(200).optional(),
    noTraining: z.boolean().optional(),
  })
  .strict();
const MAX_SYNC_BYTES = 64 * 1024;

/** Visitors in Brazil see and pay R$; everyone else US$. Cloudflare sets `cf.country` per request. */
const countryOf = (request: Request) => (request as Request & { cf?: { country?: string } }).cf?.country;
const currencyOf = (request: Request) => (countryOf(request) === "BR" ? "brl" : "usd");

type Vars = { user: { id: string; email: string; name: string } };

/** The cloud API: accounts, profile and limit sync, Pro checkout and the license server. */
export function createCloudApp(options: { fetch?: typeof fetch; now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const app = new Hono<{ Bindings: CloudEnv; Variables: Vars }>();

  app.on(["GET", "POST"], "/api/auth/*", (c) => auth(c.env, options.fetch).handler(c.req.raw));

  const requireUser: MiddlewareHandler<{ Bindings: CloudEnv; Variables: Vars }> = async (c, next) => {
    const session = await auth(c.env, options.fetch).api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ code: "unauthorized" }, 401);
    c.set("user", { id: session.user.id, email: session.user.email, name: session.user.name });
    await next();
  };
  app.use("/v1/account", requireUser);
  app.use("/v1/account/*", requireUser);

  app.get("/v1/account", async (c) => {
    const user = c.get("user");
    const license = await licensesFor(c.env).forUser(user.id);
    return c.json({
      email: user.email,
      name: user.name,
      license: license ? { plan: license.plan, key: license.key } : null,
      checkout: Boolean(c.env.STRIPE_SECRET_KEY && c.env.STRIPE_PRICE_ID),
    });
  });

  app.get("/v1/account/sync", async (c) => {
    const row = await c.env.DB.prepare("select data, updated_at from account_settings where user_id = ?")
      .bind(c.get("user").id)
      .first<{ data: string; updated_at: number }>();
    return c.json(
      row ? { data: JSON.parse(row.data), updatedAt: row.updated_at } : { data: null, updatedAt: null },
    );
  });

  app.put("/v1/account/sync", async (c) => {
    const text = await c.req.text();
    if (text.length > MAX_SYNC_BYTES) return c.json({ code: "invalid" }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return c.json({ code: "invalid" }, 400);
    }
    const body = z.object({ data: syncData }).safeParse(parsed);
    if (!body.success) return c.json({ code: "invalid" }, 400);
    const updatedAt = now();
    await c.env.DB.prepare(
      `insert into account_settings (user_id, data, updated_at) values (?, ?, ?)
       on conflict (user_id) do update set data = excluded.data, updated_at = excluded.updated_at`,
    )
      .bind(c.get("user").id, JSON.stringify(body.data.data), updatedAt)
      .run();
    return c.json({ updatedAt });
  });

  app.post("/v1/account/checkout", async (c) => {
    const user = c.get("user");
    const { STRIPE_SECRET_KEY: secretKey, STRIPE_PRICE_ID: priceId } = c.env;
    if (!secretKey || !priceId) return c.json({ code: "checkout_unavailable" }, 503);
    if (await licensesFor(c.env).forUser(user.id)) return c.json({ code: "already_pro" }, 409);
    const url = await createCheckout({
      secretKey,
      priceId,
      userId: user.id,
      email: user.email,
      origin: c.env.PUBLIC_URL,
      currency: currencyOf(c.req.raw),
      ...(options.fetch && { fetch: options.fetch }),
    });
    return c.json({ url });
  });

  app.post("/v1/stripe/webhook", async (c) => {
    const secret = c.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) return c.json({ code: "checkout_unavailable" }, 503);
    const event = verifyStripeEvent(await c.req.text(), c.req.header("stripe-signature"), secret, now());
    if (!event) return c.json({ code: "invalid_signature" }, 400);
    const session = paidSession(event);
    if (session) {
      // The id comes from the Checkout Session, so a retried event never issues a second license.
      await licensesFor(c.env).issue({
        id: `lic_${session.id}`,
        userId: session.userId,
        plan: "pro",
        source: "stripe",
      });
    }
    const paymentIntent = reversedPayment(event);
    if (paymentIntent && c.env.STRIPE_SECRET_KEY) {
      const sessionId = await checkoutSessionFor({
        secretKey: c.env.STRIPE_SECRET_KEY,
        paymentIntent,
        ...(options.fetch && { fetch: options.fetch }),
      });
      // Only OpenMesh's own Checkout Sessions have a license: a refund of another product on the
      // same Stripe account finds none and changes nothing.
      if (sessionId) await licensesFor(c.env).revoke(`lic_${sessionId}`);
    }
    return c.json({ received: true });
  });

  // The site asks once per visit which price to show; checkout charges the same currency.
  app.get("/v1/region", (c) => {
    return c.json({ country: countryOf(c.req.raw) ?? null, currency: currencyOf(c.req.raw) }, 200, {
      "cache-control": "no-store",
    });
  });

  app.get("/v1/licenses/public-key", (c) => c.text(publicKeyOf(c.env)));
  // Public half of the seal key: encrypt a secret to it to ship it in wrangler.jsonc (see email.ts).
  app.get("/v1/seal-key", (c) => {
    const key = c.env.SEAL_PRIVATE_KEY;
    if (!key) return c.json({ code: "not_found" }, 404);
    return c.text(createPublicKey(key).export({ type: "spki", format: "pem" }).toString());
  });
  app.route(
    "/",
    new Hono<{ Bindings: CloudEnv }>().all("/v1/licenses/*", (c) =>
      licenseRoutes(licensesFor(c.env)).fetch(c.req.raw),
    ),
  );

  // /download/windows, /download/linux, /download/linux-deb: the newest tested installer.
  app.get("/download/:platform", async (c) => {
    const missing = () => c.json({ code: "not_found" }, 404);
    const manifest = await c.env.DOWNLOADS?.get(DOWNLOAD_MANIFEST);
    if (!manifest) return missing();
    const { files } = JSON.parse(await manifest.text()) as DownloadManifest;
    const platform = c.req.param("platform");
    if (platform === "latest.json") return c.json({ files });
    const file = Object.hasOwn(files, platform) ? files[platform] : undefined;
    const object = file && (await c.env.DOWNLOADS?.get(file.key));
    if (!file || !object) return missing();
    return new Response(object.body, {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(object.size),
        "content-disposition": `attachment; filename="${file.name}"`,
        "cache-control": "no-store",
      },
    });
  });

  app.all("/v1/*", (c) => c.json({ code: "not_found" }, 404));
  return app;
}
