/**
 * Secret redaction for logs and forwarded provider errors (AGENTS.md section 6: secrets never
 * appear in logs). Redaction is mandatory: the logger runs every record through `redact()`.
 */

export const REDACTED = "[REDACTED]";

/** Name segments that mark a field as secret, after splitting camelCase / snake_case / kebab-case. */
const SECRET_SEGMENTS = new Set([
  "authorization",
  "auth",
  "apikey",
  "key",
  "secret",
  "token",
  "password",
  "passwd",
  "cookie",
  "credential",
  "credentials",
  "signature",
]);

/** Field names that contain a secret segment but only hold labels, i18n keys or env var names. */
const SAFE_FIELD_NAMES = new Set([
  "api_key_env",
  "cache_key",
  "description_key",
  "key_env",
  "message_key",
  "name_key",
  "reason_key",
]);

/** Patterns that look like secrets wherever they appear inside a string. */
const SECRET_PATTERNS: readonly RegExp[] = [
  // Authorization header values.
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  // Common API key shapes: sk-..., sk-ant-..., gsk_..., nvapi-..., ghp_..., github_pat_..., AIza...
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g,
  /\b(gsk|ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{12,}/g,
  /\bnvapi-[A-Za-z0-9_-]{12,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  // key=value / "api_key": "value" inside free text (URLs, error bodies).
  /((?:api[_-]?key|access[_-]?token|secret|password|token|key)["']?\s*[:=]\s*["']?)[^\s"'&,}]{6,}/gi,
];

/** Literal secret values registered at runtime (resolved keys), scrubbed from every string. */
const knownSecrets = new Set<string>();

/** Registers a secret value so it is scrubbed even when it appears in unexpected places. */
export function registerSecret(value: string | undefined): void {
  if (value && value.length >= 6) knownSecrets.add(value);
}

/** For tests. */
export function clearRegisteredSecrets(): void {
  knownSecrets.clear();
}

function nameSegments(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** True when a field name means its value is secret (`Authorization`, `x-api-key`, `accessToken`...). */
export function isSecretFieldName(name: string): boolean {
  const segments = nameSegments(name);
  if (SAFE_FIELD_NAMES.has(segments.join("_"))) return false;
  if (segments.some((s) => SECRET_SEGMENTS.has(s))) return true;
  // `apiKey` splits as api + key (caught above); `xapikey`-style glued names:
  const glued = segments.join("");
  return glued.endsWith("apikey") || glued.endsWith("secret") || glued.endsWith("token");
}

/** Scrubs secret-looking substrings and registered secrets from free text. */
export function redactString(text: string): string {
  let out = text;
  for (const secret of knownSecrets) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, ...groups: unknown[]) => {
      const prefix = groups[0];
      // For key=value patterns keep the key name so logs stay readable.
      if (typeof prefix === "string" && /[:=]\s*["']?$/.test(prefix)) return `${prefix}${REDACTED}`;
      if (typeof prefix === "string" && /^(Bearer|Basic)$/i.test(prefix)) return `${prefix} ${REDACTED}`;
      return match.length > 0 ? REDACTED : match;
    });
  }
  return out;
}

/**
 * Returns a deep copy of `value` with secret fields and secret-looking strings replaced.
 * Handles Error objects, Headers, Maps, arrays and cycles.
 */
export function redact(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (value instanceof Error) {
    const out: Record<string, unknown> = { name: value.name, message: redactString(value.message) };
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSecretFieldName(k) ? REDACTED : redact(v, seen);
    }
    if (value.cause !== undefined) out.cause = redact(value.cause, seen);
    return out;
  }
  if (typeof Headers !== "undefined" && value instanceof Headers) {
    const out: Record<string, string> = {};
    value.forEach((v, k) => {
      out[k] = isSecretFieldName(k) ? REDACTED : redactString(v);
    });
    return out;
  }
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of value) {
      const key = String(k);
      out[key] = isSecretFieldName(key) ? REDACTED : redact(v, seen);
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, seen));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isSecretFieldName(k) && v !== undefined && v !== null && v !== "" ? REDACTED : redact(v, seen);
  }
  return out;
}
