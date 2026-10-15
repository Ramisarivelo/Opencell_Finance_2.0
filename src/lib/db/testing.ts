import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Db } from "./index";
import { pushLocalSchema } from "./index";
import * as schema from "./schema";

/** Base PGlite en mémoire avec le schéma complet, pour les tests Vitest. */
export async function createTestDb(): Promise<Db> {
  const db = drizzle({ client: new PGlite(), schema, casing: "snake_case" });
  await pushLocalSchema(db);
  return db as unknown as Db;
}
