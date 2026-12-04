import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { arch, cpus, homedir, hostname, platform } from "node:os";
import type { InspectorEvent, LicenseStatus } from "@openmesh/core";
import { type SqliteDb, sqliteSchema } from "@openmesh/db";
import { and, eq } from "drizzle-orm";
import { ProError } from "./errors.js";
import { type LicenseClaims, verifyLicenseToken } from "./license-token.js";

const { settings } = sqliteSchema;
const CACHE_KEY = "license";
/** How often the token is re-checked online (revocation, renewed token). Offline use never stops. */
export const LICENSE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** A stable id of this machine, hashed so nothing personal leaves it. */
export function deviceFingerprint(): string {
  const parts = [hostname(), platform(), arch(), cpus()[0]?.model ?? "", homedir()];
  return createHash("sha256").update(parts.join("\u0000")).digest("base64url");
}

interface CachedLicense {
  token: string;
  checkedAt: number;
  revoked?: boolean;
}

export interface LicenseOptions {
  db: SqliteDb;
  /** Ed25519 public key (PEM) of the license server. */
  publicKey: string;
  /** License server, e.g. `https://api.openmesh.dev`. */
  serverUrl: string;
  fingerprint?: () => string;
  fetcher?: typeof fetch;
  now?: () => number;
  publish?: (event: InspectorEvent) => void;
}

/**
 * Pro license on this device (F2-06): online activation once, then offline validation of the
 * Ed25519 token. The token sits in `settings` encrypted with AES-256-GCM under a key derived from
 * the device fingerprint, so a copied database is useless on another machine.
 */
export class LicenseManager {
  private current: LicenseStatus = { state: "inactive" };
  private cache: CachedLicense | undefined;
  private readonly device: string;
  private readonly cipherKey: Buffer;
  private readonly now: () => number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: LicenseOptions) {
    this.device = (options.fingerprint ?? deviceFingerprint)();
    this.cipherKey = scryptSync(this.device, "openmesh-license-cache-v1", 32);
    this.now = options.now ?? Date.now;
    this.fetcher = options.fetcher ?? fetch;
  }

  status(): LicenseStatus {
    // Expiry can pass while the process runs.
    if (this.cache && this.current.state === "active") this.current = this.evaluate(this.cache);
    return { ...this.current };
  }

  isActive(): boolean {
    return this.status().state === "active";
  }

  /** Reads the stored token. Works offline. */
  async load(): Promise<LicenseStatus> {
    const [row] = await this.options.db
      .select()
      .from(settings)
      .where(and(eq(settings.userId, ""), eq(settings.key, CACHE_KEY)));
    if (!row) return this.set({ state: "inactive" }, undefined);
    const cache = this.decrypt(row.value);
    return cache ? this.set(this.evaluate(cache), cache) : this.set({ state: "invalid" }, undefined);
  }

  async activate(key: string): Promise<LicenseStatus> {
    const res = await this.call("activate", { key: key.trim(), device: this.device });
    const token = await this.tokenFrom(res);
    const cache: CachedLicense = { token, checkedAt: this.now() };
    const status = this.evaluate(cache);
    if (status.state !== "active") throw new ProError(400, "license_invalid", "pro.error.licenseInvalid");
    await this.save(cache);
    return this.set(status, cache);
  }

  /** Online check when due: picks up a renewed token or a revocation. Network errors change nothing. */
  async refresh(force = false): Promise<LicenseStatus> {
    const cache = this.cache;
    if (!cache || cache.revoked || (!force && this.now() - cache.checkedAt < LICENSE_CHECK_INTERVAL_MS))
      return this.status();
    let next: CachedLicense;
    try {
      const res = await this.call("refresh", { token: cache.token });
      next = { token: await this.tokenFrom(res), checkedAt: this.now() };
    } catch (err) {
      // Only a revocation changes anything; an outage or a rejected token keeps the license working.
      if (!(err instanceof ProError) || err.code !== "license_revoked") return this.status();
      next = { ...cache, checkedAt: this.now(), revoked: true };
    }
    await this.save(next);
    return this.set(this.evaluate(next), next);
  }

  private evaluate(cache: CachedLicense): LicenseStatus {
    const claims: LicenseClaims | undefined = verifyLicenseToken(cache.token, this.options.publicKey);
    if (!claims || claims.dev !== this.device) return { state: "invalid" };
    const status: LicenseStatus = {
      state: "active",
      plan: claims.plan,
      licenseId: claims.sub,
      activatedAt: claims.act,
      checkedAt: cache.checkedAt,
    };
    if (claims.exp !== undefined) status.expiresAt = claims.exp * 1000;
    if (cache.revoked) status.state = "revoked";
    else if (status.expiresAt !== undefined && status.expiresAt <= this.now()) status.state = "expired";
    return status;
  }

  private set(status: LicenseStatus, cache: CachedLicense | undefined): LicenseStatus {
    const changed = status.state !== this.current.state;
    this.current = status;
    this.cache = cache;
    if (changed) this.options.publish?.({ type: "license", at: this.now(), license: { ...status } });
    return { ...status };
  }

  private async call(path: "activate" | "refresh", body: unknown): Promise<Response> {
    try {
      const res = await this.fetcher(
        new URL(`v1/licenses/${path}`, `${this.options.serverUrl.replace(/\/$/, "")}/`),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
          redirect: "error",
        },
      );
      if (res.status >= 500) throw new Error(`license server ${res.status}`);
      return res;
    } catch {
      throw new ProError(502, "license_unreachable", "pro.error.licenseUnreachable");
    }
  }

  private async tokenFrom(res: Response): Promise<string> {
    const body = (await res.json().catch(() => ({}))) as { token?: unknown; code?: unknown };
    if (res.ok && typeof body.token === "string") return body.token;
    if (body.code === "license_revoked")
      throw new ProError(409, "license_revoked", "pro.error.licenseRevoked");
    if (body.code === "activation_limit")
      throw new ProError(409, "activation_limit", "pro.error.activationLimit");
    throw new ProError(400, "license_invalid", "pro.error.licenseInvalid");
  }

  private async save(cache: CachedLicense): Promise<void> {
    const value = this.encrypt(cache);
    await this.options.db
      .insert(settings)
      .values({ userId: "", key: CACHE_KEY, value })
      .onConflictDoUpdate({ target: [settings.userId, settings.key], set: { value } });
  }

  private encrypt(cache: CachedLicense): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.cipherKey, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(cache), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
  }

  private decrypt(value: string): CachedLicense | undefined {
    try {
      const raw = Buffer.from(value, "base64");
      const decipher = createDecipheriv("aes-256-gcm", this.cipherKey, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
      const cache = JSON.parse(text) as CachedLicense;
      return typeof cache.token === "string" && typeof cache.checkedAt === "number" ? cache : undefined;
    } catch {
      return undefined;
    }
  }
}
