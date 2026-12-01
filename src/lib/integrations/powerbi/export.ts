import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db";

/**
 * Export HTTPS (port 443) des vues lues par Power BI, pour les réseaux qui bloquent le port PostgreSQL 5432.
 * Power BI lit ces pages JSON avec le connecteur Web ; l'accès est protégé par un jeton porteur
 * (`POWERBI_EXPORT_TOKEN`), pas par la session Microsoft. Seules les vues ci-dessous sont exposées.
 */

export type ExportDataset = {
  /** Vue (ou table) lue : liste blanche, jamais un nom fourni par l'appelant. */
  view: string;
  /** Colonnes de tri : ordre déterministe, indispensable à la pagination. */
  orderBy: readonly string[];
};

export const EXPORT_DATASETS: Record<string, ExportDataset> = {
  billing_revenue_active: {
    view: "billing_revenue_active",
    orderBy: ["closing_month", "scenario", "line_no"],
  },
  overdue_payment_date: {
    view: "overdue_payment_date_powerbi",
    orderBy: ["company_id", "pennylane_invoice_id", "invoice_line_id"],
  },
  overdue_correction: { view: "overdue_correction_powerbi", orderBy: ["company_id", "invoice_id"] },
  fae_accrual: { view: "fae_accrual_active", orderBy: ["closing_month", "line_no", "id"] },
  end_customer: { view: "end_customer_powerbi", orderBy: ["name", "id"] },
  billable_customer: { view: "billable_customer_powerbi", orderBy: ["name", "id"] },
  billing_line: {
    view: "billing_line_powerbi",
    orderBy: ["end_customer", "kind", "long_code", "product", "id"],
  },
  pennylane_invoice: { view: "pennylane_invoice_powerbi", orderBy: ["company_id", "invoice_id"] },
  pennylane_invoice_line: { view: "pennylane_invoice_line_powerbi", orderBy: ["company_id", "line_id"] },
  pennylane_customer: { view: "pennylane_customer_powerbi", orderBy: ["company_id", "customer_id"] },
  pennylane_invoice_category: {
    view: "pennylane_invoice_category_powerbi",
    orderBy: ["company_id", "invoice_id", "category_id"],
  },
  customer_invoices: {
    view: "pennylane_customer_invoice_powerbi",
    orderBy: ["company_id", "invoice_id", "line_id", "category_id"],
  },
  pennylane_invoice_line_category: {
    view: "pennylane_invoice_line_category_powerbi",
    orderBy: ["company_id", "line_id", "category_group_id", "category_id"],
  },
};

export const DEFAULT_PAGE_SIZE = 2000;
export const MAX_PAGE_SIZE = 5000;
/** Vercel limite la réponse d'une fonction à 4,5 Mo : marge de sécurité. */
export const MAX_BODY_BYTES = 4_000_000;
/** Longueur minimale du jeton (32 octets aléatoires en hexadécimal = 64 caractères). */
export const MIN_TOKEN_LENGTH = 32;

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Compare l'en-tête `Authorization: Bearer …` au jeton configuré, en temps constant. */
export function isValidExportToken(header: string | null, expected: string | null | undefined): boolean {
  if (!expected || expected.length < MIN_TOKEN_LENGTH) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  if (!match) return false;
  return timingSafeEqual(digest(match[1]), digest(expected));
}

export type PageRequest = { offset: number; limit: number };

/** Valide `offset` et `limit` (entiers, bornés). `null` si invalide. */
export function parsePageRequest(params: URLSearchParams): PageRequest | null {
  const read = (name: string, fallback: number) => {
    const raw = params.get(name);
    if (raw === null || raw === "") return fallback;
    return /^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN;
  };
  const offset = read("offset", 0);
  const limit = read("limit", DEFAULT_PAGE_SIZE);
  if (Number.isNaN(offset) || Number.isNaN(limit) || limit < 1 || limit > MAX_PAGE_SIZE) return null;
  return { offset, limit };
}

export type ExportPage = {
  rows: Record<string, unknown>[];
  /** Décalage de la page suivante, `null` à la dernière page. */
  next: number | null;
};

/**
 * Une page de lignes en JSON. `row_to_json` garde l'ordre des colonnes, écrit les dates en `AAAA-MM-JJ`
 * (sans décalage de fuseau) et les montants en nombres exacts. Une ligne de plus que demandé est lue
 * pour savoir s'il existe une page suivante.
 */
export async function fetchExportPage(
  db: Db,
  dataset: ExportDataset,
  request: PageRequest,
): Promise<ExportPage> {
  const order = sql.join(
    dataset.orderBy.map((column) => sql.identifier(column)),
    sql`, `,
  );
  const result = (await db.execute(
    sql`select row_to_json(t) as r from (
      select * from ${sql.identifier(dataset.view)} order by ${order} limit ${request.limit + 1} offset ${request.offset}
    ) t`,
  )) as unknown as { rows: { r: Record<string, unknown> }[] };
  const all = result.rows.map((row) => row.r);
  const hasMore = all.length > request.limit;
  return {
    rows: hasMore ? all.slice(0, request.limit) : all,
    next: hasMore ? request.offset + request.limit : null,
  };
}
