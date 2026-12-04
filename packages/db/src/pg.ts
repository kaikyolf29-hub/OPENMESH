import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { CREATE_MIGRATIONS_TABLE, MIGRATIONS_TABLE, pending } from "./migrate.js";
import { PG_MIGRATIONS } from "./migrations.generated.js";

/** Applies every pending Postgres migration in one transaction (any Drizzle Postgres driver). */
export async function migratePg<S extends Record<string, unknown>>(
  db: PgDatabase<PgQueryResultHKT, S>,
): Promise<string[]> {
  await db.execute(sql.raw(CREATE_MIGRATIONS_TABLE));
  const result = await db.execute<{ tag: string }>(sql.raw(`SELECT tag FROM ${MIGRATIONS_TABLE}`));
  const rows = (Array.isArray(result) ? result : (result as { rows: { tag: string }[] }).rows) as {
    tag: string;
  }[];
  const todo = pending(PG_MIGRATIONS, new Set(rows.map((r) => r.tag)));
  if (todo.length === 0) return [];
  await db.transaction(async (tx) => {
    for (const migration of todo) {
      for (const statement of migration.statements) await tx.execute(sql.raw(statement));
      await tx.execute(
        sql`INSERT INTO ${sql.raw(MIGRATIONS_TABLE)} (tag, applied_at) VALUES (${migration.tag}, ${Date.now()})`,
      );
    }
  });
  return todo.map((m) => m.tag);
}
