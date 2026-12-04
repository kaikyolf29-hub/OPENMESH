import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { drizzle, type SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { CREATE_MIGRATIONS_TABLE, MIGRATIONS_TABLE, pending } from "./migrate.js";
import { SQLITE_MIGRATIONS } from "./migrations.generated.js";
import * as schema from "./schema/sqlite.js";

export type SqliteDb = SqliteRemoteDatabase<typeof schema>;

export interface OpenSqlite {
  db: SqliteDb;
  /**
   * The underlying synchronous connection. Code that must check and write without another
   * request slipping in between (the spending cap) runs its statements here in one go.
   */
  raw: DatabaseSync;
  close(): void;
}

/** Applies every pending migration in one transaction. Safe to call on every start. */
export function migrateSqlite(raw: DatabaseSync): string[] {
  raw.exec(CREATE_MIGRATIONS_TABLE);
  const rows = raw.prepare(`SELECT tag FROM ${MIGRATIONS_TABLE}`).all() as { tag: string }[];
  const todo = pending(SQLITE_MIGRATIONS, new Set(rows.map((r) => r.tag)));
  if (todo.length === 0) return [];
  raw.exec("BEGIN IMMEDIATE");
  try {
    const mark = raw.prepare(`INSERT INTO ${MIGRATIONS_TABLE} (tag, applied_at) VALUES (?, ?)`);
    for (const migration of todo) {
      for (const statement of migration.statements) raw.exec(statement);
      mark.run(migration.tag, Date.now());
    }
    raw.exec("COMMIT");
  } catch (err) {
    raw.exec("ROLLBACK");
    throw err;
  }
  return todo.map((m) => m.tag);
}

/**
 * Opens (or creates) the local database, migrates it, and wraps it in Drizzle. `:memory:` works
 * for tests. Uses Node's built-in SQLite, so the Desktop Core needs no native module.
 */
export function openSqlite(path: string): OpenSqlite {
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA journal_mode = WAL");
  raw.exec("PRAGMA busy_timeout = 5000");
  migrateSqlite(raw);
  // https://orm.drizzle.team/docs/connect-drizzle-proxy
  const db = drizzle(
    async (sql, params, method) => {
      const statement = raw.prepare(sql);
      const args = params as SQLInputValue[];
      if (method === "run") {
        statement.run(...args);
        return { rows: [] };
      }
      statement.setReturnArrays(true);
      if (method === "get") {
        const row = statement.get(...args) as unknown[] | undefined;
        return { rows: row ?? [] };
      }
      return { rows: statement.all(...args) as unknown as unknown[][] };
    },
    { schema },
  );
  return { db, raw, close: () => raw.close() };
}
