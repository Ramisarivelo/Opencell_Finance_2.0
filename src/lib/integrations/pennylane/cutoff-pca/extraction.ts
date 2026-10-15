import { addMonths, firstDay, type IsoDate, type IsoMonth } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import type { Row } from "@/modules/cutoff/core/types";
import type { PennylaneDocument, PennylaneReader, QueryParams } from "../cutoff-types";
import {
  type CallCounter,
  DEFAULT_CONCURRENCY,
  DEFAULT_MAX_PER_SECOND,
  runPool,
  throttledReader,
} from "../pool";
import {
  CACHE_FULL_REFRESH_MS,
  CACHE_TTL_MS,
  changedInvoiceIds,
  fingerprintOf,
  readCacheMany,
  writeCacheMany,
} from "../read-cache";
import {
  type Allocation,
  ANALYTIC_KEYS,
  cursorOf,
  customerName,
  directAnalytic,
  earlyStatus,
  mapLines,
  type PcaAudit,
  type PcaCounts,
  payloadItems,
  pcaPeriodDiagnostic,
  pick,
  quarantineTable,
  textOf,
} from "./loading";
import {
  clone,
  errorSummary,
  isMapping,
  isNoneOrEmpty,
  type JsonObject,
  or,
  pyStr,
  quote,
  truthy,
} from "./py";

/**
 * Extraction PCA depuis les factures clients Pennylane (API v2), rapide et reprenable.
 *
 * Phases : `listing` (liste des en-têtes, filtrée par date côté serveur) →
 * `details` (lignes et analytique, appels concurrents bornés, cache Neon) →
 * `customers` (noms clients manquants, en lot) → `done` (projection en lignes PCA).
 * L'état de reprise est du JSON (table `cutoff_extraction_job`) ; le détail des
 * factures vit dans le cache de lecture (`pennylane_read_cache`) afin de garder
 * un état léger entre deux lots.
 *
 * Nombre d'appels (voir `docs/cutoff-pca-fae.md`) :
 *   1 (/me) + ⌈N/100⌉ (liste) + Σ⌈lignes_i/100⌉ (≈ N) + E (catégories, factures avec ligne candidate)
 *   + ⌈C/100⌉ (clients) + G + K (référentiels analytiques) − 2 × H (H = factures servies par le cache)
 */

export const PCA_CACHE_VERSION = 1;
/** Fenêtre d'émission par défaut : une période de prestation dépasse rarement 36 mois. */
export const DEFAULT_ISSUED_MONTHS = 36;

type Refs = {
  customers: Record<string, string>;
  analytic: Record<string, JsonObject>;
};

export type PcaHead = {
  id: string;
  number: string;
  date: IsoDate | null;
  currency: string;
  customerId: string | null;
  customerName: string;
  fingerprint: string;
  /** Vrai si au moins une ligne reste candidate au PCA (renseigné au chargement). */
  candidate?: boolean;
};

export type PcaInvoiceEntry = {
  v: number;
  fingerprint: string;
  cachedAt: number;
  lines: JsonObject[];
  resolved: Allocation[];
  analyticWarning: string;
  candidate: boolean;
};

export type PcaResultSummary = {
  counts: PcaCounts;
  invoices: number;
  quarantine: ReturnType<typeof quarantineTable>;
  quarantineTotal: number;
  diagnostic: ReturnType<typeof pcaPeriodDiagnostic>;
  analyticIssues: number;
  expired: number;
};

export type PcaJobState = {
  version: 2;
  company: string;
  closingDate: IsoDate;
  issuedFrom: IsoDate | null;
  phase: "listing" | "details" | "customers" | "done";
  listCursor: string | null;
  listSeen: string[];
  listPages: number;
  heads: PcaHead[];
  cacheChecked: boolean;
  /** Identifiants dont l'entrée est enregistrée dans le cache. */
  done: string[];
  /** Entrées anciennes confirmées inchangées : lignes réutilisées, analytique relue. */
  reuseLines: string[];
  refs: Refs;
  stats: { requests: number; cacheHits: number; reused: number; changelog: string };
  rows: Row[];
  warnings: string[];
  summary: PcaResultSummary | null;
};

export type PcaProgress = {
  phase: PcaJobState["phase"];
  /** Factures dont le détail est chargé / à charger. */
  processed: number;
  total: number;
  listed: number;
  /** Appels HTTP de ce lot et cumulés. */
  requests: number;
  totalRequests: number;
  cacheHits: number;
  label: string;
};

export type PcaBatchLimits = { maxSeconds: number; maxRequests: number };
export const DEFAULT_PCA_LIMITS: PcaBatchLimits = { maxSeconds: 25, maxRequests: 400 };

export function newPcaState(input: {
  company: string;
  month: IsoMonth;
  closingDate: IsoDate;
  issuedMonths?: number;
}): PcaJobState {
  const months = input.issuedMonths ?? DEFAULT_ISSUED_MONTHS;
  return {
    version: 2,
    company: input.company,
    closingDate: input.closingDate,
    issuedFrom: months > 0 ? firstDay(addMonths(input.month, -months)) : null,
    phase: "listing",
    listCursor: null,
    listSeen: [],
    listPages: 0,
    heads: [],
    cacheChecked: false,
    done: [],
    reuseLines: [],
    refs: { customers: {}, analytic: {} },
    stats: { requests: 0, cacheHits: 0, reused: 0, changelog: "" },
    rows: [],
    warnings: [],
    summary: null,
  };
}

/** Filtre serveur de la liste : factures émises jusqu'à la clôture (et depuis la fenêtre). */
export function listFilter(state: Pick<PcaJobState, "closingDate" | "issuedFrom">): string {
  const filter: { field: string; operator: string; value: string }[] = [
    { field: "date", operator: "lteq", value: state.closingDate },
  ];
  if (state.issuedFrom) filter.push({ field: "date", operator: "gteq", value: state.issuedFrom });
  return JSON.stringify(filter);
}

export const cacheKey = (company: string, invoiceId: string) => `pca-invoice:${company}:${invoiceId}`;

// Champs de ligne utiles au PCA ; le reste n'est ni conservé ni mis en cache.
const LINE_KEYS = [
  "id",
  "label",
  "description",
  "details_label",
  "invoicelines_detailslabel",
  "invoice_lines_detailslabel",
  "imputation_dates",
  "billing_recurring_rule",
  "currency",
  "currency_amount_before_tax",
  "amount_excl_tax",
  "line_amount_excl_tax",
  "net_amount",
  "amount",
  "tax",
  "currency_amount",
  "currency_tax",
  "raw_currency_unit_price",
  "account_number",
  "account",
  "categories",
  "analytic_code",
  "analytical_code",
  "analytic",
];

const MAX_LINE_PAGES = 50;

function nextCursor(payload: unknown, seen: string[]): string | null {
  let cursor = isMapping(payload) ? cursorOf(payload.next_cursor) : null;
  if (isMapping(payload) && isMapping(payload.next)) cursor ??= cursorOf(payload.next.cursor);
  if (cursor !== null && seen.includes(cursor)) throw new TypeError("Curseur répété : extraction incomplète");
  if (isMapping(payload) && truthy(payload.has_more) && !cursor) {
    throw new TypeError("Pagination incomplète : curseur absent");
  }
  return cursor;
}

async function pagedItems(reader: PennylaneReader, path: string): Promise<JsonObject[]> {
  const items: JsonObject[] = [];
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_LINE_PAGES; page++) {
    const params: QueryParams = { limit: 100 };
    if (cursor !== null) params.cursor = cursor;
    const payload = await reader.get(path, params);
    const values = payloadItems(payload);
    if (values === null || values.some((value) => !isMapping(value))) {
      throw new TypeError("Réponse sans liste reconnue");
    }
    items.push(...(values as JsonObject[]));
    cursor = nextCursor(payload, seen);
    if (!cursor) return items;
    seen.push(cursor);
  }
  throw new TypeError("Limite de pages atteinte");
}

type LoadContext = {
  reader: PennylaneReader;
  closingDate: IsoDate;
  refs: Refs;
  inflight: Map<string, Promise<JsonObject>>;
};

/** Détail d'un référentiel analytique, dédoublonné entre appels concurrents. */
async function referenceDetail(ctx: LoadContext, kind: string, reference: unknown): Promise<JsonObject> {
  const value = isMapping(reference) ? reference : { id: reference };
  const identity = value.id;
  if (identity === null || identity === undefined) return value;
  const path = `/${kind}/${quote(pyStr(identity))}`;
  if (!(path in ctx.refs.analytic)) {
    let pending = ctx.inflight.get(path);
    if (!pending) {
      pending = ctx.reader.get(path).then((response) => {
        if (!isMapping(response) || pyStr(response.id) !== pyStr(identity)) {
          throw new TypeError("Référentiel analytique incompatible");
        }
        return pick(response, ANALYTIC_KEYS);
      });
      ctx.inflight.set(path, pending);
    }
    try {
      ctx.refs.analytic[path] = await pending;
    } finally {
      ctx.inflight.delete(path);
    }
  }
  const filled = Object.fromEntries(
    Object.entries(ctx.refs.analytic[path]).filter(([, v]) => !isNoneOrEmpty(v)),
  );
  return { ...value, ...filled };
}

async function resolveAllocations(ctx: LoadContext, items: JsonObject[]): Promise<Allocation[]> {
  const resolved: Allocation[] = [];
  for (const item of items) {
    let category: unknown = truthy(item.category)
      ? item.category
      : item.category_id !== null && item.category_id !== undefined
        ? { id: item.category_id }
        : item;
    if (!isMapping(category)) category = { id: category };
    let cat = category as JsonObject;
    // Comme information/extract_invoices.py : le code métier est le libellé.
    if (!textOf(cat.label).trim() || !truthy(cat.category_group)) {
      cat = await referenceDetail(ctx, "categories", cat);
    }
    const group = or(cat.category_group, cat.category_group_id);
    let groupName = "";
    if (isMapping(group) && (truthy(group.label) || truthy(group.name))) groupName = textOf(group);
    else if (truthy(group)) groupName = textOf(await referenceDetail(ctx, "category_groups", group));
    resolved.push({
      code: textOf(cat.label).trim(),
      group: groupName,
      weight: "weight" in item ? item.weight : cat.weight,
    });
  }
  return resolved;
}

/** Charge (ou complète) une facture : lignes, statut précoce, analytique si nécessaire. */
export async function loadInvoice(
  ctx: LoadContext,
  head: PcaHead,
  prior: PcaInvoiceEntry | null,
  now: number,
): Promise<PcaInvoiceEntry> {
  const lines: JsonObject[] = prior
    ? clone(prior.lines)
    : (await pagedItems(ctx.reader, `/customer_invoices/${quote(head.id)}/invoice_lines`)).map((line) =>
        pick(line, LINE_KEYS),
      );
  const active = lines.filter((line) => earlyStatus(line, ctx.closingDate) === "candidate");
  const entry: PcaInvoiceEntry = {
    v: PCA_CACHE_VERSION,
    fingerprint: head.fingerprint,
    cachedAt: now,
    lines,
    resolved: [],
    analyticWarning: "",
    candidate: active.length > 0,
  };
  if (!active.length) return entry;
  // L'analytique n'est lue que pour les factures qui ont une ligne candidate.
  if (active.every((line) => directAnalytic(line))) return entry;
  try {
    const rows = (await pagedItems(ctx.reader, `/customer_invoices/${quote(head.id)}/categories`)).map(
      (item) => pick(item, ANALYTIC_KEYS),
    );
    entry.resolved = await resolveAllocations(ctx, rows);
    for (const line of active) {
      if (Array.isArray(line.categories)) {
        line._resolved_analytics = await resolveAllocations(ctx, line.categories as JsonObject[]);
      }
    }
  } catch (error) {
    // L'analytique absent reste non bloquant, mais n'est jamais inventé.
    const { type, httpStatus } = errorSummary(error);
    entry.analyticWarning = `Analytique non récupéré (${type}, HTTP ${httpStatus ?? "inconnu"})`;
  }
  return entry;
}

function headOf(raw: JsonObject, fingerprint: string): PcaHead {
  const customer = isMapping(raw.customer) ? raw.customer : null;
  const id = customer?.id;
  return {
    id: String(raw.id),
    number: pyStr(or(raw.invoice_number, raw.number, raw.id)),
    date: String(raw.date ?? raw.issued_at ?? "").slice(0, 10) || null,
    currency: String(raw.currency ?? "EUR"),
    customerId: id === null || id === undefined ? null : pyStr(id),
    customerName: customerName(raw),
    fingerprint,
  };
}

type Outcome = { state: PcaJobState; progress: PcaProgress; error: string | null };

function progressOf(state: PcaJobState, requests: number, label?: string): PcaProgress {
  const finished = state.phase === "done";
  const total = finished ? (state.summary?.invoices ?? 0) : state.heads.length;
  const processed = finished ? total : state.done.length;
  return {
    phase: state.phase,
    processed,
    total,
    listed: total,
    requests,
    totalRequests: state.stats.requests,
    cacheHits: state.stats.cacheHits,
    label:
      label ??
      (state.phase === "listing"
        ? `${state.heads.length} facture(s) listée(s)`
        : state.phase === "customers"
          ? "Résolution des noms de clients"
          : `${processed} facture(s) chargée(s) sur ${total}`),
  };
}

/**
 * Avance l'extraction d'un lot borné. L'état en entrée n'est pas modifié ; l'état
 * retourné (même en cas d'erreur) contient tout le travail déjà réalisé.
 */
export async function advancePca(input: {
  db: Db;
  reader: PennylaneReader;
  state: PcaJobState;
  limits?: PcaBatchLimits;
  concurrency?: number;
  perSecond?: number;
  now?: () => number;
}): Promise<Outcome> {
  const state = clone(input.state);
  const limits = input.limits ?? DEFAULT_PCA_LIMITS;
  const now = input.now ?? Date.now;
  const started = now();
  const counter: CallCounter = { calls: 0 };
  const reader = throttledReader(input.reader, counter, {
    perSecond: input.perSecond ?? DEFAULT_MAX_PER_SECOND,
    rateLimitWaitMs: 1500,
  });
  const exhausted = () => now() - started >= limits.maxSeconds * 1000 || counter.calls >= limits.maxRequests;
  let error: string | null = null;
  const finish = (): Outcome => {
    state.stats.requests += counter.calls;
    return { state, progress: progressOf(state, counter.calls), error };
  };

  try {
    if (state.phase === "listing") {
      const seen = new Set(state.listSeen);
      const known = new Set(state.heads.map((head) => head.id));
      while (!exhausted() && state.phase === "listing") {
        if (state.listPages >= 1000) throw new Error("Limite de pagination atteinte.");
        const params: QueryParams = { limit: 100, filter: listFilter(state) };
        if (state.listCursor) params.cursor = state.listCursor;
        const payload = await reader.get("/customer_invoices", params);
        const items = payloadItems(payload);
        if (items === null || items.some((item) => !isMapping(item))) {
          throw new Error("Liste de factures Pennylane non reconnue.");
        }
        for (const raw of items as JsonObject[]) {
          const id = String(raw.id ?? "");
          if (!id || known.has(id)) throw new Error("Facture absente ou répétée dans la pagination.");
          known.add(id);
          if (raw.draft === true) continue;
          const head = headOf(raw, await fingerprintOf(raw));
          if (head.date && head.date > state.closingDate) continue;
          state.heads.push(head);
        }
        state.listPages += 1;
        const cursor = nextCursor(payload, [...seen]);
        state.listCursor = cursor;
        if (cursor) seen.add(cursor);
        state.listSeen = [...seen];
        if (!cursor) {
          state.phase = "details";
          state.listSeen = [];
        }
      }
      return finish();
    }

    if (state.phase === "details") {
      await detailsBatch({ ...input, state, reader, exhausted, now });
      if (state.done.length >= state.heads.length) state.phase = "customers";
      return finish();
    }

    if (state.phase === "customers") {
      await customersBatch(state, reader, exhausted, input.concurrency);
      if (!pendingCustomers(state).length) {
        await finalize(input.db, state);
        state.phase = "done";
      }
      return finish();
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Extraction PCA impossible.";
  }
  return finish();
}

async function detailsBatch(input: {
  db: Db;
  reader: PennylaneReader;
  state: PcaJobState;
  concurrency?: number;
  exhausted: () => boolean;
  now: () => number;
}) {
  const { db, reader, state, exhausted } = input;
  const nowMs = input.now();
  const doneSet = new Set(state.done);
  const byId = new Map(state.heads.map((head) => [head.id, head]));

  if (!state.cacheChecked) {
    // Cache : entrées récentes servies telles quelles, entrées anciennes validées par changelog.
    const keys = state.heads.map((head) => cacheKey(state.company, head.id));
    const cached = await readCacheMany<PcaInvoiceEntry>(db, keys);
    const older: { id: string; at: number }[] = [];
    for (const head of state.heads) {
      const row = cached.get(cacheKey(state.company, head.id));
      const entry = row?.payload;
      if (!row || !entry || entry.v !== PCA_CACHE_VERSION || entry.fingerprint !== head.fingerprint) continue;
      const age = nowMs - row.fetchedAt;
      if (age >= 0 && age < CACHE_TTL_MS) {
        head.candidate = entry.candidate;
        doneSet.add(head.id);
        state.stats.cacheHits += 1;
      } else if (age >= 0 && age < CACHE_FULL_REFRESH_MS) {
        older.push({ id: head.id, at: row.fetchedAt });
      }
    }
    if (older.length) {
      const changed = await changedInvoiceIds(reader, Math.min(...older.map((item) => item.at)));
      if (changed === null) {
        state.stats.changelog = "Changelog indisponible : détails expirés relus.";
      } else {
        state.stats.changelog = `Changelog vérifié ; ${changed.size} facture(s) modifiée(s).`;
        for (const item of older) if (!changed.has(item.id)) state.reuseLines.push(item.id);
      }
    }
    state.cacheChecked = true;
  }

  const pending = state.heads.filter((head) => !doneSet.has(head.id));
  const reuse = new Set(state.reuseLines);
  const priors = reuse.size
    ? await readCacheMany<PcaInvoiceEntry>(
        db,
        pending.filter((head) => reuse.has(head.id)).map((head) => cacheKey(state.company, head.id)),
      )
    : new Map();
  const refs = clone(state.refs);
  const ctx: LoadContext = { reader, closingDate: state.closingDate, refs, inflight: new Map() };
  const stored: { key: string; payload: PcaInvoiceEntry; fetchedAt: number }[] = [];

  const { error } = await runPool(
    pending,
    async (head) => {
      const prior = reuse.has(head.id)
        ? (priors.get(cacheKey(state.company, head.id))?.payload ?? null)
        : null;
      const entry = await loadInvoice(ctx, head, prior, nowMs);
      if (prior) state.stats.reused += 1;
      head.candidate = entry.candidate;
      stored.push({ key: cacheKey(state.company, head.id), payload: entry, fetchedAt: entry.cachedAt });
      doneSet.add(head.id);
    },
    { concurrency: input.concurrency ?? DEFAULT_CONCURRENCY, shouldStop: exhausted },
  );
  // Le travail terminé est enregistré même si un appel a échoué.
  if (stored.length) await writeCacheMany(db, stored);
  state.refs = refs;
  state.done = [...doneSet].filter((id) => byId.has(id));
  if (error) throw error;
}

function pendingCustomers(state: PcaJobState): string[] {
  const ids = new Set<string>();
  for (const head of state.heads) {
    if (
      head.candidate &&
      !head.customerName &&
      head.customerId &&
      !(head.customerId in state.refs.customers)
    ) {
      ids.add(head.customerId);
    }
  }
  return [...ids];
}

/** Noms clients manquants : filtre `id in [...]` par lots, ou GET unitaire si le filtre est refusé. */
async function customersBatch(
  state: PcaJobState,
  reader: PennylaneReader,
  exhausted: () => boolean,
  concurrency?: number,
) {
  const ids = pendingCustomers(state);
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  let bulkWorks = true;
  for (const chunk of chunks) {
    if (exhausted()) return;
    if (!bulkWorks) break;
    try {
      const payload = await reader.get("/customers", {
        limit: 100,
        filter: JSON.stringify([{ field: "id", operator: "in", value: chunk }]),
      });
      const items = payloadItems(payload);
      if (items === null || items.some((item) => !isMapping(item))) throw new TypeError("clients illisibles");
      for (const item of items as JsonObject[]) {
        const id = pyStr(item.id);
        if (chunk.includes(id)) state.refs.customers[id] = textOf(or(item.name, item.label)).trim();
      }
    } catch {
      bulkWorks = false;
    }
  }
  const remaining = pendingCustomers(state);
  if (!remaining.length) return;
  const { error } = await runPool(
    remaining,
    async (id) => {
      const payload = await reader.get(`/customers/${quote(id)}`);
      if (!isMapping(payload) || pyStr(payload.id) !== id) {
        throw new TypeError("Réponse client incompatible avec son identifiant");
      }
      state.refs.customers[id] = textOf(or(payload.name, payload.label)).trim();
    },
    { concurrency: concurrency ?? DEFAULT_CONCURRENCY, shouldStop: exhausted },
  );
  if (error) throw error;
}

export type PcaFinalResult = {
  rows: Row[];
  warnings: string[];
  counts: PcaCounts;
  audit: PcaAudit;
  documents: PennylaneDocument[];
};

/** Reconstitue les documents depuis le cache et les projette en lignes PCA. */
export async function buildPcaResult(db: Db, state: PcaJobState): Promise<PcaFinalResult> {
  const cached = await readCacheMany<PcaInvoiceEntry>(
    db,
    state.heads.map((head) => cacheKey(state.company, head.id)),
  );
  const documents: PennylaneDocument[] = [];
  for (const head of state.heads) {
    const entry = cached.get(cacheKey(state.company, head.id))?.payload;
    if (!entry)
      throw new Error(
        `Détail de la facture ${head.number} introuvable dans le cache : relancez l'extraction.`,
      );
    documents.push({
      id: head.id,
      documentType: "customer_invoice",
      date: head.date,
      amount: null,
      currency: head.currency,
      raw: {
        id: head.id,
        invoice_number: head.number,
        date: head.date,
        currency: head.currency,
        customer: head.customerId ? { id: head.customerId } : null,
        customer_name: head.customerName,
        _resolved_customer_name: head.customerId ? (state.refs.customers[head.customerId] ?? "") : "",
        invoice_lines: entry.lines,
        _resolved_analytics: entry.resolved,
        _analytic_warning: entry.analyticWarning,
        _pennylane_endpoint: "customer_invoices",
      },
    });
  }
  return { ...mapLines(documents, state.closingDate), documents };
}

async function finalize(db: Db, state: PcaJobState) {
  const result = await buildPcaResult(db, state);
  state.rows = result.rows;
  state.warnings = result.warnings;
  const quarantine = quarantineTable(result.audit);
  state.summary = {
    counts: result.counts,
    invoices: state.heads.length,
    quarantine: quarantine.slice(0, 200),
    quarantineTotal: quarantine.length,
    diagnostic: pcaPeriodDiagnostic(result.audit),
    analyticIssues: result.audit.analytic_issues.length,
    expired: result.audit.expired.length,
  };
  // Le détail reste dans le cache de lecture : l'état final n'a plus besoin des en-têtes.
  state.heads = [];
  state.done = [];
  state.reuseLines = [];
}
