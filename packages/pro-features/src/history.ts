import { randomUUID } from "node:crypto";
import type {
  RequestRecord,
  UsageAttempt,
  UsagePage,
  UsageQuery,
  UsageRow,
  UsageSummary,
  UsageSummaryQuery,
  UsageTotals,
} from "@openmesh/core";
import { type SqliteDb, sqliteSchema } from "@openmesh/db";
import { and, desc, eq, gte, inArray, lt, or, type SQL, sql } from "drizzle-orm";

const { requests, requestAttempts } = sqliteSchema;

/** Costs the Pro package worked out for one request, per attempt and in total (USD micros). */
export interface RequestCosts {
  attempts: number[];
  costMicros: number;
  savedMicros: number;
}

const encodeCursor = (createdAt: number, id: string): string =>
  Buffer.from(`${createdAt}:${id}`).toString("base64url");

function decodeCursor(cursor: string): { createdAt: number; id: string } | undefined {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  const cut = text.indexOf(":");
  const createdAt = Number(text.slice(0, cut));
  if (cut < 1 || !Number.isSafeInteger(createdAt)) return undefined;
  return { createdAt, id: text.slice(cut + 1) };
}

/** Persistent history (F2-02) and the usage queries of the Inspector API. */
export class HistoryStore {
  constructor(private readonly db: SqliteDb) {}

  /** Writes one request and its attempts (fallbacks included). */
  async record(record: RequestRecord, costs: RequestCosts): Promise<void> {
    const usage = record.usage ?? { inputTokens: 0, outputTokens: 0 };
    await this.db.insert(requests).values({
      id: record.requestId,
      createdAt: record.createdAt,
      client: record.client,
      virtualModelId: record.virtualModel,
      effort: record.effort,
      intent: record.intent,
      finalProvider: record.finalProvider ?? null,
      finalModel: record.finalModel ?? null,
      status: record.status,
      tokensIn: usage.inputTokens,
      tokensOut: usage.outputTokens,
      latencyMs: record.latencyMs,
      attemptsCount: record.attempts.length,
      costMicros: costs.costMicros,
      savedMicros: costs.savedMicros,
      budgetAction: record.budgetAction ?? null,
    });
    if (record.attempts.length === 0) return;
    await this.db.insert(requestAttempts).values(
      record.attempts.map((a, i) => ({
        id: randomUUID(),
        requestId: record.requestId,
        seq: a.seq,
        provider: a.provider,
        model: a.model,
        outcome: a.outcome,
        httpStatus: a.httpStatus ?? null,
        failureKind: a.outcome === "ok" ? null : a.outcome,
        latencyMs: a.latencyMs,
        tokensIn: a.usage?.inputTokens ?? 0,
        tokensOut: a.usage?.outputTokens ?? 0,
        costMicros: costs.attempts[i] ?? 0,
      })),
    );
  }

  async usage(query: UsageQuery): Promise<UsagePage> {
    const limit = query.limit ?? 50;
    const where: SQL[] = [];
    if (query.from !== undefined) where.push(gte(requests.createdAt, query.from));
    if (query.to !== undefined) where.push(lt(requests.createdAt, query.to));
    if (query.virtualModel) where.push(eq(requests.virtualModelId, query.virtualModel));
    if (query.provider) where.push(eq(requests.finalProvider, query.provider));
    if (query.status) where.push(eq(requests.status, query.status));
    if (query.cursor) {
      const c = decodeCursor(query.cursor);
      if (c) {
        const before = or(
          lt(requests.createdAt, c.createdAt),
          and(eq(requests.createdAt, c.createdAt), lt(requests.id, c.id)),
        );
        if (before) where.push(before);
      }
    }
    const rows = await this.db
      .select()
      .from(requests)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(requests.createdAt), desc(requests.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const attempts = page.length
      ? await this.db
          .select()
          .from(requestAttempts)
          .where(
            inArray(
              requestAttempts.requestId,
              page.map((r) => r.id),
            ),
          )
          .orderBy(requestAttempts.seq)
      : [];
    const byRequest = new Map<string, UsageAttempt[]>();
    for (const a of attempts) {
      const item: UsageAttempt = {
        seq: a.seq,
        provider: a.provider,
        model: a.model,
        outcome: a.outcome as UsageAttempt["outcome"],
        latencyMs: a.latencyMs,
        tokensIn: a.tokensIn,
        tokensOut: a.tokensOut,
        costMicros: a.costMicros,
      };
      if (a.httpStatus !== null) item.httpStatus = a.httpStatus;
      const list = byRequest.get(a.requestId) ?? [];
      list.push(item);
      byRequest.set(a.requestId, list);
    }
    const data = page.map((r): UsageRow => {
      const row: UsageRow = {
        requestId: r.id,
        createdAt: r.createdAt,
        client: r.client as UsageRow["client"],
        virtualModel: r.virtualModelId as UsageRow["virtualModel"],
        effort: r.effort as UsageRow["effort"],
        intent: r.intent as UsageRow["intent"],
        status: r.status as UsageRow["status"],
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        latencyMs: r.latencyMs,
        attemptsCount: r.attemptsCount,
        costMicros: r.costMicros,
        savedMicros: r.savedMicros,
        attempts: byRequest.get(r.id) ?? [],
      };
      if (r.finalProvider) row.finalProvider = r.finalProvider;
      if (r.finalModel) row.finalModel = r.finalModel;
      if (r.budgetAction) row.budgetAction = r.budgetAction as "blocked" | "downgraded";
      return row;
    });
    const last = page.at(-1);
    return rows.length > limit && last
      ? { data, nextCursor: encodeCursor(last.createdAt, last.id) }
      : { data };
  }

  async summary(query: UsageSummaryQuery): Promise<Omit<UsageSummary, "fx">> {
    const offsetSeconds = (query.tzOffsetMinutes ?? 0) * 60;
    const local = sql`(${requests.createdAt} / 1000) + ${offsetSeconds}`;
    const key: SQL<string> = {
      day: sql<string>`strftime('%Y-%m-%d', ${local}, 'unixepoch')`,
      month: sql<string>`strftime('%Y-%m', ${local}, 'unixepoch')`,
      provider: sql<string>`coalesce(${requests.finalProvider}, 'none')`,
      virtual_model: sql<string>`${requests.virtualModelId}`,
    }[query.groupBy];
    const where: SQL[] = [];
    if (query.from !== undefined) where.push(gte(requests.createdAt, query.from));
    if (query.to !== undefined) where.push(lt(requests.createdAt, query.to));
    const totalsOf = {
      requests: sql<number>`count(*)`.mapWith(Number),
      failed: sql<number>`sum(case when ${requests.status} = 'failed' then 1 else 0 end)`.mapWith(Number),
      tokensIn: sql<number>`coalesce(sum(${requests.tokensIn}), 0)`.mapWith(Number),
      tokensOut: sql<number>`coalesce(sum(${requests.tokensOut}), 0)`.mapWith(Number),
      costMicros: sql<number>`coalesce(sum(${requests.costMicros}), 0)`.mapWith(Number),
      savedMicros: sql<number>`coalesce(sum(${requests.savedMicros}), 0)`.mapWith(Number),
    };
    const groups = await this.db
      .select({ key: key.mapWith(String), ...totalsOf })
      .from(requests)
      .where(where.length ? and(...where) : undefined)
      .groupBy(key)
      .orderBy(key);
    const totals: UsageTotals = {
      requests: 0,
      failed: 0,
      tokensIn: 0,
      tokensOut: 0,
      costMicros: 0,
      savedMicros: 0,
    };
    for (const g of groups) {
      for (const field of Object.keys(totals) as (keyof UsageTotals)[]) totals[field] += g[field] ?? 0;
    }
    return { groupBy: query.groupBy, totals, groups: groups.map((g) => ({ ...g, failed: g.failed ?? 0 })) };
  }

  /** Settled spend since `since` (epoch ms), optionally limited to a provider or a virtual model. */
  async spentSince(
    since: number,
    filter: { provider?: string; virtualModel?: string } = {},
  ): Promise<number> {
    const where: SQL[] = [gte(requests.createdAt, since)];
    if (filter.provider) where.push(eq(requests.finalProvider, filter.provider));
    if (filter.virtualModel) where.push(eq(requests.virtualModelId, filter.virtualModel));
    const [row] = await this.db
      .select({ total: sql<number>`coalesce(sum(${requests.costMicros}), 0)`.mapWith(Number) })
      .from(requests)
      .where(and(...where));
    return row?.total ?? 0;
  }
}
