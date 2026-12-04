import { type KeyObject, randomBytes, randomUUID } from "node:crypto";
import { pgSchema } from "@openmesh/db";
import { signLicenseToken, verifyLicenseToken } from "@openmesh/pro-features";
import { and, eq, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { formatKey, hashKey, type LicenseResult } from "./license-routes.js";

const { licenses, licenseActivations } = pgSchema;

export * from "./license-routes.js";

export type LicenseDb = PgDatabase<PgQueryResultHKT, typeof pgSchema>;

export interface LicenseServiceOptions {
  db: LicenseDb;
  /** Ed25519 key pair (PEM). The private key comes from the server's environment, never the repo. */
  privateKey: string | KeyObject;
  publicKey: string | KeyObject;
  now?: () => number;
}

/** License issuance and device activation (F2-06, server side). */
export class LicenseService {
  private readonly now: () => number;

  constructor(private readonly options: LicenseServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Creates a license and returns its key once; only the hash is stored. */
  async issue(input: { plan: string; source: string; userId?: string; maxActivations?: number }) {
    const key = formatKey(randomBytes(20));
    const id = `lic_${randomUUID()}`;
    await this.options.db.insert(licenses).values({
      id,
      userId: input.userId ?? null,
      licenseKeyHash: hashKey(key),
      plan: input.plan,
      source: input.source,
      maxActivations: input.maxActivations ?? 3,
      issuedAt: this.now(),
    });
    return { licenseId: id, key };
  }

  async revoke(licenseId: string): Promise<void> {
    await this.options.db.update(licenses).set({ revokedAt: this.now() }).where(eq(licenses.id, licenseId));
  }

  async activate(key: string, device: string): Promise<LicenseResult> {
    return this.options.db.transaction(async (tx) => {
      // Locks the license row so two devices cannot both take the last free activation.
      const [license] = await tx
        .select()
        .from(licenses)
        .where(eq(licenses.licenseKeyHash, hashKey(key)))
        .for("update");
      if (!license) return { status: 404, body: { code: "license_invalid" } };
      if (license.revokedAt !== null) return { status: 409, body: { code: "license_revoked" } };
      const now = this.now();
      const [existing] = await tx
        .select()
        .from(licenseActivations)
        .where(
          and(eq(licenseActivations.licenseId, license.id), eq(licenseActivations.deviceFingerprint, device)),
        );
      let activatedAt = existing?.activatedAt ?? now;
      if (existing) {
        await tx
          .update(licenseActivations)
          .set({ lastSeenAt: now })
          .where(eq(licenseActivations.id, existing.id));
      } else {
        const [count] = await tx
          .select({ n: sql<number>`count(*)`.mapWith(Number) })
          .from(licenseActivations)
          .where(eq(licenseActivations.licenseId, license.id));
        if ((count?.n ?? 0) >= license.maxActivations)
          return { status: 409, body: { code: "activation_limit" } };
        activatedAt = now;
        await tx.insert(licenseActivations).values({
          id: randomUUID(),
          licenseId: license.id,
          deviceFingerprint: device,
          activatedAt,
          lastSeenAt: now,
        });
      }
      return { status: 200, body: { token: this.sign(license.id, license.plan, device, activatedAt) } };
    });
  }

  /** Online check of an activated device: a fresh token, or the revocation. */
  async refresh(token: string): Promise<LicenseResult> {
    const claims = verifyLicenseToken(token, this.options.publicKey);
    if (!claims) return { status: 400, body: { code: "license_invalid" } };
    const [license] = await this.options.db.select().from(licenses).where(eq(licenses.id, claims.sub));
    if (!license) return { status: 400, body: { code: "license_invalid" } };
    if (license.revokedAt !== null) return { status: 409, body: { code: "license_revoked" } };
    const where = and(
      eq(licenseActivations.licenseId, license.id),
      eq(licenseActivations.deviceFingerprint, claims.dev),
    );
    const [activation] = await this.options.db.select().from(licenseActivations).where(where);
    if (!activation) return { status: 400, body: { code: "license_invalid" } };
    await this.options.db.update(licenseActivations).set({ lastSeenAt: this.now() }).where(where);
    return {
      status: 200,
      body: { token: this.sign(license.id, license.plan, claims.dev, activation.activatedAt) },
    };
  }

  private sign(licenseId: string, plan: string, device: string, activatedAt: number): string {
    const iat = Math.floor(this.now() / 1000);
    return signLicenseToken(
      { iss: "openmesh", sub: licenseId, plan, dev: device, act: activatedAt, iat },
      this.options.privateKey,
    );
  }
}
