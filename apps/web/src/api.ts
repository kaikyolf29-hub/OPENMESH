import type { BudgetRule, RouteProfile } from "@openmesh/ui";

// Same-origin calls to the cloud Worker (apps/server); the session is a Better Auth cookie.

export interface Account {
  email: string;
  name: string;
  license: { plan: string; key: string } | null;
  checkout: boolean;
}

export interface Synced {
  data: { profiles?: Record<string, RouteProfile>; budgets?: BudgetRule[]; noTraining?: boolean } | null;
  updatedAt: number | null;
}

/** Throws the server's error `code` (or `error`), so the page can show its message. */
async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...init.headers },
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw typeof data.code === "string" ? data.code : `http_${response.status}`;
  return data as T;
}

/** Public session lookup returns 200/null for guests without requesting a license. */
export const hasSession = async () => {
  const result = await call<{ user?: unknown } | null>("/api/auth/get-session", { cache: "no-store" });
  return Boolean(result?.user);
};

export const getAccount = () => call<Account>("/v1/account");
export const getSynced = () => call<Synced>("/v1/account/sync");
export const startCheckout = () => call<{ url: string }>("/v1/account/checkout", { method: "POST" });
export const signOut = () => call("/api/auth/sign-out", { method: "POST", body: "{}" });

export function signIn(email: string, password: string) {
  return call("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email, password }) });
}

export function signUp(name: string, email: string, password: string) {
  return call("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ name, email, password }) });
}

/** Emails a reset link that comes back to /reset-password?token=… (Better Auth). */
export function requestPasswordReset(email: string) {
  const redirectTo = `${location.origin}/reset-password`;
  return call("/api/auth/request-password-reset", {
    method: "POST",
    body: JSON.stringify({ email, redirectTo }),
  });
}

export function resetPassword(token: string, newPassword: string) {
  return call("/api/auth/reset-password", { method: "POST", body: JSON.stringify({ token, newPassword }) });
}

export function changePassword(currentPassword: string, newPassword: string) {
  return call("/api/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions: true }),
  });
}

export type Currency = "usd" | "brl";
let region: Promise<Currency> | undefined;
/** The currency to show this visitor: the server's country lookup, else the browser language. */
export function getCurrency(): Promise<Currency> {
  const guess: Currency = navigator.language.toLowerCase() === "pt-br" ? "brl" : "usd";
  region ??= call<{ currency: Currency }>("/v1/region").then(
    (data) => data.currency,
    () => guess,
  );
  return region;
}
