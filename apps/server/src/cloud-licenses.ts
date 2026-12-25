import { createHmac, type KeyObject, randomUUID } from "node:crypto";
import { signLicenseToken, verifyLicenseToken } from "@openmesh/pro-features/license-token";
import type { D1Database } from "./d1.js";
import { formatKey, hashKey, type LicenseIssuer, type LicenseResult } from "./license-routes.js";

interface LicenseRow {
  id: string;
  user_id: string | null;
  plan: string;
  max_activations: number;
  issued_at: number;
  revoked_at: number | null;
}

export interface D1LicenseServiceOptions {
  db: D1Database;
  /** Ed25519 key pair (PEM), from the Worker's secrets. */
  privateKey: string | KeyObject;
  publicKey: string | KeyObject;
  /**
   * Derives each license key from its id, so the owner's account can show the key again while
   * the database keeps only its hash. Changing it changes every key: keep it fixed.
   */
  keySecret: string;
  now?: () => number;
}

/** The license server of the Cloudflare Worker, on D1 (same rules as `LicenseService`). */
export class D1LicenseService implements LicenseIssuer {
  private readonly now: () => number;

  constructor(private readonly options: D1LicenseServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  keyFor(licenseId: string): string {
    return formatKey(
      createHmac("sha256", this.options.keySecret).update(`openmesh-license-key:${licenseId}`).digest(),
    );
  }

  /** Creates the license once: issuing the same id again (a retried webhook) changes nothing. */
  async issue(input: { id: string; plan: string; source: string; userId?: string; maxActivations?: number }) {
    const key = this.keyFor(input.id);
    const result = await this.options.db
      .prepare(
        `insert or ignore into licenses (id, user_id, license_key_hash, plan, source, max_activations, issued_at)
         values (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.id,
        input.userId ?? null,
        hashKey(key),
        input.plan,
        input.source,
        input.maxActivations ?? 3,
        this.now(),
      )
      .run();
    return { licenseId: input.id, key, created: result.meta.changes > 0 };
  }

  /** Keeps the first revocation time: a retried refund event changes nothing. */
  async revoke(licenseId: string): Promise<void> {
    await this.options.db
      .prepare("update licenses set revoked_at = ? where id = ? and revoked_at is null")
      .bind(this.now(), licenseId)
      .run();
  }

  /** The account's newest license that is not revoked, with its key. */
  async forUser(userId: string) {
    const row = await this.options.db
      .prepare(
        "select * from licenses where user_id = ? and revoked_at is null order by issued_at desc limit 1",
      )
      .bind(userId)
      .first<LicenseRow>();
    return row ? { licenseId: row.id, plan: row.plan, key: this.keyFor(row.id) } : undefined;
  }

  async activate(key: string, device: string): Promise<LicenseResult> {
    const { db } = this.options;
    const license = await db
      .prepare("select * from licenses where license_key_hash = ?")
      .bind(hashKey(key))
      .first<LicenseRow>();
    if (!license) return { status: 404, body: { code: "license_invalid" } };
    if (license.revoked_at !== null) return { status: 409, body: { code: "license_revoked" } };
    const now = this.now();
    const existing = () =>
      db
        .prepare(
          "select activated_at from license_activations where license_id = ? and device_fingerprint = ?",
        )
        .bind(license.id, device)
        .first<{ activated_at: number }>();
    let activation = await existing();
    if (!activation) {
      // One statement, so the count and the insert cannot interleave with another device's.
      const inserted = await db
        .prepare(
          `insert or ignore into license_activations (id, license_id, device_fingerprint, activated_at, last_seen_at)
           select ?, ?, ?, ?, ? where (select count(*) from license_activations where license_id = ?) < ?`,
        )
        .bind(randomUUID(), license.id, device, now, now, license.id, license.max_activations)
        .run();
      activation = inserted.meta.changes > 0 ? { activated_at: now } : await existing();
      if (!activation) return { status: 409, body: { code: "activation_limit" } };
    }
    await db
      .prepare(
        "update license_activations set last_seen_at = ? where license_id = ? and device_fingerprint = ?",
      )
      .bind(now, license.id, device)
      .run();
    return {
      status: 200,
      body: { token: this.sign(license.id, license.plan, device, activation.activated_at) },
    };
  }

  /** Online check of an activated device: a fresh token, or the revocation. */
  async refresh(token: string): Promise<LicenseResult> {
    const claims = verifyLicenseToken(token, this.options.publicKey);
    if (!claims) return { status: 400, body: { code: "license_invalid" } };
    const license = await this.options.db
      .prepare("select * from licenses where id = ?")
      .bind(claims.sub)
      .first<LicenseRow>();
    if (!license) return { status: 400, body: { code: "license_invalid" } };
    if (license.revoked_at !== null) return { status: 409, body: { code: "license_revoked" } };
    const updated = await this.options.db
      .prepare(
        `update license_activations set last_seen_at = ? where license_id = ? and device_fingerprint = ?
         returning activated_at`,
      )
      .bind(this.now(), license.id, claims.dev)
      .first<{ activated_at: number }>();
    if (!updated) return { status: 400, body: { code: "license_invalid" } };
    return {
      status: 200,
      body: { token: this.sign(license.id, license.plan, claims.dev, updated.activated_at) },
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
