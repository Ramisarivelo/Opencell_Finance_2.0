import { diffDays, type IsoDate, isIsoDate } from "@/lib/core/dates";
import { D, type Dec } from "@/lib/core/money";
import { PennylaneApiError } from "./client";

/**
 * Lecture des factures clients échues dans Pennylane API v2
 * (`GET /customer_invoices`) pour le module « Factures en retard ».
 *
 * Filtrage côté serveur : échéance antérieure à aujourd'hui, statut ni payé ni
 * annulé, et, en synchronisation incrémentale, `updated_at` postérieur au
 * filigrane. Un second contrôle local écarte tout ce que le filtre laisserait
 * passer (brouillon, avoir, archivée, solde nul…). Le client et les lignes ne
 * sont lus que pour les factures retenues.
 *
 * Hypothèse à vérifier sur le tenant réel : les champs filtrables `deadline`,
 * `updated_at` et `status` de `/customer_invoices`. Si Pennylane refuse le
 * filtre `status` (HTTP 400), la lecture est relancée sans lui : le contrôle
 * local suffit à rester exact.
 */

export type PennylaneGetter = {
  get<T = unknown>(
    path: string,
    params?: Record<string, string | number | boolean | undefined | null>,
  ): Promise<T>;
};

type Raw = Record<string, unknown>;

/** Statuts Pennylane qui sortent une facture des retards (filtre serveur et contrôle local). */
export const CLOSED_STATUSES = ["paid", "cancelled", "canceled", "draft", "archived", "proforma"] as const;

export type FilterClause = { field: string; operator: string; value: string | string[] };

export type ListFilterOptions =
  /** Synchronisation complète : toutes les factures échues et ouvertes. */
  | { kind: "all"; today: IsoDate; statusFilter?: boolean; broad?: boolean }
  /** Factures devenues échues depuis `dueFrom` (sans modification côté Pennylane). */
  | { kind: "due"; today: IsoDate; dueFrom: IsoDate; statusFilter?: boolean; broad?: boolean }
  /**
   * Factures modifiées depuis le filigrane, quel que soit leur statut : c'est ce
   * qui révèle un paiement, une annulation ou un report d'échéance à retirer.
   */
  | { kind: "updated"; updatedSince: string; today?: IsoDate; broad?: boolean };

/**
 * Filtre `filter=` de `GET /customer_invoices` (tableau JSON de clauses).
 * Mode `broad` (repli si Pennylane refuse `deadline`, `updated_at` ou `status`) : seul
 * le champ `date` est filtré, le contrôle local fait le tri — plus de lectures, même résultat.
 */
export function listFilter(options: ListFilterOptions): string {
  if (options.broad) {
    return JSON.stringify(options.today ? [{ field: "date", operator: "lteq", value: options.today }] : []);
  }
  if (options.kind === "updated") {
    return JSON.stringify([{ field: "updated_at", operator: "gteq", value: options.updatedSince }]);
  }
  const clauses: FilterClause[] = [{ field: "deadline", operator: "lt", value: options.today }];
  if (options.kind === "due") clauses.push({ field: "deadline", operator: "gteq", value: options.dueFrom });
  if (options.statusFilter !== false) {
    clauses.push({ field: "status", operator: "not_in", value: [...CLOSED_STATUSES] });
  }
  return JSON.stringify(clauses);
}

export type PageResult = { items: Raw[]; next: string | null };

/** Lit une page de liste et valide l'enveloppe (curseur, doublons de curseur). */
export async function readPage(
  reader: PennylaneGetter,
  path: string,
  params: Record<string, string | number>,
  cursor: string | null,
  seenCursors: Set<string>,
): Promise<PageResult> {
  const page = await reader.get<Raw>(path, { limit: 100, ...params, ...(cursor ? { cursor } : {}) });
  if (!page || typeof page !== "object" || Array.isArray(page) || !Array.isArray(page.items)) {
    throw new Error(`Réponse Pennylane illisible : ${path}`);
  }
  const items = page.items as unknown[];
  if (items.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error(`Ligne invalide dans la réponse Pennylane : ${path}`);
  }
  const next = page.next_cursor ? String(page.next_cursor) : null;
  if (page.has_more === false || !next) return { items: items as Raw[], next: null };
  if (seenCursors.has(next)) throw new Error(`Pagination Pennylane incomplète : ${path}`);
  seenCursors.add(next);
  return { items: items as Raw[], next };
}

/** `true` si l'erreur est un refus de filtre (HTTP 400) de Pennylane. */
export function isFilterRejected(error: unknown): boolean {
  return error instanceof PennylaneApiError && error.details.status === 400;
}

export type OverdueInvoiceLine = { lineId: string; amountInclVat: string; baseAmountExVat: string };

/** Facture échue retenue (sans les lignes ni le nom du client). */
export type OverdueCandidate = {
  id: string;
  number: string;
  customerId: string;
  currency: string;
  invoiceDate: IsoDate;
  dueDate: IsoDate;
  total: string;
  remaining: string;
  updatedAt: string | null;
};

export type Triage =
  | { kind: "keep"; invoice: OverdueCandidate }
  /** Facture hors retard (soldée, annulée, échéance future…) : à retirer si connue. */
  | { kind: "drop"; id: string }
  /** Donnée inexploitable : signalée, jamais perdue en silence. */
  | { kind: "anomaly"; id: string; number: string; reason: string };

const text = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());
const isTrue = (value: unknown) => value === true || value === "true" || value === 1;
const isDigits = (value: string) => /^\d+$/.test(value);

function decimal(value: unknown): Dec | null {
  if (typeof value === "number") return Number.isFinite(value) ? new D(String(value)) : null;
  if (typeof value !== "string") return null;
  const t = value.trim();
  return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t) ? new D(t) : null;
}

function dateOnly(value: unknown): IsoDate | null {
  const t = text(value).slice(0, 10);
  return isIsoDate(t) ? t : null;
}

/** Contrôle local d'une facture de la liste (la liste elle-même est déjà filtrée côté serveur). */
export function triageInvoice(raw: Raw, today: IsoDate): Triage {
  const id = text(raw.id);
  const number = text(raw.invoice_number) || id;
  if (!isDigits(id)) {
    return { kind: "anomaly", id, number, reason: "Identifiant de facture absent ou invalide" };
  }
  const status = text(raw.status).toLowerCase();
  const remaining = decimal(raw.remaining_amount_with_tax);
  if (
    isTrue(raw.draft) ||
    isTrue(raw.credit_note) ||
    isTrue(raw.paid) ||
    raw.archived_at ||
    (CLOSED_STATUSES as readonly string[]).includes(status)
  ) {
    return { kind: "drop", id };
  }
  const due = dateOnly(raw.deadline);
  const issued = dateOnly(raw.date);
  if (due === null || issued === null) {
    return { kind: "anomaly", id, number, reason: "Date de facture ou d'échéance invalide" };
  }
  if (due >= today) return { kind: "drop", id };
  const total = decimal(raw.currency_amount ?? raw.amount);
  if (total === null || remaining === null) {
    return { kind: "anomaly", id, number, reason: "Montant ou solde invalide" };
  }
  if (remaining.lte(0)) return { kind: "drop", id };
  if (total.lte(0)) return { kind: "drop", id };
  const currency = text(raw.currency);
  if (!currency) return { kind: "anomaly", id, number, reason: "Devise absente" };
  const customer = raw.customer;
  const customerId = text(customer && typeof customer === "object" ? (customer as Raw).id : customer);
  if (!isDigits(customerId)) return { kind: "anomaly", id, number, reason: "Identifiant client absent" };
  return {
    kind: "keep",
    invoice: {
      id,
      number,
      customerId,
      currency,
      invoiceDate: issued,
      dueDate: due,
      total: total.toFixed(),
      remaining: remaining.toFixed(),
      updatedAt: text(raw.updated_at) || null,
    },
  };
}

/** Jours de retard à une date de référence. */
export function daysPastDue(due: IsoDate, today: IsoDate): number {
  return diffDays(due, today);
}

export async function fetchCustomerName(reader: PennylaneGetter, customerId: string): Promise<string> {
  const customer = await reader.get<Raw>(`/customers/${customerId}`);
  if (!customer || typeof customer !== "object") return "";
  const parts = [text(customer.first_name), text(customer.last_name)].join(" ").trim();
  return text(customer.name) || text(customer.company_name) || parts;
}

/**
 * Lignes d'une facture : TTC et HT (= TTC − TVA). Renvoie `null` si les lignes
 * sont inexploitables (identifiant, montant, somme différente du total à 2 centimes
 * près) : la facture reste listée, sans détail de ligne.
 */
export async function fetchInvoiceLines(
  reader: PennylaneGetter,
  invoiceId: string,
  total: string,
): Promise<OverdueInvoiceLine[] | null> {
  const rows: Raw[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const result: PageResult = await readPage(
      reader,
      `/customer_invoices/${invoiceId}/invoice_lines`,
      {},
      cursor,
      seen,
    );
    rows.push(...result.items);
    if (result.next === null) break;
    cursor = result.next;
  }
  if (rows.length === 0) return null;
  const lines: OverdueInvoiceLine[] = [];
  const ids = new Set<string>();
  let sum = new D(0);
  for (const row of rows) {
    const lineId = text(row.id);
    const amount = decimal(row.currency_amount);
    const tax = decimal(row.currency_tax);
    if (!isDigits(lineId) || ids.has(lineId) || amount === null || tax === null) return null;
    ids.add(lineId);
    sum = sum.plus(amount);
    lines.push({ lineId, amountInclVat: amount.toFixed(), baseAmountExVat: amount.minus(tax).toFixed() });
  }
  return sum.minus(total).abs().gt("0.02") ? null : lines;
}

export type ChangelogEntry = { id: string; operation: string };

/**
 * Suppressions de factures depuis un instant donné (`/changelogs/customer_invoices`) :
 * le filtre `updated_at` ne voit pas une facture supprimée. Seules les opérations
 * `delete` sont retenues.
 */
export async function fetchDeletedInvoiceIds(
  reader: PennylaneGetter,
  since: string,
  budget: { maxPages: number },
  cursor: string | null,
  seen: Set<string>,
): Promise<{ ids: string[]; next: string | null }> {
  const ids: string[] = [];
  let next = cursor;
  for (let page = 0; page < budget.maxPages; page++) {
    // Le curseur porte déjà la fenêtre : y joindre `start_date` fait rejeter la requête (HTTP 400).
    const result = await readPage(
      reader,
      "/changelogs/customer_invoices",
      next ? {} : { start_date: since },
      next,
      seen,
    );
    for (const entry of result.items) {
      if (text(entry.operation) === "delete" && isDigits(text(entry.id))) ids.push(text(entry.id));
    }
    next = result.next;
    if (next === null) break;
  }
  return { ids, next };
}
