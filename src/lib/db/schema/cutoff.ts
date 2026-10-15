import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "./shared";

/**
 * Brouillon d'une écriture de cut-off, par action (PCA, FAE, AAE, CCA, FNP) et
 * mois de clôture. Remplace les fichiers JSON `data/cutoff/<ACTION>/<YYYY-MM>.json`.
 * `revision` sert au verrouillage optimiste (deux onglets / deux utilisateurs).
 */
export const cutoffDraft = pgTable(
  "cutoff_draft",
  {
    action: text().notNull(),
    month: text().notNull(),
    payload: jsonb().notNull(),
    revision: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.action, t.month] })],
);

/**
 * Registre d'idempotence des publications Pennylane (remplace pca.sqlite3 /
 * fae.sqlite3). `scope` identifie de façon stable l'écriture publiée ; un même
 * scope n'est jamais republié une fois `complete`.
 */
export const pennylanePublication = pgTable("pennylane_publication", {
  scope: text().primaryKey(),
  module: text().notNull(),
  fingerprint: text().notNull(),
  /** pending → created → complete */
  status: text().notNull(),
  remoteId: text(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  actor: text().notNull(),
  /** Préparation publiée (charge utile et catégories), pour reprendre sans recréer. */
  prepared: jsonb(),
  /** Avancement de la vérification / des affectations analytiques par lots. */
  progress: jsonb(),
});

/** Cache de lecture Pennylane (index de factures PCA, TTL court). */
export const pennylaneReadCache = pgTable("pennylane_read_cache", {
  key: text().primaryKey(),
  payload: jsonb().notNull(),
  fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * Extraction Pennylane longue (N+1 appels) traitée par lots bornés : l'état
 * de reprise reste côté serveur (les réponses Vercel sont limitées à 4,5 Mo)
 * et le navigateur relance le lot suivant jusqu'à la fin.
 */
export const cutoffExtractionJob = pgTable("cutoff_extraction_job", {
  id: uuid().primaryKey().defaultRandom(),
  action: text().notNull(),
  month: text().notNull(),
  /** running → done | failed */
  status: text().notNull(),
  phase: text().notNull(),
  state: jsonb().notNull(),
  progress: jsonb(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  actor: text().notNull(),
});
