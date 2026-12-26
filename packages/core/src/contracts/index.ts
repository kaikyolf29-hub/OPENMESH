/**
 * OpenMesh core contracts.
 *
 * These types are the boundary between work done in parallel by different agents (see
 * AGENTS.md section 5). Changing anything here needs its own small PR labelled
 * `contract-change`. Adding optional fields is fine; renaming or removing is a breaking change.
 */

// ---------------------------------------------------------------------------
// Virtual models, lines, effort and intent
// ---------------------------------------------------------------------------

/** The only model IDs clients ever see (docs/SPEC.md section 3). */
export const VIRTUAL_MODEL_IDS = ["mesh-go", "mesh-pro", "kanata-3.1"] as const;
export type VirtualModelId = (typeof VIRTUAL_MODEL_IDS)[number];

/** free = free cloud APIs + Ignis, frontier = the user's paid keys, studio = media/video/3D. */
export const LINES = ["free", "frontier", "studio"] as const;
export type Line = (typeof LINES)[number];

/** Effort levels, from lightest to heaviest (docs/SPEC.md section 4). */
export const EFFORTS = ["instant", "balanced", "deep", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** What a request is about, used to pick candidates (docs/SPEC.md section 5). */
export const INTENTS = [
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
export type Intent = (typeof INTENTS)[number];

export type MediaKind = "image" | "video" | "audio" | "3d";

// ---------------------------------------------------------------------------
// Providers and credentials
// ---------------------------------------------------------------------------

/** free = free tier / public API, paid = billed to the user's key, local = runs on this machine. */
export type ProviderTier = "free" | "paid" | "local";

/** A configured account on a provider. The secret itself never travels inside this object. */
export interface Credential {
  /** Stable id chosen by the user or generated, e.g. `groq-main`. */
  id: string;
  /** Adapter id, e.g. `groq`, `anthropic`, `ignis`, `openai-compatible`. */
  provider: string;
  tier: ProviderTier;
  /** Overrides the adapter's default base URL (custom providers, Ignis port, proxies). */
  baseUrl?: string;
  /** Resolves the secret at call time (env var, OS keychain, cloud vault). Absent for keyless providers. */
  getSecret?: () => Promise<string>;
  label?: string;
}

/** A real model offered by a provider. */
export interface RealModel {
  /** Provider-side model id, e.g. `qwen3-8b`, `claude-sonnet-...`. */
  id: string;
  provider: string;
  displayName?: string;
  contextWindow?: number;
  /** Intents this model is good at. Used as a hint when building candidate lists. */
  intents?: Intent[];
  supportsTools?: boolean;
  supportsVision?: boolean;
  /** SPDX id or short license name, shown in the catalog (docs/SPEC.md section 3.1). */
  license?: string;
  /** False when the license forbids commercial use. `undefined` means unknown. */
  commercialUse?: boolean;
  /** Provider-specific extras (e.g. Ignis `loaded`, `loadedContext`). */
  meta?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Normalized chat format (OpenAI-shaped, with extras for Anthropic/Gemini)
// ---------------------------------------------------------------------------

export type ChatRole = "system" | "user" | "assistant" | "tool";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; url: string; detail?: "low" | "high" | "auto" }
  | { type: "audio"; data: string; format: "wav" | "mp3" }
  /** `data` is base64. Adapters whose provider cannot watch it send a short note in its place. */
  | { type: "video"; data: string }
  /**
   * A file the model reads as a document (PDF, plain text...). `data` is base64. Adapters whose
   * provider cannot read the type send its text (text types) or a short note in its place.
   */
  | { type: "document"; mediaType: string; data: string; name?: string };

export interface ToolCall {
  id: string;
  name: string;
  /** JSON-encoded arguments, exactly as produced by the model. */
  arguments: string;
}

export interface ChatMessage {
  role: ChatRole;
  content: string | ContentPart[] | null;
  name?: string;
  /** Set on assistant messages that call tools. */
  toolCalls?: ToolCall[];
  /** Set on `tool` messages: which call this result answers. */
  toolCallId?: string;
  /** Hidden reasoning returned by thinking models (kept so failover can carry it). */
  reasoning?: string;
  /** Anthropic-style prompt caching hint. Adapters that do not support it ignore it. */
  cacheHint?: boolean;
}

export interface ToolDefinition {
  name: string;
  description?: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
  /**
   * Ask the provider to guarantee arguments that match the schema (OpenAI `strict`, Anthropic
   * strict tool use). Providers without it ignore the flag.
   */
  strict?: boolean;
}

export interface NormalizedChatRequest {
  /** Real model id at the provider (the router fills this in, never the virtual id). */
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  toolChoice?: "auto" | "none" | "required" | { name: string };
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  /** Ask thinking models to reason (true) or answer directly (false). Undefined = provider default. */
  reasoning?: boolean;
  /**
   * The OpenMesh effort resolved for this request (the router sets it on every attempt). Adapters
   * map it to the provider's own control (OpenAI `reasoning_effort`, Anthropic `effort`, Gemini
   * thinking level) where the model has one, and ignore it otherwise.
   */
  effort?: Effort;
  responseFormat?:
    | { type: "text" }
    | { type: "json_object" }
    | {
        type: "json_schema";
        schema: unknown;
        /** Name of the schema, required by OpenAI-format providers (default `response`). */
        name?: string;
        description?: string;
        /** Ask for output that matches the schema exactly, where the provider supports it. */
        strict?: boolean;
      };
  /** Fields passed through untouched to providers that understand them. */
  extra?: Record<string, unknown>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from a provider-side cache, when reported. */
  cachedInputTokens?: number;
}

export type FinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "cancelled";

/** One streamed piece of a response. Adapters always stream; non-streaming is built on top. */
export type NormalizedChunk =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool_call"; index: number; id?: string; name?: string; argumentsDelta: string }
  | { type: "usage"; usage: TokenUsage }
  | { type: "done"; finishReason: FinishReason };

// ---------------------------------------------------------------------------
// Failures and quotas
// ---------------------------------------------------------------------------

/**
 * Why a provider call failed. The router decides what to do from this alone:
 * - rate_limit: try the next candidate; retry this one later (respect retryAfterMs).
 * - no_credit: paid key out of balance/quota (HTTP 402/403 on billing). Skip for a long time.
 * - unavailable: provider up but cannot serve now (Ignis paused, no model installed). Open circuit.
 * - busy: provider is serving someone else (Ignis 409). Try another candidate now.
 * - timeout / server: transient; retry with backoff, then next candidate.
 * - auth: bad key. Do not retry; surface to the user.
 * - bad_request: our request is wrong for this model. Do not retry on the same model.
 * - cancelled: the user stopped it.
 */
export type FailureKind =
  | "rate_limit"
  | "no_credit"
  | "unavailable"
  | "busy"
  | "timeout"
  | "server"
  | "auth"
  | "bad_request"
  | "cancelled";

export interface ProviderFailure {
  kind: FailureKind;
  httpStatus?: number;
  /** Provider error code, e.g. Ignis `sem_modelo`. */
  code?: string;
  retryAfterMs?: number;
  /** Debug text. Must never contain secrets. Not shown to end users (they get i18n messages). */
  detail?: string;
}

/** Remaining quota read from provider response headers or status endpoints. */
export interface QuotaSnapshot {
  requestsLimit?: number;
  requestsRemaining?: number;
  tokensLimit?: number;
  tokensRemaining?: number;
  /** When the current window resets (epoch ms). */
  resetAt?: number;
  window?: "minute" | "day";
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

export interface ProviderAdapter {
  /** Adapter id, e.g. `groq`. Matches `Credential.provider`. */
  readonly id: string;
  readonly kind: "text";
  readonly tier: ProviderTier;
  listModels(cred: Credential, signal?: AbortSignal): Promise<RealModel[]>;
  /** Streams a normalized response. Throws (or rejects) with something `classifyError` understands. */
  chat(req: NormalizedChatRequest, cred: Credential, signal: AbortSignal): AsyncIterable<NormalizedChunk>;
  classifyError(err: unknown): ProviderFailure;
  /** Reads quota hints from a response's headers, when the provider sends them. */
  readQuota?(headers: Headers): QuotaSnapshot | undefined;
  /** Cheap liveness check (e.g. Ignis `GET /motor/versao`). */
  health?(cred: Credential, signal?: AbortSignal): Promise<{ ok: boolean; detail?: string }>;
  /** UTF-8 bytes the adapter adds to `req` from its own state (e.g. cached thinking blocks). */
  restoredInputBytes?(req: NormalizedChatRequest): number;
}

export interface MediaJobRequest {
  kind: MediaKind;
  /** Final prompt for the media provider (after the Kanata text layer, when it ran). */
  prompt: string;
  model: string;
  /** Provider parameters: duration, aspect ratio, output format (e.g. `glb`), seed... */
  params?: Record<string, unknown>;
  /** Input files (reference image, audio) as URLs or data URLs. */
  inputs?: string[];
}

export type MediaJobState = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface MediaJobStatus {
  state: MediaJobState;
  /** 0..1 when the provider reports progress. */
  progress?: number;
  resultUrls?: string[];
  failure?: ProviderFailure;
  /** Actual cost when the provider reports it. */
  costMicros?: number;
}

export interface MediaProviderAdapter {
  readonly id: string;
  readonly kind: "media";
  readonly tier: ProviderTier;
  readonly mediaKinds: readonly MediaKind[];
  /**
   * True when the provider already understands free-form natural language well, so the Kanata
   * text layer can be skipped (docs/SPEC.md section 3).
   */
  readonly understandsNaturalLanguage: boolean;
  listModels(cred: Credential, signal?: AbortSignal): Promise<RealModel[]>;
  createJob(req: MediaJobRequest, cred: Credential, signal?: AbortSignal): Promise<{ externalId: string }>;
  pollJob(externalId: string, cred: Credential, signal?: AbortSignal): Promise<MediaJobStatus>;
  /** Upper bound used by the spending cap pre-flight check. */
  estimateCostMicros(req: MediaJobRequest): number;
  classifyError(err: unknown): ProviderFailure;
}

// ---------------------------------------------------------------------------
// Routing records and Pro hooks
// ---------------------------------------------------------------------------

export type ClientKind = "cli" | "app" | "api";

/** One candidate the router may try: a credential plus a real model. */
export interface Candidate {
  credentialId: string;
  provider: string;
  model: string;
  tier: ProviderTier;
}

export interface AttemptContext {
  requestId: string;
  virtualModel: VirtualModelId;
  effort: Effort;
  intent: Intent;
  candidate: Candidate;
  request: NormalizedChatRequest | MediaJobRequest;
  /** 1-based attempt number within this client request. */
  attempt: number;
  /** Input the adapter will add from its own state, in UTF-8 bytes (`ProviderAdapter.restoredInputBytes`). */
  restoredInputBytes?: number;
}

export type BeforeAttemptDecision =
  | "proceed"
  | { block: { reasonKey: string; params?: Record<string, string | number> } }
  | { downgradeTo: VirtualModelId };

export interface FailureContext extends AttemptContext {
  failure: ProviderFailure;
  /** Text already streamed to the client before the failure. */
  partialText: string;
  /**
   * Tool calls already streamed to the client. While an `onStreamFailure` hook is registered, the
   * router sends each tool call only once its arguments are complete, so these are always whole
   * calls; a call cut off mid-arguments never reached the client and is not listed.
   */
  partialToolCalls: ToolCall[];
}

/** How to continue a stream on another candidate without the client noticing (Pro). */
export interface ResumePlan {
  candidate: Candidate;
  request: NormalizedChatRequest;
}

export type AttemptOutcome = "ok" | FailureKind;

export interface AttemptRecord {
  seq: number;
  provider: string;
  model: string;
  outcome: AttemptOutcome;
  httpStatus?: number;
  latencyMs: number;
  usage?: TokenUsage;
  costMicros?: number;
  /** False when the attempt ended before the provider was called (queue timeout, credential unavailable). */
  reachedProvider?: boolean;
}

export interface RequestRecord {
  requestId: string;
  createdAt: number;
  client: ClientKind;
  virtualModel: VirtualModelId;
  effort: Effort;
  intent: Intent;
  status: "ok" | "failed" | "blocked" | "cancelled";
  finalProvider?: string;
  finalModel?: string;
  attempts: AttemptRecord[];
  usage?: TokenUsage;
  latencyMs: number;
  costMicros?: number;
  savedMicros?: number;
  budgetAction?: "blocked" | "downgraded";
}

/**
 * Extension points implemented by `packages/pro-features`. The Core ships no-op versions
 * (`NOOP_HOOKS`) and never imports Pro code.
 */
export interface RouterHooks {
  /** Spending cap pre-flight check (docs/SPEC.md section 7). */
  beforeAttempt?(ctx: AttemptContext): Promise<BeforeAttemptDecision>;
  /** Stateful failover (docs/SPEC.md section 6). Return undefined to fail cleanly. */
  onStreamFailure?(ctx: FailureContext): Promise<ResumePlan | undefined>;
  /**
   * Persistent history, costs and savings (docs/SPEC.md section 8). The hook may set
   * `costMicros` and `savedMicros` on the record; the `request.end` Inspector event carries them.
   */
  afterRequest?(record: RequestRecord): Promise<void>;
}

export const NOOP_HOOKS: Readonly<RouterHooks> = Object.freeze({});

export * from "./inspector.js";
