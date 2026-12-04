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
