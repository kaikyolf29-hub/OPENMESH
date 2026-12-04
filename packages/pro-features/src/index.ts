import type {
  InspectorEvent,
  OpenMeshConfig,
  PriceEntry,
  ProInspector,
  ProPlugin,
  RequestRecord,
  Router,
  RouterHooks,
} from "@openmesh/core";
import { type OpenSqlite, openSqlite } from "@openmesh/db";
import { BudgetEngine } from "./budget.js";
import { ProError } from "./errors.js";
import { StatefulFailover } from "./failover.js";
import { FxCache } from "./fx.js";
import { HistoryStore, type RequestCosts } from "./history.js";
import { LicenseManager } from "./license.js";
import { DEFAULT_REFERENCE_MODEL, PRICE_SEED, PriceBook, type ReferenceModel } from "./pricing.js";

export * from "./budget.js";
export * from "./errors.js";
export * from "./failover.js";
export * from "./fx.js";
export * from "./history.js";
export * from "./license.js";
export * from "./license-token.js";
export * from "./pricing.js";

export interface ProOptions {
  /** SQLite file in the app's data folder, or `:memory:` (tests). */
  dbPath: string;
  license: { publicKey: string; serverUrl: string; fingerprint?: () => string };
  prices?: readonly PriceEntry[];
  /** Model whose price measures what free and local answers saved. */
  referenceModel?: ReferenceModel;
  /** Network calls (FX rate, license server). */
  fetcher?: typeof fetch;
  now?: () => number;
}

export interface Pro extends ProPlugin {
  database: OpenSqlite;
  license: LicenseManager;
  budget: BudgetEngine;
  history: HistoryStore;
  prices: PriceBook;
  close(): void;
}

/** Works out what each attempt cost and what free or local answers saved, in USD micros. */
export function requestCosts(
  record: RequestRecord,
  config: OpenMeshConfig | undefined,
  prices: PriceBook,
  reference: ReferenceModel,
): RequestCosts {
  const tierOf = (provider: string) =>
    config?.credentials.find((c) => c.provider === provider)?.tier ?? "paid";
  const costs: RequestCosts = { attempts: [], costMicros: 0, savedMicros: 0 };
  for (const a of record.attempts) {
    const paid = tierOf(a.provider) === "paid";
    const cost = paid && a.usage ? prices.tokenCost(a.provider, a.model, a.usage, record.createdAt) : 0;
    costs.attempts.push(cost);
    costs.costMicros += cost;
    if (!paid && a.outcome === "ok" && a.usage)
      costs.savedMicros += prices.tokenCost(reference.provider, reference.model, a.usage, record.createdAt);
  }
  return costs;
}

/**
 * OpenMesh Pro for the local server (`startServer({ pro })`): history and costs, spending cap,
 * stateful failover and the Pro part of the Inspector API. Every hook is a no-op while the
 * license is not active, so activating at runtime turns Pro on without a restart.
 */
export async function createPro(options: ProOptions): Promise<Pro> {
  const now = options.now ?? Date.now;
  const fetcher = options.fetcher ?? fetch;
  const database = openSqlite(options.dbPath);
  const { db } = database;
  let publish: (event: InspectorEvent) => void = () => {};
  let config: OpenMeshConfig | undefined;
  let router: Router | undefined;

  const prices = new PriceBook(options.prices ?? PRICE_SEED);
  const fx = new FxCache(db, fetcher, now);
  const history = new HistoryStore(db);
  const budget = new BudgetEngine({ db, prices, fx, now, publish: (e) => publish(e) });
  const failover = new StatefulFailover({
    db,
    now,
    config: () => config as OpenMeshConfig,
    router: () => router,
  });
  const license = new LicenseManager({ db, now, fetcher, ...options.license, publish: (e) => publish(e) });
  const reference = options.referenceModel ?? DEFAULT_REFERENCE_MODEL;

  await Promise.all([fx.load(), budget.load(), license.load()]);
  await budget.sweep();
  const check = () => void license.refresh().catch(() => undefined);
  check();
  const timer = setInterval(check, 60 * 60 * 1000);
  timer.unref();

  const active = () => license.isActive();
  const hooks: RouterHooks = {
    beforeAttempt: (ctx) => (active() ? budget.preflight(ctx) : Promise.resolve("proceed")),
    onStreamFailure: (ctx) => (active() && config ? failover.plan(ctx) : Promise.resolve(undefined)),
    async afterRequest(record) {
      if (!active()) return;
      const costs = requestCosts(record, config, prices, reference);
      record.costMicros = costs.costMicros;
      record.savedMicros = costs.savedMicros;
      await budget.settle(record.requestId, () => history.record(record, costs));
    },
  };

  const requirePro = () => {
    if (!active()) throw new ProError(402, "pro_required", "pro.error.required");
  };
  const inspector: ProInspector = {
    async usage(query) {
      requirePro();
      return history.usage(query);
    },
    async summary(query) {
      requirePro();
      const summary = await history.summary(query);
      const rate = await fx.usdToBrl();
      return rate ? { ...summary, fx: { usdToBrl: rate.usdToBrl, fetchedAt: rate.fetchedAt } } : summary;
    },
    async budgets() {
      requirePro();
      return budget.states();
    },
    async setBudgets(rules) {
      requirePro();
      return budget.replace(rules);
    },
    license: async () => license.status(),
    activateLicense: (key) => license.activate(key),
    isActive: active,
  };

  return {
    hooks,
    inspector,
    attach(ctx) {
      router = ctx.router;
      config = ctx.config;
      publish = ctx.publish;
    },
    database,
    license,
    budget,
    history,
    prices,
    close() {
      clearInterval(timer);
      database.close();
    },
  };
}
