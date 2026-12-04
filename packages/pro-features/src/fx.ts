import type { SqliteDb } from "@openmesh/db";
import { sqliteSchema } from "@openmesh/db";
import { eq } from "drizzle-orm";

/** ECB reference rates, no key needed: https://frankfurter.dev */
export const FX_URL = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=BRL";
const TTL_MS = 12 * 60 * 60 * 1000;

export interface FxRate {
  usdToBrl: number;
  fetchedAt: number;
}

/**
 * USD to BRL rate with a 12 h cache in `fx_rates`. When the network fails, the last stored rate
 * is used; with none stored, `undefined` (BRL budgets are then skipped, see BudgetEngine).
 */
export class FxCache {
  private memo: FxRate | undefined;
  private inflight: Promise<FxRate | undefined> | undefined;

  constructor(
    private readonly db: SqliteDb,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** Last known rate without touching the network. */
  cached(): FxRate | undefined {
    return this.memo;
  }

  async load(): Promise<FxRate | undefined> {
    const [row] = await this.db
      .select()
      .from(sqliteSchema.fxRates)
      .where(eq(sqliteSchema.fxRates.currency, "BRL"));
    if (row) this.memo = { usdToBrl: row.rateToUsd, fetchedAt: row.fetchedAt };
    return this.memo;
  }

  async usdToBrl(): Promise<FxRate | undefined> {
    if (this.memo && this.now() - this.memo.fetchedAt < TTL_MS) return this.memo;
    this.inflight ??= this.refresh().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async refresh(): Promise<FxRate | undefined> {
    try {
      const res = await this.fetcher(FX_URL, { signal: AbortSignal.timeout(5000), redirect: "error" });
      if (!res.ok) return this.memo;
      const body = (await res.json()) as { rates?: { BRL?: unknown } };
      const rate = body.rates?.BRL;
      if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return this.memo;
      this.memo = { usdToBrl: rate, fetchedAt: this.now() };
      await this.db
        .insert(sqliteSchema.fxRates)
        .values({ currency: "BRL", rateToUsd: rate, fetchedAt: this.memo.fetchedAt })
        .onConflictDoUpdate({
          target: sqliteSchema.fxRates.currency,
          set: { rateToUsd: rate, fetchedAt: this.memo.fetchedAt },
        });
      return this.memo;
    } catch {
      return this.memo;
    }
  }
}
