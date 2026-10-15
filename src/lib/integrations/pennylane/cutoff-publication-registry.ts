import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { pennylanePublication } from "@/lib/db/schema/cutoff";

/**
 * Registre d'idempotence des publications Pennylane (port de la table SQLite
 * `publication` de `pca_publishing.py`), en Postgres pour être partagé entre
 * utilisateurs et instances Vercel.
 */

export type PublicationStatus = "pending" | "created" | "complete";

export type PublicationRecord = {
  scope: string;
  module: string;
  fingerprint: string;
  status: PublicationStatus;
  remoteId: string | null;
  actor: string;
  prepared: unknown;
  progress: unknown;
};

export type PendingInsert = {
  scope: string;
  module: string;
  fingerprint: string;
  actor: string;
  prepared: unknown;
};

export interface PublicationRegistry {
  get(scope: string): Promise<PublicationRecord | null>;
  /**
   * Réserve le périmètre de façon atomique. Retourne `inserted: false` et
   * l'enregistrement existant si un autre envoi l'a déjà réservé.
   */
  insertPending(input: PendingInsert): Promise<{ inserted: boolean; record: PublicationRecord }>;
  markCreated(scope: string, remoteId: string): Promise<void>;
  markComplete(scope: string): Promise<void>;
  saveProgress(scope: string, progress: unknown): Promise<void>;
  remove(scope: string): Promise<void>;
}

function toRecord(row: typeof pennylanePublication.$inferSelect): PublicationRecord {
  return {
    scope: row.scope,
    module: row.module,
    fingerprint: row.fingerprint,
    status: row.status as PublicationStatus,
    remoteId: row.remoteId ?? null,
    actor: row.actor,
    prepared: row.prepared ?? null,
    progress: row.progress ?? null,
  };
}

export function dbPublicationRegistry(db: Db): PublicationRegistry {
  const get = async (scope: string) => {
    const rows = await db.select().from(pennylanePublication).where(eq(pennylanePublication.scope, scope));
    return rows[0] ? toRecord(rows[0]) : null;
  };
  return {
    get,
    async insertPending(input) {
      // INSERT … ON CONFLICT DO NOTHING : deux envois concurrents ne peuvent pas réserver tous deux.
      const inserted = await db
        .insert(pennylanePublication)
        .values({
          scope: input.scope,
          module: input.module,
          fingerprint: input.fingerprint,
          status: "pending",
          remoteId: null,
          actor: input.actor,
          prepared: input.prepared as object,
          progress: null,
        })
        .onConflictDoNothing({ target: pennylanePublication.scope })
        .returning({ scope: pennylanePublication.scope });
      const record = await get(input.scope);
      if (!record) throw new Error("Réservation de publication introuvable après insertion.");
      return { inserted: inserted.length === 1, record };
    },
    async markCreated(scope, remoteId) {
      await db
        .update(pennylanePublication)
        .set({ status: "created", remoteId, updatedAt: new Date() })
        .where(eq(pennylanePublication.scope, scope));
    },
    async markComplete(scope) {
      await db
        .update(pennylanePublication)
        .set({ status: "complete", updatedAt: new Date() })
        .where(eq(pennylanePublication.scope, scope));
    },
    async saveProgress(scope, progress) {
      await db
        .update(pennylanePublication)
        .set({ progress: progress as object, updatedAt: new Date() })
        .where(eq(pennylanePublication.scope, scope));
    },
    async remove(scope) {
      await db.delete(pennylanePublication).where(eq(pennylanePublication.scope, scope));
    },
  };
}

/** JSON à clés triées (équivalent de `json.dumps(..., sort_keys=True)`). */
export function sortedJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${sortedJson(v)}`).join(",")}}`;
}

export function publicationFingerprint(prepared: unknown): string {
  return createHash("sha256").update(sortedJson(prepared), "utf8").digest("hex");
}

export function publicationScope(
  baseUrl: string,
  companyId: string,
  cutoffType: string,
  date: string,
): string {
  return `${baseUrl}|${companyId}|${cutoffType}|${date}`;
}
