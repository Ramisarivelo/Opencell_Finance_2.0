import { inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { pennylaneReadCache } from "@/lib/db/schema/cutoff";
import { sortedJson } from "./cutoff-publication-registry";
import type { PennylaneReader } from "./cutoff-types";

/**
 * Cache de lecture Pennylane en base (port de `pca_read_cache.py`).
 *
 * Une ligne par facture : les lignes et l'analytique d'une facture ne sont
 * relues que si l'entrée a plus de 10 minutes ET que le journal des
 * modifications (`/changelogs/customer_invoices`) signale un changement,
 * ou si l'entrée a plus de 24 heures. L'empreinte de l'en-tête de facture
 * invalide l'entrée si l'en-tête a changé. Aucun repli silencieux : si le
 * changelog est indisponible, les entrées expirées sont relues.
 */

export const CACHE_TTL_MS = 10 * 60 * 1000;
export const CACHE_FULL_REFRESH_MS = 24 * 60 * 60 * 1000;

export type CacheRow<T> = { payload: T; fetchedAt: number };

const CHUNK = 500;

export async function readCacheMany<T>(db: Db, keys: string[]): Promise<Map<string, CacheRow<T>>> {
  const result = new Map<string, CacheRow<T>>();
  for (let i = 0; i < keys.length; i += CHUNK) {
    const rows = await db
      .select()
      .from(pennylaneReadCache)
      .where(inArray(pennylaneReadCache.key, keys.slice(i, i + CHUNK)));
    for (const row of rows) {
      result.set(row.key, { payload: row.payload as T, fetchedAt: row.fetchedAt.getTime() });
    }
  }
  return result;
}

export async function writeCacheMany(
  db: Db,
  rows: { key: string; payload: unknown; fetchedAt: number }[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 200) {
    const values = rows.slice(i, i + 200).map((row) => ({
      key: row.key,
      payload: row.payload as object,
      fetchedAt: new Date(row.fetchedAt),
    }));
    await db
      .insert(pennylaneReadCache)
      .values(values)
      .onConflictDoUpdate({
        target: pennylaneReadCache.key,
        set: { payload: sql`excluded.payload`, fetchedAt: sql`excluded.fetched_at` },
      });
  }
}

/** Empreinte stable d'un en-tête de facture. */
export async function fingerprintOf(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(sortedJson(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Identifiants de factures modifiés depuis `sinceMs`, ou `null` si le journal
 * est indisponible ou incomplet (les entrées expirées sont alors relues).
 */
export async function changedInvoiceIds(
  reader: PennylaneReader,
  sinceMs: number,
): Promise<Set<string> | null> {
  const changed = new Set<string>();
  const cursors = new Set<string>();
  let params: Record<string, string | number> = {
    limit: 1000,
    start_date: new Date(sinceMs - 5 * 60 * 1000).toISOString(),
  };
  try {
    for (let page = 0; page < 100; page++) {
      const payload = await reader.get<{
        items?: { id?: unknown; operation?: string }[];
        has_more?: boolean;
        next_cursor?: string | null;
      }>("/changelogs/customer_invoices", params);
      if (!payload || !Array.isArray(payload.items) || typeof payload.has_more !== "boolean") return null;
      for (const event of payload.items) {
        if (event?.id === undefined || event.id === null) return null;
        if (!["insert", "update", "delete"].includes(String(event.operation))) return null;
        changed.add(String(event.id));
      }
      if (!payload.has_more) return changed;
      const cursor = payload.next_cursor;
      if (!cursor || cursors.has(String(cursor))) return null;
      cursors.add(String(cursor));
      params = { limit: 1000, cursor: String(cursor) };
    }
  } catch {
    return null;
  }
  return null;
}
