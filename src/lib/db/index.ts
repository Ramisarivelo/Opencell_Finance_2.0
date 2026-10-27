import "server-only";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  PREDICTION_ARCHIVE_GUARDS_SQL,
  PREDICTION_JOB_GUARDS_SQL,
  PREDICTION_MONITORING_GUARDS_SQL,
} from "./prediction-guards";
import * as schema from "./schema";

/**
 * Accès base de données.
 *
 * - `DATABASE_URL` défini (Vercel + Neon) : pilote Neon serverless (WebSocket,
 *   transactions interactives disponibles).
 * - Sinon (développement local, tests) : PGlite, un Postgres embarqué stocké
 *   dans `.pglite/` (ou en mémoire si `PGLITE_MEMORY=1`). Le schéma Drizzle y est
 *   poussé automatiquement au premier accès.
 *
 * Toujours passer par `getDb()` : la connexion est créée paresseusement.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const globalForDb = globalThis as unknown as { __opencellDb?: Promise<Db> };

async function createNeonDb(url: string): Promise<Db> {
  const { Pool } = await import("@neondatabase/serverless");
  const { drizzle } = await import("drizzle-orm/neon-serverless");
  const pool = new Pool({ connectionString: url });
  return drizzle({ client: pool, schema, casing: "snake_case" }) as unknown as Db;
}

async function createLocalDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = process.env.PGLITE_MEMORY === "1" ? new PGlite() : new PGlite(".pglite");
  const db = drizzle({ client, schema, casing: "snake_case" });
  await pushLocalSchema(db);
  return db as unknown as Db;
}

/**
 * Synchronise le schéma Drizzle dans PGlite (développement et tests uniquement).
 *
 * `pushSchema` de drizzle-kit ignore `casing: "snake_case"` : on calcule donc
 * le différentiel entre le dernier instantané appliqué (mémorisé dans la base)
 * et le schéma courant, puis on exécute le SQL généré. En production (Neon),
 * le schéma est appliqué par les migrations versionnées (`drizzle/`).
 */
export async function pushLocalSchema(db: unknown) {
  const { sql } = await import("drizzle-orm");
  const api = await import("drizzle-kit/api");
  const local = db as { execute: (query: ReturnType<typeof sql>) => Promise<{ rows: unknown[] }> };
  await local.execute(
    sql`create table if not exists "__local_schema" (id int primary key, snapshot jsonb not null)`,
  );
  const { rows } = await local.execute(sql`select snapshot from "__local_schema" where id = 1`);
  const previous =
    (rows[0] as { snapshot?: ReturnType<typeof api.generateDrizzleJson> } | undefined)?.snapshot ??
    api.generateDrizzleJson({}, undefined, undefined, "snake_case");
  const current = api.generateDrizzleJson(schema, previous.id, undefined, "snake_case");
  const statements = await api.generateMigration(previous, current);
  for (const statement of statements) await local.execute(sql.raw(statement));
  for (const guards of [
    PREDICTION_ARCHIVE_GUARDS_SQL,
    PREDICTION_JOB_GUARDS_SQL,
    PREDICTION_MONITORING_GUARDS_SQL,
  ])
    for (const guard of guards.split("--> statement-breakpoint")) {
      if (guard.trim()) await local.execute(sql.raw(guard));
    }
  await local.execute(
    sql`insert into "__local_schema" (id, snapshot) values (1, ${JSON.stringify(current)}::jsonb)
        on conflict (id) do update set snapshot = excluded.snapshot`,
  );
}

export function getDb(): Promise<Db> {
  if (!globalForDb.__opencellDb) {
    const url = process.env.DATABASE_URL;
    if (!url && process.env.VERCEL) {
      throw new Error("DATABASE_URL absent : connectez la base Neon au projet Vercel.");
    }
    globalForDb.__opencellDb = url ? createNeonDb(url) : createLocalDb();
  }
  return globalForDb.__opencellDb;
}

export { schema };
