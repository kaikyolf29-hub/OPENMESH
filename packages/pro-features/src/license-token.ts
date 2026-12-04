import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from "node:crypto";

/**
 * Claims of an activation token: a compact JWS (RFC 7515) signed with Ed25519, `alg: EdDSA`
 * (RFC 8037). The license server issues one per device on activation and on each online check.
 */
export interface LicenseClaims {
  iss: "openmesh";
  /** License id. */
  sub: string;
  plan: string;
  /** Device fingerprint the token is bound to. */
  dev: string;
  /** First activation of this device, epoch ms. */
  act: number;
  /** Issued at, seconds (JWT). */
  iat: number;
  /** License expiry, seconds (JWT). Absent for lifetime licenses. */
  exp?: number;
}

const HEADER = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT" })).toString("base64url");

const key = (pem: string | KeyObject, priv: boolean): KeyObject =>
  typeof pem !== "string" ? pem : priv ? createPrivateKey(pem) : createPublicKey(pem);

export function signLicenseToken(claims: LicenseClaims, privateKey: string | KeyObject): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign(null, Buffer.from(`${HEADER}.${payload}`), key(privateKey, true));
  return `${HEADER}.${payload}.${signature.toString("base64url")}`;
}

/** The claims when the signature is valid for `publicKey`, else undefined. Never throws. */
export function verifyLicenseToken(token: string, publicKey: string | KeyObject): LicenseClaims | undefined {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return undefined;
    const [header, payload, signature] = parts as [string, string, string];
    // Only our own header is accepted, so `alg` can never be swapped ("none", HS256...).
    if (header !== HEADER) return undefined;
    if (
      !verify(
        null,
        Buffer.from(`${header}.${payload}`),
        key(publicKey, false),
        Buffer.from(signature, "base64url"),
      )
    )
      return undefined;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<LicenseClaims>;
    if (
      claims.iss !== "openmesh" ||
      typeof claims.sub !== "string" ||
      typeof claims.plan !== "string" ||
      typeof claims.dev !== "string" ||
      typeof claims.act !== "number" ||
      typeof claims.iat !== "number" ||
      (claims.exp !== undefined && typeof claims.exp !== "number")
    )
      return undefined;
    return claims as LicenseClaims;
  } catch {
    return undefined;
  }
}
