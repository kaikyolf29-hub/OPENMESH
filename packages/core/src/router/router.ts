import { randomUUID } from "node:crypto";
import type { OpenMeshConfig } from "../config/index.js";
import type {
  AttemptContext,
  AttemptRecord,
  Candidate,
  ChatMessage,
  ClientKind,
  Credential,
  Effort,
  FailureKind,
  InspectorEvent,
  InspectorProvider,
  Intent,
  NormalizedChatRequest,
  NormalizedChunk,
  ProviderAdapter,
  ProviderFailure,
  RequestRecord,
  ResumePlan,
  RouterHooks,
  TokenUsage,
  ToolCall,
  VirtualModelId,
} from "../contracts/index.js";
import { HeuristicIntentClassifier, type IntentClassifier } from "../intent/index.js";
import { type Logger, registerSecret, silentLogger } from "../logging/index.js";
import { dataPolicyFor } from "../providers/catalog.js";
import { ToolCallAccumulator } from "../providers/shared/openai-wire.js";
import {
  type BackoffOptions,
  CircuitBreaker,
  type CircuitSnapshot,
  type Clock,
  ConcurrencyLimiter,
  computeBackoff,
  QuotaTracker,
  systemClock,
} from "../resilience/index.js";
import { buildCandidates, type PlannedCandidate } from "./candidates.js";
import { RouterError } from "./errors.js";

/** A chat request as the router receives it: everything but the real model id. */
export type RouteRequest = Omit<NormalizedChatRequest, "model">;

export interface RouteInput {
  virtualModel: VirtualModelId;
  /** The model name the client sent, for error messages. Default: the virtual id. */
  modelName?: string;
  request: RouteRequest;
  effort: Effort;
  /** Skips classification when the caller already knows the intent. */
  intent?: Intent;
  client?: ClientKind;
  signal?: AbortSignal;
  requestId?: string;
}

export type RouterEvent =
  /** Emitted once, right before the first chunk: which real model is answering. */
  | { type: "start"; requestId: string; candidate: Candidate; effort: Effort; intent: Intent }
  | { type: "chunk"; chunk: NormalizedChunk }
  /** The stream moved to another candidate mid-way (Pro stateful failover). */
  | { type: "switch"; candidate: Candidate }
  | { type: "end"; record: RequestRecord };

export interface RouterOptions {
  config: OpenMeshConfig;
  /** Adapters by id (`Credential.provider`). */
  adapters: ReadonlyMap<string, ProviderAdapter>;
  /** Runtime credentials by id (secrets resolved lazily). */
  credentials: ReadonlyMap<string, Credential>;
  hooks?: RouterHooks;
  classifier?: IntentClassifier;
  logger?: Logger;
  clock?: Clock;
  breaker?: CircuitBreaker;
  quota?: QuotaTracker;
  limiter?: ConcurrencyLimiter;
  /** Max time to wait for the first chunk of an attempt. Default 60 s. */
  firstChunkTimeoutMs?: number;
  /** Extra tries on the same candidate after timeout/server errors. Default 1. */
  sameCandidateRetries?: number;
  backoff?: BackoffOptions;
  /** Concurrent requests per credential. Default: 1 for local engines, 8 otherwise. */
  concurrencyFor?: (credential: Credential) => number;
  /** Live request events for the Inspector (`request.start`, `request.switch`, `request.end`). */
  onEvent?: (event: InspectorEvent) => void;
}

/** Failures worth one more try on the same candidate. */
const RETRY_SAME: ReadonlySet<FailureKind> = new Set(["timeout", "server"]);

class AttemptTimeout extends Error {
  override readonly name = "TimeoutError";
}

/** The credential became unavailable while the attempt waited for a concurrency slot. */
class CredentialUnavailable extends Error {
  constructor(readonly failure: ProviderFailure) {
    super("credential unavailable");
  }
}

/** Reasoning default by effort: instant answers directly, deep/max think. */
function reasoningFor(effort: Effort): boolean | undefined {
  if (effort === "instant") return false;
  if (effort === "deep" || effort === "max") return true;
  return undefined;
}

interface StreamState {
  text: string;
  tools: ToolCallAccumulator;
}

/** Dashboard summary of a credential's circuit and quota (docs/INSPECTOR_API.md). */
export function healthOf(circuit: CircuitSnapshot, quotaExhausted: boolean): InspectorProvider["health"] {
  if (quotaExhausted) return "rate_limited";
  if (circuit.state === "closed") return "online";
  if (circuit.state === "half_open") return "unknown";
  if (circuit.lastFailure === "no_credit") return "no_credit";
  return circuit.lastFailure === "rate_limit" ? "rate_limited" : "offline";
}

/** Weight of the newest sample in the smoothed latency. */
const LATENCY_WEIGHT = 0.3;

/** Adds up the tokens of every attempt that reported them, failed or cancelled ones included. */
export function totalUsage(attempts: readonly AttemptRecord[]): TokenUsage | undefined {
  let total: TokenUsage | undefined;
  for (const { usage } of attempts) {
    if (!usage) continue;
    total ??= { inputTokens: 0, outputTokens: 0 };
    total.inputTokens += usage.inputTokens;
    total.outputTokens += usage.outputTokens;
    if (usage.cachedInputTokens !== undefined) {
      total.cachedInputTokens = (total.cachedInputTokens ?? 0) + usage.cachedInputTokens;
    }
  }
  return total;
}

/**
 * The router: picks candidates for a virtual model, falls back before the first token, applies
 * the circuit breaker / quota / concurrency limits, and calls the Pro hooks (no-ops in the Core).
 * The `model` the client sees never changes; only the router knows which real model answered.
 */
export class Router {
  readonly breaker: CircuitBreaker;
  readonly quota: QuotaTracker;
  readonly limiter: ConcurrencyLimiter;
  private readonly hooks: RouterHooks;
  private readonly classifier: IntentClassifier;
  private readonly logger: Logger;
  private readonly clock: Clock;
  private readonly credentials: Map<string, Credential>;
  /** Smoothed time to first chunk per credential, in ms. */
  private readonly latency = new Map<string, number>();

  constructor(private readonly options: RouterOptions) {
    this.clock = options.clock ?? systemClock;
    this.breaker = options.breaker ?? new CircuitBreaker({ clock: this.clock });
    this.quota = options.quota ?? new QuotaTracker({ clock: this.clock });
    const concurrencyFor = options.concurrencyFor ?? ((c: Credential) => (c.tier === "local" ? 1 : 8));
    this.limiter =
      options.limiter ??
      new ConcurrencyLimiter((id) => {
        const cred = options.credentials.get(id);
        return cred ? concurrencyFor(cred) : 1;
      });
    this.hooks = options.hooks ?? {};
    this.classifier = options.classifier ?? new HeuristicIntentClassifier();
    this.logger = options.logger ?? silentLogger;
    // Wrap secret getters so every resolved key is registered with the log redactor.
    this.credentials = new Map(
      [...options.credentials].map(([id, cred]) => {
        const getSecret = cred.getSecret;
        if (!getSecret) return [id, cred];
        return [
          id,
          {
            ...cred,
            getSecret: async () => {
              const secret = await getSecret();
              registerSecret(secret);
              return secret;
            },
          },
        ];
      }),
    );
  }

  /** Lists the models exposed by one configured adapter, using its normal credential resolution. */
  async providerModels(id: string, signal: AbortSignal) {
    const credential = this.credentials.get(id);
    const adapter = credential && this.options.adapters.get(credential.provider);
    if (!credential || !adapter) return undefined;
    const models = await adapter.listModels(credential, signal);
    return models.map((model) => model.id);
  }

  get config(): OpenMeshConfig {
    return this.options.config;
  }

  /** Classifies the intent of a conversation with the configured classifier. */
  async classify(messages: readonly ChatMessage[]): Promise<Intent> {
    return this.classifier.classify(messages);
  }

  /** Feeds quota hints from a provider response (adapters call this through `onResponse`). */
  observeResponse(credentialId: string, headers: Headers, provider?: string): void {
    const cred = this.credentials.get(credentialId);
    const adapter = this.options.adapters.get(provider ?? cred?.provider ?? "");
    this.quota.update(credentialId, adapter?.readQuota?.(headers));
  }

  /** Health of every configured credential, for `/openmesh/status` and `om status`. */
  status(): InspectorProvider[] {
    return [...this.credentials.values()].map((c) => {
      const circuit = this.breaker.snapshot(c.id);
      const quotaExhausted = this.quota.isExhausted(c.id);
      const entry: InspectorProvider = {
        id: c.id,
        provider: c.provider,
        tier: c.tier,
        health: healthOf(circuit, quotaExhausted),
        circuit,
        quotaExhausted,
      };
      if (c.label) entry.label = c.label;
      const latency = this.latency.get(c.id);
      if (latency !== undefined) entry.latencyMs = Math.round(latency);
      const quota = this.quota.get(c.id);
      if (quota) entry.quota = quota;
      const policy = dataPolicyFor(
        c.provider,
        this.config.credentials.find((cfg) => cfg.id === c.id)?.dataPolicy,
      );
      if (policy) entry.dataPolicy = policy;
      return entry;
    });
  }

  private emit(event: InspectorEvent): void {
    try {
      this.options.onEvent?.(event);
    } catch (err) {
      this.logger.warn("inspector listener failed", { err });
    }
  }

  /**
   * Routes one chat request. Yields `start` before the first chunk, then chunks, then `end`.
   * Throws RouterError when nothing could answer.
   */
  async *route(input: RouteInput): AsyncGenerator<RouterEvent> {
    const requestId = input.requestId ?? randomUUID();
    const startedAt = this.clock.now();
    const intent = input.intent ?? (await this.classify(input.request.messages));
    const attempts: AttemptRecord[] = [];
    let virtualModel = input.virtualModel;
    let budgetAction: RequestRecord["budgetAction"];
    /** Set once afterRequest has heard about this request, so it is reported exactly once. */
    let finalized = false;

    const finish = async (
      status: RequestRecord["status"],
      extra: Partial<RequestRecord> = {},
    ): Promise<RequestRecord> => {
      finalized = true;
      const record: RequestRecord = {
        requestId,
        createdAt: startedAt,
        client: input.client ?? "api",
        virtualModel: input.virtualModel,
        effort: input.effort,
        intent,
        status,
        attempts,
        latencyMs: this.clock.now() - startedAt,
        ...extra,
      };
      if (budgetAction) record.budgetAction = budgetAction;
      const usage = totalUsage(attempts);
      if (usage && !record.usage) record.usage = usage;
      try {
        await this.hooks.afterRequest?.(record);
      } catch (err) {
        this.logger.warn("afterRequest hook failed", { requestId, err });
      }
      this.emit({ type: "request.end", at: this.clock.now(), record });
      return record;
    };

    try {
      let candidates = buildCandidates(this.config, { virtualModel, effort: input.effort, intent });
      let lastFailure: ProviderFailure | undefined;
      let skippedUntil: number | undefined;
      let attemptNo = 0;
      let allBadRequest = true;

      for (let ci = 0; ci < candidates.length; ci++) {
        const candidate = candidates[ci] as PlannedCandidate;
        const adapter = this.options.adapters.get(candidate.provider);
        const credential = this.credentials.get(candidate.credentialId);
        if (!adapter || !credential) {
          this.logger.warn("candidate skipped: adapter or credential missing", {
            requestId,
            provider: candidate.provider,
            credential: candidate.credentialId,
          });
          continue;
        }

        for (let retry = 0; retry <= (this.options.sameCandidateRetries ?? 1); retry++) {
          if (input.signal?.aborted) {
            await finish("cancelled");
            throw new RouterError("cancelled", "server.error.cancelled");
          }
          if (!this.breaker.isAvailable(credential.id) || this.quota.isExhausted(credential.id)) {
            const until = this.breaker.openUntil(credential.id) ?? this.quota.availableAt(credential.id);
            if (until !== undefined)
              skippedUntil = skippedUntil === undefined ? until : Math.min(skippedUntil, until);
            this.logger.debug("candidate skipped: circuit open or no quota", {
              requestId,
              credential: credential.id,
            });
            break;
          }

          attemptNo++;
          const request: NormalizedChatRequest = {
            ...input.request,
            model: candidate.model,
            effort: input.effort,
          };
          if (request.reasoning === undefined) {
            const reasoning = reasoningFor(input.effort);
            if (reasoning !== undefined) request.reasoning = reasoning;
          }
          const ctx: AttemptContext = {
            requestId,
            virtualModel,
            effort: input.effort,
            intent,
            candidate,
            request,
            attempt: attemptNo,
          };
          const restored = adapter.restoredInputBytes?.(request);
          if (restored) ctx.restoredInputBytes = restored;

          // Spending cap (Pro). The Core has no hook, so this is "proceed".
          const decision = this.hooks.beforeAttempt ? await this.hooks.beforeAttempt(ctx) : "proceed";
          if (decision !== "proceed") {
            if ("block" in decision) {
              budgetAction = "blocked";
              await finish("blocked");
              throw new RouterError(
                "blocked",
                decision.block.reasonKey as RouterError["messageKey"],
                decision.block.params ?? {},
              );
            }
            if (decision.downgradeTo !== virtualModel && budgetAction !== "downgraded") {
              budgetAction = "downgraded";
              virtualModel = decision.downgradeTo;
              candidates = [
                ...candidates.slice(0, ci),
                ...buildCandidates(this.config, { virtualModel, effort: input.effort, intent }),
              ];
              ci -= 1;
              break;
            }
            // Downgrading twice is not allowed: skip this candidate.
            break;
          }

          // The client may have gone away while the preflight was awaited.
          if (input.signal?.aborted) {
            await finish("cancelled");
            throw new RouterError("cancelled", "server.error.cancelled");
          }
          if (!this.breaker.tryAcquire(credential.id)) break;
          const attemptStart = this.clock.now();
          const result = yield* this.runAttempt({
            adapter,
            credential,
            candidate,
            request,
            ctx,
            input,
            requestId,
            intent,
            attempts,
          });

          if (result.ok) {
            const final = result.finalCandidate;
            const record = await finish("ok", {
              finalProvider: final.provider,
              finalModel: final.model,
            });
            yield { type: "end", record };
            return;
          }

          const failure = result.failure;
          if (result.cancelled) {
            await finish("cancelled");
            throw new RouterError("cancelled", "server.error.cancelled");
          }
          if (result.streamed) {
            await finish("failed");
            throw new RouterError(
              "stream_interrupted",
              "server.error.streamInterrupted",
              {},
              { lastFailure: failure },
            );
          }
          lastFailure = failure;
          if (failure.kind !== "bad_request") allBadRequest = false;
          this.logger.info("attempt failed, trying next", {
            requestId,
            provider: candidate.provider,
            model: candidate.model,
            kind: failure.kind,
            status: failure.httpStatus,
            latencyMs: this.clock.now() - attemptStart,
          });

          if (RETRY_SAME.has(failure.kind) && retry < (this.options.sameCandidateRetries ?? 1)) {
            const delay = failure.retryAfterMs ?? computeBackoff(retry + 1, this.options.backoff);
            try {
              await this.clock.sleep(delay, input.signal);
            } catch {
              await finish("cancelled");
              throw new RouterError("cancelled", "server.error.cancelled");
            }
            continue;
          }
          break;
        }
      }

      await finish("failed");
      if (attemptNo === 0) {
        const extra: { retryAfterMs?: number } = {};
        if (skippedUntil !== undefined) extra.retryAfterMs = Math.max(0, skippedUntil - this.clock.now());
        throw new RouterError(
          "no_candidates",
          "server.error.noCandidates",
          { model: input.modelName ?? input.virtualModel },
          extra,
        );
      }
      if (allBadRequest && lastFailure) {
        throw new RouterError(
          "bad_request",
          "server.error.badRequestUpstream",
          { model: input.modelName ?? input.virtualModel },
          { lastFailure },
        );
      }
      const extra: { lastFailure?: ProviderFailure; retryAfterMs?: number } = {};
      if (lastFailure) extra.lastFailure = lastFailure;
      if (lastFailure?.retryAfterMs !== undefined) extra.retryAfterMs = lastFailure.retryAfterMs;
      throw new RouterError(
        "all_failed",
        "server.error.allFailed",
        { model: input.modelName ?? input.virtualModel },
        extra,
      );
    } catch (err) {
      if (!finalized) await finish("failed");
      throw err;
    } finally {
      // The consumer closed the stream early (e.g. the client went away): still report it.
      if (!finalized) await finish("cancelled");
    }
  }

  private classifyFailure(
    adapter: ProviderAdapter,
    err: unknown,
    timedOut: boolean,
    cancelled: boolean,
  ): ProviderFailure {
    if (cancelled) return { kind: "cancelled" };
    if (timedOut) return { kind: "timeout" };
    if (err instanceof Error && err.name === "ConfigError") return { kind: "auth", code: "missing_secret" };
    try {
      return adapter.classifyError(err);
    } catch {
      return { kind: "server" };
    }
  }

  private recordFailure(credentialId: string, failure: ProviderFailure): void {
    this.breaker.recordFailure(credentialId, failure);
    if (failure.kind === "rate_limit" && failure.retryAfterMs !== undefined) {
      this.quota.markExhausted(credentialId, this.clock.now() + failure.retryAfterMs);
    }
  }

  /**
   * Runs one candidate. Before the first chunk a failure is returned so the caller can fall back.
   * After it, chunks are yielded straight to the client; a failure then goes to the Pro
   * `onStreamFailure` hook, which may resume on another candidate.
   */
  private async *runAttempt(args: {
    adapter: ProviderAdapter;
    credential: Credential;
    candidate: PlannedCandidate;
    request: NormalizedChatRequest;
    ctx: AttemptContext;
    input: RouteInput;
    requestId: string;
    intent: Intent;
    /** The request's attempt list; each attempt is appended as soon as it ends. */
    attempts: AttemptRecord[];
  }): AsyncGenerator<
    RouterEvent,
    | { ok: true; finalCandidate: Candidate }
    | {
        ok: false;
        failure: ProviderFailure;
        streamed: boolean;
        cancelled: boolean;
      }
  > {
    const { attempts } = args;
    const state: StreamState = { text: "", tools: new ToolCallAccumulator() };
    let { adapter, credential, candidate, request } = args;
    let streamed = false;
    /** True after a stateful-failover switch: the new credential still needs its circuit slot. */
    let resumed = false;
    let attemptNo = args.ctx.attempt;
    /** Context for failover plans; a budget downgrade during a switch moves it to the cheaper model. */
    let resumeCtx = args.ctx;
    /**
     * A replacement provider numbers its tool calls from 0 again. Its indices are shifted past the
     * calls already streamed so the client and the accumulator never merge two different calls.
     */
    let toolIndexOffset = 0;
    let maxToolIndex = -1;
    /**
     * With stateful failover on, tool calls are held back until the attempt finishes (its `done`
     * chunk or the end of the stream), so a failure never leaves a half-sent call at the client.
     * Providers may interleave the deltas of parallel calls, so an index change proves nothing.
     */
    const holdTools = this.hooks.onStreamFailure !== undefined;
    let heldTools: Extract<NormalizedChunk, { type: "tool_call" }>[] = [];
    const releaseTools = function* (): Generator<RouterEvent> {
      const held = heldTools;
      heldTools = [];
      for (const chunk of held) {
        maxToolIndex = Math.max(maxToolIndex, chunk.index);
        state.tools.push(chunk);
        streamed = true;
        yield { type: "chunk", chunk };
      }
    };

    while (true) {
      const started = this.clock.now();
      const attemptCredentialId = credential.id;
      // A replacement goes through the same availability checks as any candidate: quota, then circuit.
      if (resumed && this.quota.isExhausted(attemptCredentialId)) {
        return {
          ok: false,
          failure: { kind: "rate_limit", code: "quota_exhausted" },
          streamed,
          cancelled: false,
        };
      }
      if (resumed && !this.breaker.tryAcquire(attemptCredentialId)) {
        return {
          ok: false,
          failure: { kind: "unavailable", code: "circuit_open" },
          streamed,
          cancelled: false,
        };
      }
      /** Set once the breaker heard success or failure; otherwise a half-open probe must be given back. */
      let settled = false;
      /** Usage reported by this attempt only, so a resumed provider never inherits another's counts. */
      let attemptUsage: TokenUsage | undefined;
      const controller = new AbortController();
      const onClientAbort = (): void => controller.abort(args.input.signal?.reason);
      args.input.signal?.addEventListener("abort", onClientAbort, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new AttemptTimeout("first chunk timeout"));
      }, this.options.firstChunkTimeoutMs ?? 60_000);

      let release: (() => void) | undefined;
      let iterator: AsyncIterator<NormalizedChunk> | undefined;
      let gotFirst = false;
      let firstChunkAt: number | undefined;
      // Held tool calls of a failed attempt never reached the client: the next provider redoes them.
      heldTools = [];
      const record = (outcome: AttemptRecord["outcome"], failure?: ProviderFailure): void => {
        const rec: AttemptRecord = {
          seq: attemptNo,
          provider: candidate.provider,
          model: candidate.model,
          outcome,
          latencyMs: this.clock.now() - started,
          reachedProvider: iterator !== undefined,
        };
        if (failure?.httpStatus !== undefined) rec.httpStatus = failure.httpStatus;
        // Tokens already reported are billed even when the attempt fails or is cancelled.
        if (attemptUsage) rec.usage = attemptUsage;
        attempts.push(rec);
      };

      try {
        // addEventListener never fires for a signal that is already aborted.
        if (args.input.signal?.aborted) throw args.input.signal.reason ?? new Error("aborted");
        release = await this.limiter.acquire(credential.id, controller.signal);
        // Another request may have hit a rate limit or tripped the circuit while this one queued.
        if (this.quota.isExhausted(credential.id)) {
          const until = this.quota.availableAt(credential.id);
          const failure: ProviderFailure = { kind: "rate_limit", code: "quota_exhausted" };
          if (until !== undefined) failure.retryAfterMs = Math.max(0, until - this.clock.now());
          throw new CredentialUnavailable(failure);
        }
        if (this.breaker.state(credential.id) === "open") {
          throw new CredentialUnavailable({ kind: "unavailable", code: "circuit_open" });
        }
        iterator = adapter.chat(request, credential, controller.signal)[Symbol.asyncIterator]();
        while (true) {
          const next = await iterator.next();
          if (!gotFirst) {
            gotFirst = true;
            clearTimeout(timer);
            firstChunkAt = this.clock.now();
            if (!streamed) {
              this.emit({
                type: "request.start",
                at: firstChunkAt,
                requestId: args.requestId,
                virtualModel: args.ctx.virtualModel,
                effort: args.ctx.effort,
                intent: args.intent,
                provider: candidate.provider,
                model: candidate.model,
              });
              yield {
                type: "start",
                requestId: args.requestId,
                candidate,
                effort: args.ctx.effort,
                intent: args.intent,
              };
            }
          }
          if (next.done) {
            yield* releaseTools();
            break;
          }
          let chunk = next.value;
          if (chunk.type === "tool_call") {
            if (toolIndexOffset > 0) chunk = { ...chunk, index: chunk.index + toolIndexOffset };
            if (holdTools) {
              heldTools.push(chunk);
              continue;
            }
            maxToolIndex = Math.max(maxToolIndex, chunk.index);
          } else if (chunk.type === "done") {
            yield* releaseTools();
          }
          if (chunk.type === "text") state.text += chunk.text;
          else if (chunk.type === "tool_call") state.tools.push(chunk);
          else if (chunk.type === "usage") attemptUsage = chunk.usage;
          streamed = true;
          yield { type: "chunk", chunk };
        }
        this.breaker.recordSuccess(credential.id);
        if (firstChunkAt !== undefined) {
          const sample = firstChunkAt - started;
          const prev = this.latency.get(credential.id);
          this.latency.set(
            credential.id,
            prev === undefined ? sample : prev + LATENCY_WEIGHT * (sample - prev),
          );
        }
        settled = true;
        record("ok");
        return { ok: true, finalCandidate: candidate };
      } catch (err) {
        if (err instanceof CredentialUnavailable) {
          // Nothing reached the provider: give the circuit slot back without counting a failure.
          this.breaker.release(credential.id);
          settled = true;
          record(err.failure.kind, err.failure);
          return { ok: false, failure: err.failure, streamed, cancelled: false };
        }
        const cancelled = args.input.signal?.aborted === true;
        const failure = this.classifyFailure(adapter, err, timedOut && !gotFirst, cancelled);
        if (cancelled || failure.kind === "cancelled") this.breaker.release(credential.id);
        else this.recordFailure(credential.id, failure);
        settled = true;
        record(failure.kind, failure);
        if (cancelled || !streamed || !this.hooks.onStreamFailure) {
          return { ok: false, failure, streamed, cancelled };
        }
        // Mid-stream failure: ask the Pro stateful failover for a plan. The replacement goes
        // through the same spending preflight as any other attempt; a budget downgrade asks once
        // more for a plan on the cheaper virtual model, so the stream goes on there.
        let nextAdapter: ProviderAdapter | undefined;
        let nextCred: Credential | undefined;
        let plan: ResumePlan | undefined;
        for (let downgraded = false; ; downgraded = true) {
          plan = await this.hooks
            .onStreamFailure({
              ...resumeCtx,
              // Request-wide numbering: a resumed attempt that fails again reports its own number.
              attempt: attemptNo,
              candidate,
              request,
              failure,
              partialText: state.text,
              partialToolCalls: state.tools.list() as ToolCall[],
            })
            .catch(() => undefined);
          nextAdapter = plan && this.options.adapters.get(plan.candidate.provider);
          nextCred = plan && this.credentials.get(plan.candidate.credentialId);
          if (!plan || !nextAdapter || !nextCred) return { ok: false, failure, streamed, cancelled };
          const decision = this.hooks.beforeAttempt
            ? await this.hooks
                .beforeAttempt({
                  ...resumeCtx,
                  candidate: plan.candidate,
                  request: plan.request,
                  attempt: attemptNo + 1,
                  restoredInputBytes: nextAdapter?.restoredInputBytes?.(plan.request) ?? 0,
                })
                .catch(() => undefined)
            : "proceed";
          if (decision === "proceed") break;
          if (downgraded || !decision || !("downgradeTo" in decision))
            return { ok: false, failure, streamed, cancelled };
          resumeCtx = { ...resumeCtx, virtualModel: decision.downgradeTo };
        }
        attemptNo += 1;
        adapter = nextAdapter;
        credential = nextCred;
        candidate = plan.candidate;
        request = plan.request;
        resumed = true;
        toolIndexOffset = maxToolIndex + 1;
        this.emit({
          type: "request.switch",
          at: this.clock.now(),
          requestId: args.requestId,
          provider: candidate.provider,
          model: candidate.model,
        });
        yield { type: "switch", candidate };
      } finally {
        // Ended without a verdict (e.g. the consumer closed the generator): free a half-open probe
        // and keep the attempt in the record as cancelled.
        if (!settled) {
          this.breaker.release(attemptCredentialId);
          record("cancelled");
        }
        clearTimeout(timer);
        args.input.signal?.removeEventListener("abort", onClientAbort);
        controller.abort();
        release?.();
        // Lets the adapter close its connection when the consumer stopped early.
        void iterator?.return?.().catch(() => undefined);
      }
    }
  }
}
