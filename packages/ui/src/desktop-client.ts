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

export interface PublishableModel {
  id: string;
  name: string;
  kind: "chat" | "embedding" | "speech" | "image" | "transcription" | "3d" | "video";
  jobs?: boolean;
  billing?: "free" | "paid";
  reason?: string | null;
  state?: "available" | "unavailable" | "loaded";
}
export interface PublicationState {
  addresses?: string[];
  host: string;
  port: number;
  listening: boolean;
  grants: { id: string; allLocal?: boolean; models: string[] }[];
}

/** Another app on this computer that OpenMesh could close to free its memory. */
export interface OpenApp {
  id: string;
  name: string;
  /** `windows` is what Windows starts by itself. */
  kind: "open" | "windows" | "background";
  memoryMb: number;
  /** The title of its window: many apps share a name such as Electron. */
  title?: string | null;
  /** Seen using OpenMesh, now or before. */
  client: boolean;
  /** Using OpenMesh right now, so it always stays open. */
  connected: boolean;
  /** What the user picked before, or the suggestion. */
  close: boolean;
}

export interface OptimizerState {
  enabled: boolean;
  /** Some app has used OpenMesh, so the main one can be told apart. */
  clientKnown: boolean;
  last?: { at: number; freedMb: number; closed: string[]; waiting: string[] };
}

export interface Snapshot {
  publication?: PublicationState;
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
  /** Absent where OpenMesh cannot close other apps (only Windows for now). */
  optimizer?: OptimizerState;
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
  credential_id: string;
  provider_model: string;
  kind: "video" | "3d";
  prompt: string;
  params?: Record<string, unknown>;
}

export interface MediaJob {
  id: string;
  kind: MediaJobInput["kind"];
  provider_model: string;
  credential_id: string;
  error?: { code: string };
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "expired";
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
  download?: { id: string; bytes: number; total?: number };
  format?: string;
  quantization?: string;
  modality?: "text" | "vision" | "embeddings" | "speech" | "transcription" | "image";
  loaded?: boolean;
  benchmark?: { engine: string; tokensPerSecond: number };
  sizeBytes?: number;
  /** Where the engine expects the model to run on this computer, and the GPU memory it takes. */
  fit?: "gpu" | "partial" | "cpu" | "none" | "split";
  vramMb?: number;
  /** Mixture-of-experts models only: experts split between GPU and RAM. */
  split?: { enabled: boolean; highContext: boolean; highContextAvailable: boolean; ramMb: number };
  /** Hugging Face popularity. */
  downloads?: number;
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
  provider_models: Command<{ id: string }, string[]>;
  remove_provider: Command<{ id: string }, void>;
  save_profile: Command<{ id: ModelId; profile: RouteProfile }, void>;
  list_catalog: Command<{ source: CatalogModel["source"]; search: string }, CatalogModel[]>;
  install_model: Command<{ id: string; source: CatalogModel["source"]; detail?: string }, void>;
  catalog_action: Command<{ id: string; action: "load" | "benchmark" | "cancel" }, void>;
  split_model: Command<{ id: string; enabled: boolean; highContext: boolean }, void>;
  prepare_engine: Command<undefined, void>;
  list_open_apps: Command<undefined, OpenApp[]>;
  /** Turning it on saves the choices and closes the picked apps right away. */
  set_optimizer: Command<{ enabled: boolean; choices?: Record<string, boolean> }, void>;
  list_publishable_models: Command<undefined, PublishableModel[]>;
  publish_models: Command<{ allLocal?: boolean; models: string[] }, { id: string; key: string }>;
  revoke_publication: Command<{ id: string }, void>;
  set_publication_address: Command<{ host: string; port: number }, void>;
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
  path: "providers/models" | "usage" | "usage/summary" | "budgets" | "license";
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
    case "provider_models":
      return {
        call: { method: "GET", path: "providers/models", query: { id: (input as { id: string }).id } },
        unwrap: list,
      };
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
