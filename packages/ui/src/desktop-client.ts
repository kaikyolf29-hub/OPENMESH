export const modelIds = ["modal-m1.0-pro", "titan-t1-ultra", "studio-v1-max"] as const;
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
  license: "inactive" | "active" | "unavailable";
  updateConfigured?: boolean;
  availableUpdate?: string;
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

export interface Budget {
  limitMicros: number;
  usedMicros: number;
  period: "day" | "month";
  action: "stop" | "downgrade";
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
  usage: Command<undefined, UsageReport>;
  budget: Command<undefined, Budget>;
  save_budget: Command<Budget, void>;
  activate_license: Command<{ license: string }, void>;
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
