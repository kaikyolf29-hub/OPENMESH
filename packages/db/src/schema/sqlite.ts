/**
 * OpenMesh Pro schema, SQLite dialect (Desktop and CLI Pro). Mirrors `pg.ts` column for column
 * (a test enforces it). docs/ARCHITECTURE.md section 7. Times are epoch ms, money is integer
 * USD micros, JSON columns hold text.
 */
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const ms = (name: string) => integer(name);
const micros = (name: string) => integer(name);
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();
const bool = (name: string) => integer(name, { mode: "boolean" });

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  locale: text("locale").notNull().default("en"),
  createdAt: ms("created_at").notNull(),
});

export const licenses = sqliteTable("licenses", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  licenseKeyHash: text("license_key_hash").notNull().unique(),
  plan: text("plan").notNull(),
  source: text("source").notNull(),
  maxActivations: integer("max_activations").notNull().default(3),
  issuedAt: ms("issued_at").notNull(),
  revokedAt: ms("revoked_at"),
});

export const licenseActivations = sqliteTable(
  "license_activations",
  {
    id: text("id").primaryKey(),
    licenseId: text("license_id").notNull(),
    deviceFingerprint: text("device_fingerprint").notNull(),
    activatedAt: ms("activated_at").notNull(),
    lastSeenAt: ms("last_seen_at").notNull(),
  },
  (t) => [uniqueIndex("license_activations_device").on(t.licenseId, t.deviceFingerprint)],
);

export const apiKeys = sqliteTable("api_keys", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  label: text("label"),
  lastUsedAt: ms("last_used_at"),
  revokedAt: ms("revoked_at"),
});

export const providerCredentials = sqliteTable("provider_credentials", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  provider: text("provider").notNull(),
  label: text("label"),
  tier: text("tier").notNull(),
  baseUrl: text("base_url"),
  secretCiphertext: text("secret_ciphertext"),
  secretRef: text("secret_ref"),
  enabled: bool("enabled").notNull().default(true),
  createdAt: ms("created_at").notNull(),
});

export const routingProfiles = sqliteTable("routing_profiles", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  virtualModelId: text("virtual_model_id").notNull(),
  name: text("name").notNull(),
  defaultEffort: text("default_effort").notNull(),
  mode: text("mode").notNull(),
  lockedModel: text("locked_model"),
  isDefault: bool("is_default").notNull().default(false),
});

export const routingCandidates = sqliteTable("routing_candidates", {
  id: text("id").primaryKey(),
  profileId: text("profile_id").notNull(),
  priority: integer("priority").notNull(),
  credentialId: text("credential_id").notNull(),
  realModel: text("real_model").notNull(),
  intents: json<string[]>("intents"),
  efforts: json<string[]>("efforts"),
  enabled: bool("enabled").notNull().default(true),
});

export const quotaState = sqliteTable(
  "quota_state",
  {
    credentialId: text("credential_id").notNull(),
    window: text("window").notNull(),
    limitRequests: integer("limit_requests"),
    remainingRequests: integer("remaining_requests"),
    limitTokens: integer("limit_tokens"),
    remainingTokens: integer("remaining_tokens"),
    resetAt: ms("reset_at"),
    circuitState: text("circuit_state"),
    circuitOpenedAt: ms("circuit_opened_at"),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.credentialId, t.window] })],
);

export const requests = sqliteTable(
  "requests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id"),
    createdAt: ms("created_at").notNull(),
    client: text("client").notNull(),
    virtualModelId: text("virtual_model_id").notNull(),
    effort: text("effort").notNull(),
    intent: text("intent").notNull(),
    finalProvider: text("final_provider"),
    finalModel: text("final_model"),
    status: text("status").notNull(),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    latencyMs: integer("latency_ms").notNull(),
    attemptsCount: integer("attempts_count").notNull(),
    costMicros: micros("cost_micros").notNull().default(0),
    savedMicros: micros("saved_micros").notNull().default(0),
    budgetAction: text("budget_action"),
  },
  (t) => [
    index("requests_user_created").on(t.userId, t.createdAt),
    index("requests_created").on(t.createdAt),
  ],
);

export const requestAttempts = sqliteTable(
  "request_attempts",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    seq: integer("seq").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    outcome: text("outcome").notNull(),
    httpStatus: integer("http_status"),
    failureKind: text("failure_kind"),
    latencyMs: integer("latency_ms").notNull(),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    costMicros: micros("cost_micros").notNull().default(0),
  },
  (t) => [index("request_attempts_request").on(t.requestId)],
);

export const failoverCheckpoints = sqliteTable(
  "failover_checkpoints",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    fromProvider: text("from_provider").notNull(),
    toProvider: text("to_provider").notNull(),
    normalizedState: json<unknown>("normalized_state").notNull(),
    partialOutput: text("partial_output").notNull(),
    createdAt: ms("created_at").notNull(),
  },
  (t) => [index("failover_checkpoints_created").on(t.createdAt)],
);

export const priceTable = sqliteTable(
  "price_table",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    unit: text("unit").notNull(),
    priceMicros: micros("price_micros").notNull(),
    effectiveFrom: text("effective_from").notNull(),
    sourceUrl: text("source_url").notNull(),
  },
  (t) => [uniqueIndex("price_table_entry").on(t.provider, t.model, t.unit, t.effectiveFrom)],
);

export const fxRates = sqliteTable("fx_rates", {
  currency: text("currency").primaryKey(),
  rateToUsd: real("rate_to_usd").notNull(),
  fetchedAt: ms("fetched_at").notNull(),
});

export const budgets = sqliteTable("budgets", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  scope: text("scope").notNull(),
  scopeRef: text("scope_ref"),
  period: text("period").notNull(),
  limitMicros: micros("limit_micros").notNull(),
  currency: text("currency").notNull(),
  action: text("action").notNull(),
  alertThresholds: json<number[]>("alert_thresholds").notNull(),
  enabled: bool("enabled").notNull().default(true),
});

export const budgetReservations = sqliteTable(
  "budget_reservations",
  {
    id: text("id").primaryKey(),
    budgetId: text("budget_id").notNull(),
    requestId: text("request_id").notNull(),
    reservedMicros: micros("reserved_micros").notNull(),
    status: text("status").notNull(),
    createdAt: ms("created_at").notNull(),
  },
  (t) => [index("budget_reservations_status").on(t.budgetId, t.status)],
);

export const budgetEvents = sqliteTable(
  "budget_events",
  {
    id: text("id").primaryKey(),
    budgetId: text("budget_id").notNull(),
    requestId: text("request_id"),
    kind: text("kind").notNull(),
    threshold: integer("threshold"),
    periodStart: ms("period_start"),
    createdAt: ms("created_at").notNull(),
  },
  // An alert fires once per budget, threshold and period.
  (t) => [uniqueIndex("budget_events_once").on(t.budgetId, t.kind, t.threshold, t.periodStart)],
);

export const mediaJobs = sqliteTable(
  "media_jobs",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id"),
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    params: json<Record<string, unknown>>("params"),
    resultUrl: text("result_url"),
    costMicros: micros("cost_micros").notNull().default(0),
    createdAt: ms("created_at").notNull(),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [index("media_jobs_status").on(t.status)],
);

export const settings = sqliteTable(
  "settings",
  {
    userId: text("user_id").notNull().default(""),
    key: text("key").notNull(),
    value: text("value").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);
