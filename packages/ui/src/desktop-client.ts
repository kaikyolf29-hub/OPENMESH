import type {
  BudgetRule,
  BudgetState,
  LicenseState,
  LicenseStatus,
  UsagePage,
  UsageQuery,
  UsageRow,
  UsageSummary,
  UsageSummaryQuery,
} from "@openmesh/core";

export type { BudgetRule, BudgetState, LicenseState };

export const modelIds = ["mesh-go", "mesh-pro", "kanata-3.1"] as const;
export type ModelId = (typeof modelIds)[number];
export const efforts = ["instant", "balanced", "deep", "max"] as const;
export type Effort = (typeof efforts)[number];
export const intents = [
  "chat",
  "code",
  "reasoning",
  "long_context",
  "vision",
  "image",
  "audio",
  "video",
  "3d",
] as const;
export type Intent = (typeof intents)[number];
export type Locale = "en" | "pt";
export type Tier = "free" | "paid" | "local";

export interface ProviderEntry {
  id: string;
  provider: string;
  label: string;
  tier: Tier;
  managed?: boolean;
  baseUrl?: string;
  hasSecret: boolean;
  state: "available" | "limited" | "offline" | "unknown";
  requestsRemaining?: number;
  training?: "yes" | "no" | "depends";
  prototypeOnly?: boolean;
  termsUrl?: string;
}

export interface RouteCandidate {
  credential: string;
  model: string;
  intents?: Intent[];
  efforts?: Effort[];
  enabled: boolean;
}

export interface RouteProfile {
  defaultEffort: Effort;
  mode: "auto" | "priority" | "direct";
  lockedModel?: Pick<RouteCandidate, "credential" | "model">;
  candidates: RouteCandidate[];
}

export interface RouteRecord {
  id: string;
  at: number;
  model: ModelId;
  effort: Effort;
  provider?: string;
  realModel?: string;
  status: "ok" | "failed" | "blocked" | "cancelled";
  latencyMs: number;
  costMicros?: number;
  savedMicros?: number;
  attempts?: { provider: string; model: string; outcome: string; latencyMs: number }[];
}

export interface EngineMetrics {
  kind: "ignis" | "ollama";
  phase: "stopped" | "idle" | "preparing" | "ready" | "loading" | "paused";
  needsPreparation?: boolean;
  gpu?: string;
  vramTotalMb?: number;
  vramFreeMb?: number;
  ramTotalMb?: number;
  ramFreeMb?: number;
  cpuPercent?: number;
  engine?: string;
  loadedModel?: string;
  tokensPerSecond?: number;
  readingTokensPerSecond?: number;
}

export interface Snapshot {
  online: boolean;
  port: number;
  locale: Locale;
  hasLocalKey: boolean;
  providers: ProviderEntry[];
  profiles: Partial<Record<ModelId, RouteProfile>>;
  latest?: RouteRecord;
  engine?: EngineMetrics;
  inspector: boolean;
  /** `unavailable` when the Core is off or this build has no license server. */
  license: LicenseState | "unavailable";
  /** Route only to providers that do not train on the data. */
  noTraining?: boolean;
  updateConfigured?: boolean;
  availableUpdate?: string;
  /** The OpenMesh account site, when this build knows it. */
  cloudUrl?: string;
  /** Signed in to the OpenMesh account (the session lives in the system vault). */
  signedIn?: boolean;
}

/** The signed-in OpenMesh account, from the cloud. */
export interface AccountInfo {
  email: string;
  name: string;
  license: { plan: string; key: string } | null;
  checkout: boolean;
}

/** What Web and Desktop share through the account: routing profiles, limits and privacy. */
export interface SyncData {
  profiles?: Partial<Record<ModelId, RouteProfile>>;
  budgets?: BudgetRule[];
  noTraining?: boolean;
}

/** A Kanata 3.1 video or 3D job (`/v1/media/jobs` on the local Core). */
export interface MediaJobInput {
  kind: "video" | "3d";
  prompt: string;
  params?: Record<string, unknown>;
}

export interface MediaJob {
  id: string;
  kind: MediaJobInput["kind"];
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  created_at: number;
  result_urls?: string[];
}

export interface SyncState {
  /** Absent in the answer to a write. */
  data?: SyncData | null;
  updatedAt: number | null;
}

export interface CatalogModel {
  id: string;
  name: string;
  source: "catalog" | "hf" | "local";
  installed: boolean;
  license?: string;
  commercialUse?: boolean;
  detail?: string;
  termsUrl?: string;
  downloading?: boolean;
}

export interface UsageReport {
  records: RouteRecord[];
  usdToBrl?: number;
}

type Command<I, O> = { input: I; output: O };
export interface DesktopCommands {
  snapshot: Command<undefined, Snapshot>;
  server_control: Command<{ action: "start" | "stop" | "restart"; port: number }, void>;
  set_locale: Command<{ locale: Locale }, void>;
  save_provider: Command<
    { id: string; provider: string; label: string; tier: Tier; baseUrl?: string; secret?: string },
    void
  >;
  remove_provider: Command<{ id: string }, void>;
  save_profile: Command<{ id: ModelId; profile: RouteProfile }, void>;
  list_catalog: Command<{ source: CatalogModel["source"]; search: string }, CatalogModel[]>;
  install_model: Command<{ id: string; source: CatalogModel["source"]; detail?: string }, void>;
  prepare_engine: Command<undefined, void>;
  generate_local_key: Command<undefined, { key: string }>;
  revoke_local_key: Command<undefined, void>;
  usage: Command<UsageQuery, UsagePage>;
  usage_summary: Command<UsageSummaryQuery, UsageSummary>;
  budgets: Command<undefined, BudgetState[]>;
  save_budgets: Command<BudgetRule[], BudgetState[]>;
  activate_license: Command<{ license: string }, LicenseStatus>;
  set_privacy: Command<{ noTraining: boolean }, void>;
  /** Creates a media job (`job`) or reads one (`id`). */
  media_job: Command<{ id: string } | { job: MediaJobInput }, MediaJob>;
  account_sign_in: Command<{ email: string; password: string }, void>;
  account_sign_out: Command<undefined, void>;
  account: Command<undefined, AccountInfo>;
  /** Reads the shared settings, or replaces them when `data` is given. */
  account_sync: Command<{ data?: SyncData }, SyncState>;
  check_update: Command<undefined, string | null>;
  install_update: Command<{ version: string }, void>;
}

export interface DesktopClient {
  preview: boolean;
  run<K extends keyof DesktopCommands>(
    method: K,
    input: DesktopCommands[K]["input"],
  ): Promise<DesktopCommands[K]["output"]>;
}

/** What the native `inspector` command sends to the Core's `/openmesh/*` API. */
export interface InspectorCall {
  method: "GET" | "PUT" | "POST";
  path: "usage" | "usage/summary" | "budgets" | "license";
  query?: Record<string, string | number>;
  body?: unknown;
}

/**
 * Maps the dashboard's Pro commands to Inspector API calls (docs/INSPECTOR_API.md). Returns
 * undefined for commands the native host answers itself.
 */
export function inspectorCall<K extends keyof DesktopCommands>(
  method: K,
  input: DesktopCommands[K]["input"],
): { call: InspectorCall; unwrap: (data: unknown) => DesktopCommands[K]["output"] } | undefined {
  const same = (data: unknown) => data as DesktopCommands[K]["output"];
  const list = (data: unknown) => (data as { data: unknown }).data as DesktopCommands[K]["output"];
  const query = (value: object) =>
    Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, string | number] =>
        ["string", "number"].includes(typeof entry[1]),
      ),
    );
  switch (method) {
    case "usage":
      return { call: { method: "GET", path: "usage", query: query(input as UsageQuery) }, unwrap: same };
    case "usage_summary":
      return {
        call: { method: "GET", path: "usage/summary", query: query(input as UsageSummaryQuery) },
        unwrap: same,
      };
    case "budgets":
      return { call: { method: "GET", path: "budgets" }, unwrap: list };
    case "save_budgets":
      return { call: { method: "PUT", path: "budgets", body: { data: input } }, unwrap: list };
    case "activate_license":
      return {
        call: { method: "POST", path: "license", body: { key: (input as { license: string }).license } },
        unwrap: same,
      };
    default:
      return undefined;
  }
}

/** A history row in the shape the overview and history screens show. */
export function toRouteRecord(row: UsageRow): RouteRecord {
  return {
    id: row.requestId,
    at: row.createdAt,
    model: row.virtualModel,
    effort: row.effort,
    ...(row.finalProvider && { provider: row.finalProvider }),
    ...(row.finalModel && { realModel: row.finalModel }),
    status: row.status,
    latencyMs: row.latencyMs,
    costMicros: row.costMicros,
    savedMicros: row.savedMicros,
    attempts: row.attempts.map(({ provider, model, outcome, latencyMs }) => ({
      provider,
      model,
      outcome,
      latencyMs,
    })),
  };
}
