// Tables du module « billing ». Fichier détenu par ce module : ajoutez vos tables ici.
import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { ManualValues } from "@/modules/billing/engine/reference/manual";
export const billingCompletion = pgTable("billing_completion", {
  key: text().primaryKey(),
  projectCode: text(),
  customer: text().notNull(),
  values: jsonb().$type<ManualValues>().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedBy: text().notNull(),
});
