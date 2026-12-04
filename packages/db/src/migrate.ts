export interface Migration {
  tag: string;
  statements: string[];
}

/** Bookkeeping table, the same in both dialects. */
export const MIGRATIONS_TABLE = "openmesh_migrations";

export const CREATE_MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (tag text PRIMARY KEY NOT NULL, applied_at bigint NOT NULL)`;

/** Migrations not applied yet, in order. */
export function pending(all: readonly Migration[], applied: ReadonlySet<string>): Migration[] {
  return all.filter((m) => !applied.has(m.tag));
}
