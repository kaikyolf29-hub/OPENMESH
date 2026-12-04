import { randomUUID } from "node:crypto";
import {
  type AttemptContext,
  type BeforeAttemptDecision,
  type BudgetRule,
  type BudgetState,
  type ContentPart,
  canonicalVirtualModelId,
  type InspectorEvent,
  type MediaJobRequest,
  type NormalizedChatRequest,
  VIRTUAL_MODEL_IDS,
} from "@openmesh/core";
import { type SqliteDb, sqliteSchema } from "@openmesh/db";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";
import { ProError } from "./errors.js";
import type { FxCache } from "./fx.js";
import { mediaCost, type PriceBook } from "./pricing.js";

const { budgets, budgetReservations, budgetEvents, requests, requestAttempts } = sqliteSchema;

/** Output tokens assumed (and enforced) when a capped request sets no `max_tokens`. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 16_384;
/** Below this many affordable output tokens a request is refused instead of shortened. */
export const MIN_USEFUL_OUTPUT_TOKENS = 256;
/**
 * BRL per USD used when no rate was ever fetched. Deliberately high, so a BRL limit converts to
 * fewer dollars and the cap errs on the safe side.
 */
export const FALLBACK_USD_TO_BRL = 10;

const ruleSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
    scope: z.enum(["global", "provider", "virtual_model", "request"]),
    scopeRef: z.string().min(1).max(100).optional(),
    period: z.enum(["day", "month", "request"]),
    limitMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    currency: z.enum(["USD", "BRL"]),
    action: z.enum(["hard_stop", "downgrade"]),
    alertThresholds: z.array(z.number().int().min(1).max(100)).max(10).default([50, 80, 100]),
    enabled: z.boolean().default(true),
  })
  .superRefine((rule, ctx) => {
    const needsRef = rule.scope === "provider" || rule.scope === "virtual_model";
    if (needsRef !== (rule.scopeRef !== undefined))
      ctx.addIssue({ code: "custom", path: ["scopeRef"], message: "" });
    if (
      rule.scope === "virtual_model" &&
      !(VIRTUAL_MODEL_IDS as readonly string[]).includes(rule.scopeRef ?? "")
    )
      ctx.addIssue({ code: "custom", path: ["scopeRef"], message: "" });
    if ((rule.scope === "request") !== (rule.period === "request"))
      ctx.addIssue({ code: "custom", path: ["period"], message: "" });
  });

const rulesSchema = z.array(ruleSchema).max(100);

/**
 * Most input tokens one image can cost at any provider we know: gpt-4o-mini's tile pricing
 * (2,833 + 8 x 5,667) tops OpenAI's table, above 36,000 for patch-based models at original detail.
 * https://developers.openai.com/api/docs/guides/images-vision#calculating-costs
 * shortcut: one bound for every model over-reserves for vision requests; a per-model table would
 * free that room. Overshoot is released at settlement either way.
 */
export const IMAGE_TOKEN_BOUND = 48_200;

/**
 * Upper bound of a request's input tokens, used to admit it under a hard cap: byte-level
 * tokenizers never produce more tokens than UTF-8 bytes, whatever the language. Files count by
 * their size and an image as IMAGE_TOKEN_BOUND; tool and output schemas are included.
 * Overshoot is released at settlement.
 */
export function estimateInputTokens(request: NormalizedChatRequest): number {
  const bytes = (text: string) => Buffer.byteLength(text, "utf8");
  const part = (p: ContentPart): number => {
    if (p.type === "text") return bytes(p.text);
    if (p.type === "document" || p.type === "audio") return Math.ceil((p.data.length * 3) / 4);
    return IMAGE_TOKEN_BOUND;
  };
  let tokens = 0;
  for (const m of request.messages) {
    if (typeof m.content === "string") tokens += bytes(m.content);
    else if (m.content) for (const p of m.content) tokens += part(p);
    for (const call of m.toolCalls ?? []) tokens += bytes(call.name) + bytes(call.arguments);
    tokens += bytes(m.reasoning ?? "");
  }
  if (request.tools) tokens += bytes(JSON.stringify(request.tools));
  // A structured-output schema is sent with the prompt and billed as input too.
  if (request.responseFormat) tokens += bytes(JSON.stringify(request.responseFormat));
  return tokens + 16 * request.messages.length;
}

/** Start of the current day or month on this machine's clock. */
export function periodStart(period: BudgetRule["period"], now: number): number | undefined {
  if (period === "request") return undefined;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (period === "month") d.setDate(1);
  return d.getTime();
}

/** Serializes the check-then-reserve sequence, so concurrent requests never overshoot a cap. */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

export interface BudgetEngineOptions {
  db: SqliteDb;
  prices: PriceBook;
  fx: FxCache;
  publish: (event: InspectorEvent) => void;
  now?: () => number;
}

type Write = BatchItem<"sqlite">;

interface InFlight {
  micros: number;
  /** A rule reserved it at preflight; only then does an unmetered attempt keep it as its cost. */
  reserved: boolean;
  provider: string;
  virtualModel: string;
}

/**
 * The spending cap (F2-04, docs/SPEC.md section 7). Before each paid attempt it estimates the
 * worst-case cost, checks every rule that applies against settled spend plus open reservations,
 * and either reserves the estimate, blocks, or sends the request to Mesh Go. After the request it
 * releases the reservations (the real cost is in the history by then) and raises alerts once per
 * threshold and period.
 */
export class BudgetEngine {
  private rules: BudgetRule[] = [];
  private readonly lock = new Mutex();
  /** Worst-case cost of each paid attempt of a request in flight, by attempt number. */
  private readonly estimates = new Map<string, Map<number, InFlight>>();
  private readonly now: () => number;

  constructor(private readonly options: BudgetEngineOptions) {
    this.now = options.now ?? Date.now;
  }

  async load(): Promise<void> {
    const rows = await this.options.db.select().from(budgets);
    this.rules = rows.map((r) => {
      const rule: BudgetRule = {
        id: r.id,
        scope: r.scope as BudgetRule["scope"],
        period: r.period as BudgetRule["period"],
        limitMicros: r.limitMicros,
        currency: r.currency as BudgetRule["currency"],
        action: r.action as BudgetRule["action"],
        alertThresholds: r.alertThresholds,
        enabled: r.enabled,
      };
      // Rules saved before a virtual model was renamed (D23) keep pointing at the same line.
      if (r.scopeRef !== null)
        rule.scopeRef =
          r.scope === "virtual_model" ? (canonicalVirtualModelId(r.scopeRef) ?? r.scopeRef) : r.scopeRef;
      return rule;
    });
  }

  /** Validates and replaces every rule. Throws a 400 ProError and changes nothing when invalid. */
  async replace(input: unknown[]): Promise<BudgetState[]> {
    const parsed = rulesSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ProError(400, "invalid_budget", "pro.error.invalidBudget", {
        path: issue?.path.join(".") ?? "data",
      });
    }
    const ids = new Set<string>();
    for (const [i, rule] of parsed.data.entries()) {
      if (ids.has(rule.id))
        throw new ProError(400, "invalid_budget", "pro.error.invalidBudget", { path: `${i}.id` });
      ids.add(rule.id);
    }
    const rules = parsed.data.map(({ scopeRef, ...r }) => {
      const rule: BudgetRule = {
        ...r,
        alertThresholds: [...new Set(r.alertThresholds)].sort((a, b) => a - b),
      };
      if (scopeRef !== undefined) rule.scopeRef = scopeRef;
      return rule;
    });
    await this.lock.run(async () => {
      const { db } = this.options;
      // One transaction: a stop halfway never leaves the caps or their spend half replaced.
      const writes: Write[] = [
        ...(rules.length
          ? [db.insert(budgets).values(rules.map((r) => ({ ...r, scopeRef: r.scopeRef ?? null })))]
          : []),
        ...(await this.inheritOrphaned(this.rules, rules)),
        ...this.reserveInFlight(rules),
      ];
      await db.batch([db.delete(budgets), ...writes]);
      this.rules = rules;
    });
    return this.states();
  }

  /**
   * A removed rule's crash-orphaned spend passes to each new rule with the same scope, so
   * replacing a rule under a new id does not reopen budget. One request counts once per rule.
   */
  private async inheritOrphaned(before: BudgetRule[], after: BudgetRule[]): Promise<Write[]> {
    const { db } = this.options;
    const orphans = async (budgetId: string) =>
      db
        .select()
        .from(budgetReservations)
        .where(and(eq(budgetReservations.budgetId, budgetId), eq(budgetReservations.status, "orphaned")));
    const gone = before.filter((o) => !after.some((r) => r.id === o.id));
    const writes: Write[] = [];
    for (const heir of after) {
      const same = gone.filter((o) => o.scope === heir.scope && o.scopeRef === heir.scopeRef);
      if (same.length === 0) continue;
      const have = new Set((await orphans(heir.id)).map((r) => r.requestId));
      const best = new Map<string, typeof budgetReservations.$inferSelect>();
      for (const o of same)
        for (const row of await orphans(o.id))
          if (
            !have.has(row.requestId) &&
            row.reservedMicros > (best.get(row.requestId)?.reservedMicros ?? -1)
          )
            best.set(row.requestId, row);
      for (const row of best.values())
        writes.push(db.insert(budgetReservations).values({ ...row, id: randomUUID(), budgetId: heir.id }));
    }
    return writes;
  }

  /**
   * After the rules change, re-reserves what requests in flight may still cost under each rule
   * that applies to them, so a rule replaced under a new id still sees their spending.
   */
  private reserveInFlight(rules: BudgetRule[]): Write[] {
    const { db } = this.options;
    const now = this.now();
    const writes: Write[] = [];
    for (const [requestId, attempts] of this.estimates) {
      writes.push(
        db
          .delete(budgetReservations)
          .where(and(eq(budgetReservations.requestId, requestId), eq(budgetReservations.status, "open"))),
      );
      for (const rule of rules) {
        let micros = 0;
        for (const a of attempts.values())
          if (this.applies(rule, a.provider, a.virtualModel)) {
            micros += a.micros;
            // Reserved now, so an unmetered end keeps it as spend.
            a.reserved = true;
          }
        if (micros > 0)
          writes.push(
            db.insert(budgetReservations).values({
              id: randomUUID(),
              budgetId: rule.id,
              requestId,
              reservedMicros: micros,
              status: "open",
              createdAt: now,
            }),
          );
      }
    }
    return writes;
  }

  /** Whether a paid attempt of this request passed preflight and is not settled yet. */
  tracks(requestId: string): boolean {
    return this.estimates.has(requestId);
  }

  async states(): Promise<BudgetState[]> {
    const now = this.now();
    const rate = this.rate();
    const out: BudgetState[] = [];
    for (const rule of this.rules) {
      const start = periodStart(rule.period, now);
      const state: BudgetState = {
        ...rule,
        spentMicros: start === undefined ? 0 : this.toRuleCurrency(rule, await this.spent(rule, start), rate),
        reservedMicros: this.toRuleCurrency(rule, await this.reserved(rule.id), rate),
        alerted: start === undefined ? [] : await this.alerted(rule.id, start),
      };
      if (start !== undefined) state.periodStart = start;
      out.push(state);
    }
    return out;
  }

  /** Never waits on the network: a missing or stale rate is refreshed in the background. */
  private rate(): number {
    void this.options.fx.usdToBrl();
    return this.options.fx.cached()?.usdToBrl ?? FALLBACK_USD_TO_BRL;
  }

  private limitUsd(rule: BudgetRule, rate: number): number {
    return rule.currency === "USD" ? rule.limitMicros : Math.floor(rule.limitMicros / rate);
  }

  private toRuleCurrency(rule: BudgetRule, usdMicros: number, rate: number): number {
    return rule.currency === "USD" ? usdMicros : Math.ceil(usdMicros * rate);
  }

  private applies(rule: BudgetRule, provider: string, virtualModel: string): boolean {
    if (!rule.enabled) return false;
    if (rule.scope === "provider") return rule.scopeRef === provider;
    if (rule.scope === "virtual_model") return rule.scopeRef === virtualModel;
    return true;
  }

  /** Settled spend of a rule's scope since `since`, in USD micros, orphaned reservations included. */
  private async spent(rule: BudgetRule, since: number): Promise<number> {
    return (await this.settledSpend(rule, since)) + (await this.orphaned(rule.id, since));
  }

  /** Reservations a crash left behind: the provider may have billed them, so they stay spent. */
  private async orphaned(budgetId: string, since: number): Promise<number> {
    const [row] = await this.options.db
      .select({ total: sql<number>`coalesce(sum(${budgetReservations.reservedMicros}), 0)`.mapWith(Number) })
      .from(budgetReservations)
      .where(
        and(
          eq(budgetReservations.budgetId, budgetId),
          eq(budgetReservations.status, "orphaned"),
          gte(budgetReservations.createdAt, since),
        ),
      );
    return row?.total ?? 0;
  }

  private async settledSpend(rule: BudgetRule, since: number): Promise<number> {
    const { db } = this.options;
    if (rule.scope === "provider") {
      // Attempts count where they ran, including failed ones the provider still billed.
      const [row] = await db
        .select({ total: sql<number>`coalesce(sum(${requestAttempts.costMicros}), 0)`.mapWith(Number) })
        .from(requestAttempts)
        .innerJoin(requests, eq(requests.id, requestAttempts.requestId))
        .where(and(gte(requests.createdAt, since), eq(requestAttempts.provider, rule.scopeRef ?? "")));
      return row?.total ?? 0;
    }
    const where = [gte(requests.createdAt, since)];
    if (rule.scope === "virtual_model") where.push(eq(requests.virtualModelId, rule.scopeRef ?? ""));
    const [row] = await db
      .select({ total: sql<number>`coalesce(sum(${requests.costMicros}), 0)`.mapWith(Number) })
      .from(requests)
      .where(and(...where));
    return row?.total ?? 0;
  }

  /** Open reservations of a budget: every request's, or only `onlyRequest`'s. */
  private async reserved(budgetId: string, onlyRequest?: string): Promise<number> {
    const rows = await this.options.db
      .select({ requestId: budgetReservations.requestId, amount: budgetReservations.reservedMicros })
      .from(budgetReservations)
      .where(and(eq(budgetReservations.budgetId, budgetId), eq(budgetReservations.status, "open")));
    return rows.reduce((sum, r) => (onlyRequest && r.requestId !== onlyRequest ? sum : sum + r.amount), 0);
  }

  private async alerted(budgetId: string, start: number): Promise<number[]> {
    const rows = await this.options.db
      .select({ threshold: budgetEvents.threshold })
      .from(budgetEvents)
      .where(
        and(
          eq(budgetEvents.budgetId, budgetId),
          eq(budgetEvents.kind, "alert"),
          eq(budgetEvents.periodStart, start),
        ),
      );
    return rows.flatMap((r) => (r.threshold === null ? [] : [r.threshold])).sort((a, b) => a - b);
  }

  /** `beforeAttempt` hook. Free and local candidates cost nothing and always proceed. */
  preflight(ctx: AttemptContext): Promise<BeforeAttemptDecision> {
    if (ctx.candidate.tier !== "paid") return Promise.resolve("proceed");
    if ("kind" in ctx.request) {
      const media = ctx.request;
      return this.lock.run(() => this.mediaPreflight(ctx, media));
    }
    const request = ctx.request;
    const { candidate } = ctx;
    return this.lock.run(async () => {
      const rules = this.rules.filter((r) => this.applies(r, candidate.provider, ctx.virtualModel));
      const now = this.now();
      const { prices } = this.options;
      const price = prices.tokenPrice(candidate.provider, candidate.model, now);
      // Thinking blocks the adapter restores from its cache are input too (one token per byte at most).
      const inputTokens = estimateInputTokens(request) + (ctx.restoredInputBytes ?? 0);
      const inputCost = Math.ceil((inputTokens * price.inputMicros) / 1_000_000);
      const maxOutput = request.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
      if (rules.length === 0) {
        // Kept even without a rule, so a rule added while this request runs still sees it.
        this.track(ctx, inputCost + Math.ceil((maxOutput * price.outputMicros) / 1_000_000), false);
        return "proceed";
      }
      const { room, tightest } = await this.room(rules, ctx, now);
      const affordable =
        room - inputCost < 0
          ? 0
          : price.outputMicros > 0
            ? Math.floor(((room - inputCost) * 1_000_000) / price.outputMicros)
            : maxOutput;
      if (tightest && affordable < Math.min(maxOutput, MIN_USEFUL_OUTPUT_TOKENS))
        return this.refuse(tightest, ctx, now);
      // The answer is capped at what the budget can still pay for, which makes the cap hard: the
      // router sends this same request object to the provider.
      request.maxTokens = Math.min(maxOutput, affordable);
      const estimate = inputCost + Math.ceil((request.maxTokens * price.outputMicros) / 1_000_000);
      await this.reserve(rules, ctx, estimate, now);
      return "proceed";
    });
  }

  /**
   * A video or 3D job (Kanata 3.1) costs what the price book says for its seconds or asset. An
   * unpriced model cannot be checked, so a rule that covers it refuses the job.
   */
  private async mediaPreflight(
    ctx: AttemptContext,
    request: MediaJobRequest,
  ): Promise<BeforeAttemptDecision> {
    const { candidate } = ctx;
    const rules = this.rules.filter((r) => this.applies(r, candidate.provider, ctx.virtualModel));
    const now = this.now();
    const estimate = mediaCost(this.options.prices, candidate.provider, candidate.model, request, now);
    if (rules.length === 0) {
      this.track(ctx, estimate ?? 0, false);
      return "proceed";
    }
    const { room, tightest } = await this.room(rules, ctx, now);
    if (tightest && (estimate === undefined || estimate > room)) return this.refuse(tightest, ctx, now);
    await this.reserve(rules, ctx, estimate ?? 0, now);
    return "proceed";
  }

  private track(ctx: AttemptContext, micros: number, reserved: boolean) {
    const byAttempt = this.estimates.get(ctx.requestId) ?? new Map<number, InFlight>();
    const prev = byAttempt.get(ctx.attempt)?.micros ?? 0;
    byAttempt.set(ctx.attempt, {
      micros: prev + micros,
      reserved,
      provider: ctx.candidate.provider,
      virtualModel: ctx.virtualModel,
    });
    this.estimates.set(ctx.requestId, byAttempt);
  }

  /** Room left under the tightest rule, in USD micros. */
  private async room(rules: BudgetRule[], ctx: AttemptContext, now: number) {
    const rate = this.rate();
    let room = Number.POSITIVE_INFINITY;
    let tightest: BudgetRule | undefined;
    for (const rule of rules) {
      const start = periodStart(rule.period, now);
      // Day and month rules count every open request (this one's earlier attempts included);
      // a per-request rule counts only this request's own attempts.
      const used =
        start === undefined
          ? await this.reserved(rule.id, ctx.requestId)
          : (await this.spent(rule, start)) + (await this.reserved(rule.id));
      const left = this.limitUsd(rule, rate) - used;
      if (left < room) {
        room = left;
        tightest = rule;
      }
    }
    return { room, tightest };
  }

  private async reserve(rules: BudgetRule[], ctx: AttemptContext, estimate: number, now: number) {
    this.track(ctx, estimate, true);
    for (const rule of rules) {
      const [existing] = await this.options.db
        .select()
        .from(budgetReservations)
        .where(
          and(
            eq(budgetReservations.budgetId, rule.id),
            eq(budgetReservations.requestId, ctx.requestId),
            eq(budgetReservations.status, "open"),
          ),
        );
      if (existing) {
        await this.options.db
          .update(budgetReservations)
          .set({ reservedMicros: existing.reservedMicros + estimate })
          .where(eq(budgetReservations.id, existing.id));
      } else {
        await this.options.db.insert(budgetReservations).values({
          id: randomUUID(),
          budgetId: rule.id,
          requestId: ctx.requestId,
          reservedMicros: estimate,
          status: "open",
          createdAt: now,
        });
      }
    }
  }

  private async refuse(rule: BudgetRule, ctx: AttemptContext, now: number): Promise<BeforeAttemptDecision> {
    const downgrade = rule.action === "downgrade" && ctx.virtualModel !== "mesh-go";
    const action = downgrade ? "downgraded" : "blocked";
    await this.options.db.insert(budgetEvents).values({
      id: randomUUID(),
      budgetId: rule.id,
      requestId: ctx.requestId,
      kind: action,
      createdAt: now,
    });
    this.options.publish({
      type: "budget.action",
      at: now,
      budgetId: rule.id,
      requestId: ctx.requestId,
      action,
    });
    return downgrade ? { downgradeTo: "mesh-go" } : { block: { reasonKey: "pro.budget.blocked" } };
  }

  /**
   * Called by `afterRequest`: `settleHistory` writes the real cost (it gets what was reserved for
   * each attempt, for attempts without usage), then this closes its reservations and raises the alerts that the new spend crossed.
   */
  settle(
    requestId: string,
    settleHistory: (reservedFor: (attempt: number) => number) => Promise<void>,
  ): Promise<void> {
    return this.lock.run(async () => {
      const { db } = this.options;
      const byAttempt = this.estimates.get(requestId);
      this.estimates.delete(requestId);
      await settleHistory((attempt) => {
        const a = byAttempt?.get(attempt);
        return a?.reserved ? a.micros : 0;
      });
      await db
        .update(budgetReservations)
        .set({ status: "settled" })
        .where(and(eq(budgetReservations.requestId, requestId), eq(budgetReservations.status, "open")));
      const ruleIds = this.rules.filter((r) => r.enabled && r.period !== "request").map((r) => r.id);
      if (ruleIds.length === 0) return;
      const now = this.now();
      const rate = this.rate();
      for (const rule of this.rules.filter((r) => ruleIds.includes(r.id))) {
        const start = periodStart(rule.period, now) as number;
        const spent = await this.spent(rule, start);
        const limit = this.limitUsd(rule, rate);
        const done = new Set(await this.alerted(rule.id, start));
        for (const threshold of rule.alertThresholds) {
          if (done.has(threshold) || spent * 100 < limit * threshold) continue;
          await db.insert(budgetEvents).values({
            id: randomUUID(),
            budgetId: rule.id,
            requestId,
            kind: "alert",
            threshold,
            periodStart: start,
            createdAt: now,
          });
          this.options.publish({
            type: "budget.alert",
            at: now,
            budgetId: rule.id,
            threshold,
            spentMicros: this.toRuleCurrency(rule, spent, rate),
            limitMicros: rule.limitMicros,
            currency: rule.currency,
          });
        }
      }
    });
  }

  /**
   * Called once at startup, before any request: every open reservation then belongs to a process
   * that stopped mid-request. One whose request reached history is settled; any other becomes
   * `orphaned` and keeps counting as spend in the period it was made.
   */
  async sweep(): Promise<void> {
    const { db } = this.options;
    const stale = await db
      .select({ id: budgetReservations.id, recorded: requests.id })
      .from(budgetReservations)
      .leftJoin(requests, eq(requests.id, budgetReservations.requestId))
      .where(
        // shortcut: assumes one process per database (the Desktop sidecar); a shared database needs an owner column.
        eq(budgetReservations.status, "open"),
      );
    for (const status of ["settled", "orphaned"] as const) {
      const ids = stale.filter((s) => (s.recorded !== null) === (status === "settled")).map((s) => s.id);
      if (ids.length > 0)
        await db.update(budgetReservations).set({ status }).where(inArray(budgetReservations.id, ids));
    }
  }
}
