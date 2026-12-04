import { PGlite } from "@electric-sql/pglite";
import { eq, getTableName, is, Table } from "drizzle-orm";
import { getTableConfig as pgConfig } from "drizzle-orm/pg-core";
import { drizzle as pgliteDrizzle } from "drizzle-orm/pglite";
import { getTableConfig as sqliteConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { migratePg, openSqlite, pgSchema, sqliteSchema } from "../src/index.js";

type Shape = Record<string, string[]>;

function shape(
  schema: Record<string, unknown>,
  config: (t: never) => { columns: { name: string }[] },
): Shape {
  const out: Shape = {};
  for (const value of Object.values(schema)) {
    if (!is(value, Table)) continue;
    out[getTableName(value)] = config(value as never)
      .columns.map((c) => c.name)
      .sort();
  }
  return out;
}

const sqliteShape = shape(sqliteSchema, sqliteConfig as never);
const pgShape = shape(pgSchema, pgConfig as never);

const ARCHITECTURE_TABLES = [
  "users",
  "licenses",
  "license_activations",
  "api_keys",
  "provider_credentials",
  "routing_profiles",
  "routing_candidates",
  "quota_state",
  "requests",
  "request_attempts",
  "failover_checkpoints",
  "price_table",
  "fx_rates",
  "budgets",
  "budget_reservations",
  "budget_events",
  "media_jobs",
  "settings",
];

describe("schema", () => {
  it("has every table of ARCHITECTURE.md section 7", () => {
    expect(Object.keys(sqliteShape).sort()).toEqual([...ARCHITECTURE_TABLES].sort());
  });

  it("has the same tables and columns in SQLite and Postgres", () => {
    expect(pgShape).toEqual(sqliteShape);
  });
});

describe("SQLite migrations", () => {
  it("create every table and column of the schema, once", () => {
    const { raw, close } = openSqlite(":memory:");
    try {
      for (const [table, columns] of Object.entries(sqliteShape)) {
        const rows = raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        expect(rows.map((r) => r.name).sort(), table).toEqual(columns);
      }
      const indexes = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as {
        name: string;
      }[];
      expect(indexes.map((i) => i.name)).toEqual(
        expect.arrayContaining([
          "requests_user_created",
          "request_attempts_request",
          "budget_reservations_status",
          "media_jobs_status",
        ]),
      );
    } finally {
      close();
    }
  });

  it("reopening an existing file applies nothing twice and keeps data", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const file = join(mkdtempSync(join(tmpdir(), "openmesh-db-")), "pro.db");
    const first = openSqlite(file);
    await first.db.insert(sqliteSchema.settings).values({ key: "locale", value: "pt" });
    first.close();
    const second = openSqlite(file);
    try {
      const rows = await second.db
        .select()
        .from(sqliteSchema.settings)
        .where(eq(sqliteSchema.settings.key, "locale"));
      expect(rows).toEqual([{ userId: "", key: "locale", value: "pt" }]);
      const applied = second.raw.prepare("SELECT count(*) AS n FROM openmesh_migrations").get() as {
        n: number;
      };
      expect(applied.n).toBe(1);
    } finally {
      second.close();
    }
  });
});

async function checkPg(db: Parameters<typeof migratePg>[0], columnsOf: (table: string) => Promise<string[]>) {
  expect((await migratePg(db)).length).toBeGreaterThan(0);
  expect(await migratePg(db)).toEqual([]);
  for (const [table, columns] of Object.entries(pgShape)) {
    expect((await columnsOf(table)).sort(), table).toEqual(columns);
  }
}

const columnsSql = "SELECT column_name FROM information_schema.columns WHERE table_name = $1";

describe("SQLite batch", () => {
  it("writes all or nothing", async () => {
    const { db, close } = openSqlite(":memory:");
    const row = { key: "locale", value: "pt" };
    // The second insert breaks the primary key, so the first must not stay.
    await expect(
      db.batch([db.insert(sqliteSchema.settings).values(row), db.insert(sqliteSchema.settings).values(row)]),
    ).rejects.toThrow();
    expect(await db.select().from(sqliteSchema.settings)).toEqual([]);
    await db.batch([db.insert(sqliteSchema.settings).values(row)]);
    expect(await db.select().from(sqliteSchema.settings)).toHaveLength(1);
    close();
  });
});

// Booting PGlite (WASM) takes over 5 s on a busy CI runner, like the license service tests.
describe("Postgres migrations", { timeout: 30_000 }, () => {
  it("run on PGlite (Postgres in WASM)", async () => {
    const client = new PGlite();
    try {
      const db = pgliteDrizzle(client);
      await checkPg(db as never, async (table) =>
        (await client.query<{ column_name: string }>(columnsSql, [table])).rows.map((r) => r.column_name),
      );
    } finally {
      await client.close();
    }
  });

  // CI sets this to a Postgres service container.
  const url = process.env.OPENMESH_TEST_PG_URL;
  it.runIf(Boolean(url))("run on a real Postgres server", async () => {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pool = new Pool({ connectionString: url });
    try {
      await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      await checkPg(drizzle(pool) as never, async (table) =>
        (await pool.query<{ column_name: string }>(columnsSql, [table])).rows.map((r) => r.column_name),
      );
    } finally {
      await pool.end();
    }
  });
});
