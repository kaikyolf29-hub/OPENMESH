import { createHash } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";

// Kept free of database imports so the Cloudflare Worker can bundle it.

/** What the license server answers; the client maps `code` to its messages. */
export type LicenseResult =
  | { status: 200; body: { token: string } }
  | { status: 400 | 404 | 409; body: { code: "license_invalid" | "license_revoked" | "activation_limit" } };

/** What `licenseRoutes` needs: the Postgres `LicenseService` or the Worker's `D1LicenseService`. */
export interface LicenseIssuer {
  activate(key: string, device: string): Promise<LicenseResult>;
  refresh(token: string): Promise<LicenseResult>;
}

export const hashKey = (key: string) => createHash("sha256").update(key.trim()).digest("hex");

/** `OM-XXXXX-XXXXX-XXXXX-XXXXX`: the first 20 bytes as 100 bits of Crockford base32. */
export function formatKey(bytes: Uint8Array): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const chars = [...bytes.subarray(0, 20)].map((b) => alphabet[b % 32]).join("");
  return `OM-${chars.match(/.{5}/g)?.join("-")}`;
}

const activateBody = z.object({ key: z.string().min(1).max(200), device: z.string().min(8).max(200) });
const refreshBody = z.object({ token: z.string().min(1).max(4000) });

/** `POST /v1/licenses/activate` and `/v1/licenses/refresh`, what `LicenseManager` calls. */
export function licenseRoutes(service: LicenseIssuer): Hono {
  const app = new Hono();
  const invalid = { code: "license_invalid" } as const;
  app.post("/v1/licenses/activate", async (c) => {
    const body = activateBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json(invalid, 400);
    const result = await service.activate(body.data.key, body.data.device);
    return c.json(result.body, result.status);
  });
  app.post("/v1/licenses/refresh", async (c) => {
    const body = refreshBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json(invalid, 400);
    const result = await service.refresh(body.data.token);
    return c.json(result.body, result.status);
  });
  return app;
}
