import type { QuotaSnapshot } from "../../contracts/index.js";

function headerNumber(headers: Headers, ...names: string[]): number | undefined {
  for (const name of names) {
    const value = headers.get(name)?.trim();
    if (!value || !/^\d+$/.test(value)) continue;
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
}

export function readRetryAfter(headers: Headers, now = Date.now()): number | undefined {
  const value = headers.get("retry-after");
  if (!value) return;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : undefined;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - now);
}

function resetTimestamp(value: string | null, now: number): number | undefined {
  if (!value) return;
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    if (number >= 1e12) return number;
    if (number >= 1e9) return number * 1000;
    return now + number * 1000;
  }
  if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(value)) {
    const units = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
    let offset = 0;
    for (const [, amount, unit] of value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) {
      offset += Number(amount) * units[unit as keyof typeof units];
    }
    return now + offset;
  }
  const date = Date.parse(value);
  if (Number.isFinite(date)) return date;
}

export function readOpenAIQuota(headers: Headers, now = Date.now()): QuotaSnapshot | undefined {
  const snapshot: QuotaSnapshot = {};
  const requestsLimit = headerNumber(
    headers,
    "x-ratelimit-limit-requests",
    "x-ratelimit-limit",
    "ratelimit-limit",
  );
  const requestsRemaining = headerNumber(
    headers,
    "x-ratelimit-remaining-requests",
    "x-ratelimit-remaining",
    "ratelimit-remaining",
  );
  const tokensLimit = headerNumber(headers, "x-ratelimit-limit-tokens");
  const tokensRemaining = headerNumber(headers, "x-ratelimit-remaining-tokens");
  if (requestsLimit !== undefined) snapshot.requestsLimit = requestsLimit;
  if (requestsRemaining !== undefined) snapshot.requestsRemaining = requestsRemaining;
  if (tokensLimit !== undefined) snapshot.tokensLimit = tokensLimit;
  if (tokensRemaining !== undefined) snapshot.tokensRemaining = tokensRemaining;

  const requestReset = resetTimestamp(headers.get("x-ratelimit-reset-requests"), now);
  const tokenReset = resetTimestamp(headers.get("x-ratelimit-reset-tokens"), now);
  const sharedReset = resetTimestamp(headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset"), now);
  const reset = requestsRemaining === 0 ? requestReset : tokensRemaining === 0 ? tokenReset : undefined;
  const resetAt = reset ?? sharedReset ?? requestReset ?? tokenReset;
  if (resetAt !== undefined) snapshot.resetAt = resetAt;
  return Object.keys(snapshot).length > 0 ? snapshot : undefined;
}
