import { diffDays, type IsoDate } from "@/lib/core/dates";
import { D, type Dec } from "@/lib/core/money";
import { agingBucket, businessDate, DEFAULT_RULE_DAYS, expectedDate, parseNumber } from "./rules";
import type { AuditEntry, InvoiceBalance, InvoiceState, OverdueLine, OverdueSnapshot } from "./types";

/**
 * Extraction Pennylane des factures clients impayées et échues (port de
 * `extract_overdue`), découpée en étapes bornées pour tenir dans une fonction
 * Vercel : le client relance `advanceExtraction` jusqu'à `phase = "complete"`.
 *
 * L'API ne filtre pas `paid` / `deadline` : les détails (client, lignes) ne
 * sont lus qu'après le filtre local. Toute erreur réseau ou de pagination
 * interrompt l'extraction : aucun résultat partiel n'est exploitable.
 */

/** Sous-ensemble du client Pennylane utilisé (implémenté par `PennylaneClient`). */
export type PennylaneReader = {
  get<T = unknown>(
    path: string,
    params?: Record<string, string | number | boolean | undefined | null>,
  ): Promise<T>;
  getCurrentCompany(): Promise<{ id: string; name: string }>;
};

type Raw = Record<string, unknown>;

/** Limite de pages par référentiel (comme `all_pages`). */
const MAX_PAGES = 1000;

export type PageResult = { items: Raw[]; next: string | null };

/** Lit et valide une page (port des contrôles de `all_pages`). */
export async function readPage(
  reader: PennylaneReader,
  path: string,
  params: Record<string, string | number>,
  cursor: string | null,
  seenCursors: Set<string>,
): Promise<PageResult> {
  const page = await reader.get<Raw>(path, { limit: 100, ...params, ...(cursor ? { cursor } : {}) });
  if (!page || typeof page !== "object" || Array.isArray(page) || !Array.isArray(page.items)) {
    throw new Error(`Référentiel illisible : ${path}`);
  }
  const items = page.items as unknown[];
  if (items.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error(`Ligne invalide : ${path}`);
  }
  const more = page.has_more;
  const next = page.next_cursor;
  if (more === false && !next) return { items: items as Raw[], next: null };
  if (more !== true || !next || seenCursors.has(String(next))) {
    throw new Error(`Pagination incomplète : ${path}`);
  }
  seenCursors.add(String(next));
  return { items: items as Raw[], next: String(next) };
}

/** Toutes les pages d'un référentiel court (lignes d'une facture). */
export async function allPages(reader: PennylaneReader, path: string): Promise<Raw[]> {
  const rows: Raw[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await readPage(reader, path, {}, cursor, seen);
    rows.push(...result.items);
    if (result.next === null) return rows;
    cursor = result.next;
  }
  throw new Error(`Limite de lecture atteinte : ${path}`);
}

const isTrue = (value: unknown) => value === true || value === "true" || value === "True" || value === 1;
const isFalse = (value: unknown) => value === false || value === "false" || value === "False" || value === 0;
const text = (value: unknown) => (value === null || value === undefined || value === "" ? "" : String(value));
const isDigits = (value: string) => /^\d+$/.test(value);

/** Facture retenue au premier filtre, en attente de ses détails. */
export type Candidate = {
  id: string;
  label: string;
  issued: IsoDate;
  due: IsoDate;
  total: string;
  remaining: string;
  currency: string;
  customerId: string;
};

export type ExtractionPhase = "listing" | "details" | "complete";

/** État sérialisable d'une extraction en cours (stocké en base entre deux lots). */
export type ExtractionState = {
  companyId: string;
  companyName: string;
  asOfDate: IsoDate;
  phase: ExtractionPhase;
  listCursor: string | null;
  seenCursors: string[];
  pages: number;
  seenIds: string[];
  invoicesScanned: number;
  candidates: Candidate[];
  nextCandidate: number;
  customers: Record<string, string>;
  rows: OverdueLine[];
  balances: InvoiceBalance[];
  audit: AuditEntry[];
  invoiceStates: Record<string, InvoiceState>;
  readAt: string | null;
};

export type StepBudget = {
  /** Pages de la liste des factures lues par lot. */
  maxPages?: number;
  /** Factures détaillées par lot. */
  maxInvoices?: number;
  /** Échéance (ms epoch) au-delà de laquelle le lot rend la main. */
  deadline?: number;
};

export async function startExtraction(reader: PennylaneReader, today: IsoDate): Promise<ExtractionState> {
  if (businessDate(today) === null) throw new Error("Date de référence invalide.");
  const company = await reader.getCurrentCompany();
  return {
    companyId: String(company.id),
    companyName: company.name,
    asOfDate: today,
    phase: "listing",
    listCursor: null,
    seenCursors: [],
    pages: 0,
    seenIds: [],
    invoicesScanned: 0,
    candidates: [],
    nextCandidate: 0,
    customers: {},
    rows: [],
    balances: [],
    audit: [],
    invoiceStates: {},
    readAt: null,
  };
}

/** Filtre de liste : pas de borne basse, toutes années d'émission. */
export function invoiceListFilter(today: IsoDate): string {
  return JSON.stringify([
    { field: "date", operator: "lteq", value: today },
    { field: "draft", operator: "eq", value: "false" },
    { field: "credit_note", operator: "eq", value: "false" },
  ]);
}

/**
 * Premier filtre d'une facture de la liste (sans appel de détail).
 * Renvoie un candidat, `null` (hors périmètre) ou enregistre une anomalie.
 */
export function triageInvoice(state: ExtractionState, seen: Set<string>, inv: Raw): Candidate | null {
  const today = state.asOfDate;
  const identity = text(inv.id || "");
  const label = text(inv.invoice_number || identity);
  const reject = (reason: string) => {
    state.audit.push({ invoiceNumber: label, invoiceId: identity, reason });
    return null;
  };
  if (!isDigits(identity) || seen.has(identity)) {
    throw new Error("Identifiant facture absent/dupliqué : lecture non fiable.");
  }
  seen.add(identity);
  const remainingNumber = parseNumber(inv.remaining_amount_with_tax);
  state.invoiceStates[identity] = {
    number: label,
    paidConfirmed: isTrue(inv.paid) && remainingNumber !== null && remainingNumber.isZero(),
  };
  if (isTrue(inv.draft) || isTrue(inv.credit_note) || inv.archived_at) return null;
  if (isTrue(inv.paid)) return null;
  if (!isFalse(inv.paid)) return reject("Statut payé/non payé inconnu");
  const issued = businessDate(inv.date);
  const due = businessDate(inv.deadline);
  if (issued === null || due === null) return reject("Date facture/échéance invalide");
  if (issued > today || due >= today) return null;
  const total = parseNumber(inv.currency_amount);
  const remaining = remainingNumber;
  if (total === null || remaining === null) return reject("Montant ou solde invalide");
  if (total.lte(0) || remaining.lte(0)) return null;
  const currency = text(inv.currency).trim();
  if (!currency) return reject("Devise absente");
  const customer = inv.customer || {};
  const customerId =
    typeof customer === "object" && !Array.isArray(customer)
      ? text((customer as Raw).id || "")
      : text(customer);
  if (!isDigits(customerId)) return reject("Identifiant client absent");
  return {
    id: identity,
    label,
    issued,
    due,
    total: total.toFixed(),
    remaining: remaining.toFixed(),
    currency,
    customerId,
  };
}

async function customerName(reader: PennylaneReader, state: ExtractionState, id: string): Promise<string> {
  if (!(id in state.customers)) {
    const obj = await reader.get<Raw>(`/customers/${id}`);
    if (!obj || typeof obj !== "object" || Array.isArray(obj) || text(obj.id) !== id) {
      throw new Error("Référentiel client incohérent.");
    }
    state.customers[id] = text(
      obj.name ||
        obj.company_name ||
        [text(obj.first_name || ""), text(obj.last_name || "")].join(" ").trim(),
    );
  }
  return state.customers[id];
}

/** Lignes d'une facture retenue : HT = TTC − TVA dans la même devise. */
export function buildInvoiceLines(
  state: ExtractionState,
  candidate: Candidate,
  customer: string,
  lines: Raw[],
): void {
  const today = state.asOfDate;
  const reject = (reason: string) =>
    state.audit.push({ invoiceNumber: candidate.label, invoiceId: candidate.id, reason });
  if (!customer) return void reject("Nom client absent");
  if (lines.length === 0) return void reject("Aucune ligne de facture");
  const prepared: OverdueLine[] = [];
  const ids = new Set<string>();
  const gross: Dec[] = [];
  const days = diffDays(candidate.due, today);
  for (const line of lines) {
    const lineId = text(line.id || "");
    const amount = parseNumber(line.currency_amount);
    const tax = parseNumber(line.currency_tax);
    if (!isDigits(lineId) || ids.has(lineId) || amount === null || tax === null) {
      return void reject("Lignes incomplètes : ID, TTC ou TVA invalides");
    }
    ids.add(lineId);
    gross.push(amount);
    prepared.push({
      invoiceNumber: candidate.label,
      lineId,
      amountInclVat: amount.toFixed(),
      baseAmountExVat: amount.minus(tax).toFixed(),
      invoiceDate: candidate.issued,
      dueDate: candidate.due,
      customer,
      expectedDate: expectedDate(candidate.due, DEFAULT_RULE_DAYS),
      currency: candidate.currency,
      daysPastDue: days,
      agingBucket: agingBucket(days),
      invoiceId: candidate.id,
    });
  }
  const sum = gross.reduce((acc, value) => acc.plus(value), new D(0));
  if (sum.minus(candidate.total).abs().gt("0.02")) {
    return void reject("Somme TTC des lignes différente du total facture");
  }
  state.rows.push(...prepared);
  // Solde conservé une seule fois par facture, même multi-lignes.
  state.balances.push({
    invoiceId: candidate.id,
    invoiceNumber: candidate.label,
    customer,
    currency: candidate.currency,
    remaining: candidate.remaining,
  });
}

/** Fait avancer l'extraction d'un lot borné. Modifie et renvoie `state`. */
export async function advanceExtraction(
  reader: PennylaneReader,
  state: ExtractionState,
  budget: StepBudget = {},
): Promise<ExtractionState> {
  const maxPages = budget.maxPages ?? Number.POSITIVE_INFINITY;
  const maxInvoices = budget.maxInvoices ?? Number.POSITIVE_INFINITY;
  const outOfTime = () => budget.deadline !== undefined && Date.now() > budget.deadline;

  if (state.phase === "listing") {
    const seenCursors = new Set(state.seenCursors);
    const seen = new Set(state.seenIds);
    const filter = invoiceListFilter(state.asOfDate);
    for (let read = 0; read < maxPages; read++) {
      if (state.pages >= MAX_PAGES) throw new Error("Limite de lecture atteinte : /customer_invoices");
      const page = await readPage(reader, "/customer_invoices", { filter }, state.listCursor, seenCursors);
      state.pages += 1;
      for (const invoice of page.items) {
        state.invoicesScanned += 1;
        const candidate = triageInvoice(state, seen, invoice);
        if (candidate) state.candidates.push(candidate);
      }
      state.listCursor = page.next;
      if (page.next === null) {
        state.phase = "details";
        break;
      }
      if (outOfTime()) break;
    }
    state.seenCursors = [...seenCursors];
    state.seenIds = [...seen];
    if (state.phase === "listing") return state;
  }

  if (state.phase === "details") {
    let processed = 0;
    while (state.nextCandidate < state.candidates.length && processed < maxInvoices) {
      if (processed > 0 && outOfTime()) return state;
      const candidate = state.candidates[state.nextCandidate];
      const name = await customerName(reader, state, candidate.customerId);
      // Un nom absent est une anomalie : pas de lecture des lignes.
      const lines = name ? await allPages(reader, `/customer_invoices/${candidate.id}/invoice_lines`) : [];
      buildInvoiceLines(state, candidate, name, lines);
      state.nextCandidate += 1;
      processed += 1;
    }
    if (state.nextCandidate >= state.candidates.length) {
      state.phase = "complete";
      state.readAt = new Date().toISOString();
    }
  }
  return state;
}

/** Instantané exploitable d'une extraction terminée. */
export function toSnapshot(state: ExtractionState): OverdueSnapshot {
  if (state.phase !== "complete" || !state.readAt) throw new Error("Extraction non terminée.");
  return {
    companyId: state.companyId,
    companyName: state.companyName,
    asOfDate: state.asOfDate,
    readAt: state.readAt,
    complete: true,
    rows: state.rows,
    balances: state.balances,
    audit: state.audit,
    invoiceStates: state.invoiceStates,
    invoicesScanned: state.invoicesScanned,
  };
}

/** Extraction complète en une fois (tests, petits volumes). */
export async function extractOverdue(reader: PennylaneReader, today: IsoDate): Promise<OverdueSnapshot> {
  const state = await startExtraction(reader, today);
  while (state.phase !== "complete") await advanceExtraction(reader, state);
  return toSnapshot(state);
}
