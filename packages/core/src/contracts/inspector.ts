/**
 * Contracts for the Pro engine and the Inspector API (issue #58, docs/INSPECTOR_API.md).
 *
 * The HTTP API under `/openmesh/*` returns exactly these shapes as JSON. The dashboard (Desktop
 * and Web) and the CLI build on them. Money is always integer micros (1 USD = 1,000,000) and
 * times are epoch milliseconds.
 */
import type {
  ClientKind,
  Effort,
  FailureKind,
  Intent,
  ProviderTier,
  QuotaSnapshot,
  RequestRecord,
  VirtualModelId,
} from "./index.js";

// ---------------------------------------------------------------------------
// Provider data policy
// ---------------------------------------------------------------------------

/** Whether a provider may train on what is sent through it. depends = per model, plan or account setting. */
export type TrainingPolicy = "yes" | "no" | "depends";

export interface DataPolicy {
  training: TrainingPolicy;
  /** The terms allow prototypes and evaluation only, not production use. */
  prototypeOnly: boolean;
  /** Official terms or data-use page (https). */
  termsUrl: string;
}

/** A provider the Core knows how to talk to, shown in the catalog (`GET /openmesh/providers`). */
export interface ProviderPreset {
  /** Adapter id, used as `Credential.provider`. */
  id: string;
  tier: ProviderTier;
  /** Default endpoint. Absent when the account needs its own URL (`needsBaseUrl`). */
  baseUrl?: string;
  needsBaseUrl?: boolean;
  /** Models offered by default when the user adds this provider. */
  suggestedModels: string[];
  /** Absent for generic adapters (`openai-compatible`), where it depends on the endpoint. */
  dataPolicy?: DataPolicy;
}

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

/** What one `priceMicros` pays for. Token units are per 1 million tokens. */
export type PriceUnit =
  | "1m_in"
  | "1m_out"
  | "1m_cached_in"
  | "image"
  | "video_second"
  | "audio_second"
  | "asset_3d";

export interface PriceEntry {
  provider: string;
  model: string;
  unit: PriceUnit;
  /** USD micros per unit. */
  priceMicros: number;
  /** Day the price took effect (YYYY-MM-DD). */
  effectiveFrom: string;
  /** Official pricing page the number comes from. */
  sourceUrl: string;
}

// ---------------------------------------------------------------------------
// Status (GET /openmesh/status)
// ---------------------------------------------------------------------------

/**
 * Summary of a credential's state for the dashboard:
 * - online: circuit closed, no known quota problem.
 * - rate_limited: out of quota or rate limited until the window resets.
 * - no_credit: the paid key ran out of balance.
 * - offline: circuit open for any other reason (errors, bad key, engine stopped).
 * - unknown: a half-open probe is pending.
 */
export type ProviderHealth = "online" | "rate_limited" | "no_credit" | "offline" | "unknown";

export interface InspectorProvider {
  /** Credential id. */
  id: string;
  /** Adapter id. */
  provider: string;
  tier: ProviderTier;
  label?: string;
  health: ProviderHealth;
  circuit: {
    state: "closed" | "open" | "half_open";
    consecutiveFailures: number;
    /** When an open circuit lets a probe through again. */
    openUntil?: number;
    lastFailure?: FailureKind;
  };
  /** Smoothed latency of recent successful attempts, in ms. Absent until one succeeds. */
  latencyMs?: number;
  quotaExhausted: boolean;
  /** Last quota the provider reported in its response headers. */
  quota?: QuotaSnapshot;
  dataPolicy?: DataPolicy;
}

export interface InspectorStatus {
  name: "OpenMesh";
  version: string;
  uptimeMs: number;
  /** True when Pro features run (valid license). */
  pro: boolean;
  privacy: { noTraining: boolean };
  providers: InspectorProvider[];
}

// ---------------------------------------------------------------------------
// Usage history and aggregates (GET /openmesh/usage, /openmesh/usage/summary)
// ---------------------------------------------------------------------------

export type RequestStatus = RequestRecord["status"];

export interface UsageQuery {
  /** Opaque cursor from the previous page's `nextCursor`. */
  cursor?: string;
  /** 1 to 200, default 50. */
  limit?: number;
  /** Inclusive lower bound on `createdAt`. */
  from?: number;
  /** Exclusive upper bound on `createdAt`. */
  to?: number;
  virtualModel?: VirtualModelId;
  /** Final provider (adapter id). */
  provider?: string;
  status?: RequestStatus;
}

export interface UsageAttempt {
  seq: number;
  provider: string;
  model: string;
  outcome: "ok" | FailureKind;
  httpStatus?: number;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  costMicros: number;
}

/** One client request, newest first in a page. */
export interface UsageRow {
  requestId: string;
  createdAt: number;
  client: ClientKind;
  virtualModel: VirtualModelId;
  effort: Effort;
  intent: Intent;
  status: RequestStatus;
  finalProvider?: string;
  finalModel?: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  attemptsCount: number;
  /** What the request cost on paid keys (USD micros). */
  costMicros: number;
  /** What the same tokens would have cost on the reference paid model, for free and local answers. */
  savedMicros: number;
  budgetAction?: "blocked" | "downgraded";
  attempts: UsageAttempt[];
}

export interface UsagePage {
  data: UsageRow[];
  /** Absent on the last page. */
  nextCursor?: string;
}

export type UsageGroupBy = "day" | "month" | "provider" | "virtual_model";

export interface UsageSummaryQuery {
  groupBy: UsageGroupBy;
  from?: number;
  to?: number;
  /** Minutes east of UTC used to cut days and months (Brazil: -180). Default 0. */
  tzOffsetMinutes?: number;
}

export interface UsageTotals {
  requests: number;
  failed: number;
  tokensIn: number;
  tokensOut: number;
  costMicros: number;
  savedMicros: number;
}

export interface UsageSummary {
  groupBy: UsageGroupBy;
  totals: UsageTotals;
  /**
   * One entry per group, sorted by key. Keys: `YYYY-MM-DD` (day), `YYYY-MM` (month), the provider
   * id or the virtual model id. By provider, tokens and cost are counted per attempt, so a request
   * that failed over counts under each provider it used; `none` holds requests that reached none.
   */
  groups: (UsageTotals & { key: string })[];
  /** Exchange rate for showing BRL, when one could be read. */
  fx?: { usdToBrl: number; fetchedAt: number };
}

// ---------------------------------------------------------------------------
// Spending cap (GET/PUT /openmesh/budgets)
// ---------------------------------------------------------------------------

/**
 * What a budget limits: everything, one provider (adapter id), one line (virtual model id) or each
 * single request.
 */
export type BudgetScope = "global" | "provider" | "virtual_model" | "request";
/** `request` goes with the `request` scope only; the other scopes use `day` or `month`. */
export type BudgetPeriod = "day" | "month" | "request";
/** hard_stop blocks the request; downgrade answers it with Mesh Go instead. */
export type BudgetAction = "hard_stop" | "downgrade";
export type BudgetCurrency = "USD" | "BRL";

export interface BudgetRule {
  /** Chosen by the client, e.g. `daily-total`. Letters, digits, `.`, `_`, `-`. */
  id: string;
  scope: BudgetScope;
  /** Provider id for `provider`, virtual model id for `virtual_model`. Absent otherwise. */
  scopeRef?: string;
  period: BudgetPeriod;
  /** Limit in `currency` micros. */
  limitMicros: number;
  currency: BudgetCurrency;
  action: BudgetAction;
  /** Percentages that raise an alert once per period. Default [50, 80, 100]. */
  alertThresholds: number[];
  enabled: boolean;
}

export interface BudgetState extends BudgetRule {
  /** Start of the current period (absent for `request`). Days and months follow the machine's time zone. */
  periodStart?: number;
  /** Settled spend in the current period, in `currency` micros. */
  spentMicros: number;
  /** Spend reserved by requests still running, in `currency` micros. */
  reservedMicros: number;
  /** Thresholds already alerted in this period. */
  alerted: number[];
}

// ---------------------------------------------------------------------------
// License (GET/POST /openmesh/license)
// ---------------------------------------------------------------------------

/**
 * - inactive: never activated on this device.
 * - active: valid signature, this device, not revoked or expired. Works offline.
 * - invalid: the stored license failed verification (tampered, other device, other key).
 * - revoked / expired: the server said so on the last online check, or `exp` has passed.
 */
export type LicenseState = "inactive" | "active" | "invalid" | "revoked" | "expired";

export interface LicenseStatus {
  state: LicenseState;
  plan?: string;
  licenseId?: string;
  activatedAt?: number;
  /** Last successful online check. */
  checkedAt?: number;
  /** Absent for lifetime licenses. */
  expiresAt?: number;
}

// ---------------------------------------------------------------------------
// Live events (GET /openmesh/events, Server-Sent Events)
// ---------------------------------------------------------------------------

/** Each event goes out as `event: <type>` with the JSON object as `data`. */
export type InspectorEvent =
  /** Sent first on every connection, then whenever a provider's health changes. */
  | { type: "status"; status: InspectorStatus }
  /** A real model started answering a client request. */
  | {
      type: "request.start";
      at: number;
      requestId: string;
      virtualModel: VirtualModelId;
      effort: Effort;
      intent: Intent;
      provider: string;
      model: string;
    }
  /** Stateful failover moved a running stream to another real model. */
  | { type: "request.switch"; at: number; requestId: string; provider: string; model: string }
  /** A client request finished, with costs when Pro is active. */
  | { type: "request.end"; at: number; record: RequestRecord }
  /** Spend crossed one of a budget's thresholds; sent once per threshold and period. */
  | {
      type: "budget.alert";
      at: number;
      budgetId: string;
      threshold: number;
      spentMicros: number;
      limitMicros: number;
      currency: BudgetCurrency;
    }
  /** A budget stopped (`blocked`) or rerouted to Mesh Go (`downgraded`) a request. */
  | {
      type: "budget.action";
      at: number;
      budgetId: string;
      requestId: string;
      action: "blocked" | "downgraded";
    }
  | { type: "license"; at: number; license: LicenseStatus };

export type InspectorEventType = InspectorEvent["type"];

// ---------------------------------------------------------------------------
// What the Pro package plugs into the Core server
// ---------------------------------------------------------------------------

/**
 * Errors a Pro call can raise for the API to turn into a response. `code` becomes the error code,
 * `messageKey` an i18n key under `pro.error`.
 */
export interface ProApiError {
  status: 400 | 402 | 404 | 409 | 502;
  code: string;
  messageKey: string;
  params?: Record<string, string | number>;
}

/**
 * Implemented by `packages/pro-features`, passed to the Core server. Without it, these routes
 * answer 404 `pro_unavailable`. While the license is not active, usage and budget calls throw a
 * 402 `pro_required` error; the license calls always work.
 */
export interface ProInspector {
  usage(query: UsageQuery): Promise<UsagePage>;
  summary(query: UsageSummaryQuery): Promise<UsageSummary>;
  budgets(): Promise<BudgetState[]>;
  /** Replaces every rule. Validates first and changes nothing when a rule is invalid (400). */
  setBudgets(rules: BudgetRule[]): Promise<BudgetState[]>;
  license(): Promise<LicenseStatus>;
  /** Activates online once, then works offline. */
  activateLicense(key: string): Promise<LicenseStatus>;
  /** Whether Pro features run right now. */
  isActive(): boolean;
}
