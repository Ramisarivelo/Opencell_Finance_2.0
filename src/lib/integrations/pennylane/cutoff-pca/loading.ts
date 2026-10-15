import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { decString, frDay } from "@/modules/cutoff/core/parsing";
import type { Row } from "@/modules/cutoff/core/types";
import type {
  BatchLimits,
  BatchProgress,
  PennylaneDocument,
  PennylaneReader,
  QueryParams,
} from "../cutoff-types";
import { applyPcaFilter } from "./filter";
import { parsePcaLine } from "./period-parser";
import {
  clone,
  errorSummary,
  isMapping,
  isNoneOrEmpty,
  type JsonObject,
  or,
  pyDecimal,
  pyStr,
  quote,
  truthy,
} from "./py";

/**
 * Chargement PCA (port de `pca_loading.py`) : factures clients, lignes
 * paginées, noms clients et analytique, par lots bornés et reprenables.
 *
 * L'état de reprise est du JSON simple, stocké par l'orchestrateur entre deux
 * appels HTTP. Les pages brutes ne sont pas conservées : seuls les lignes, les
 * curseurs et les référentiels utiles aux étapes suivantes le sont.
 */

/** Erreur de lecture, sans corps HTTP ni secret. */
export type LoadError = { path: string; type: string; httpStatus: number | null };

export type Allocation = { code: string; group: string; weight: unknown };

export type InvoiceLoadEntry = {
  lines: JsonObject[];
  cursor: string | null;
  seen: string[];
  /** Nombre de pages de lignes lues (les pages brutes ne sont pas gardées). */
  pages: number;
  complete: boolean;
  error: LoadError | null;
  activeLineIndices?: number[];
  enrichmentSkipped?: boolean;
  customerId?: string | null;
  analyticRows?: JsonObject[];
  analyticCursor?: string | null;
  analyticSeen?: string[];
  analyticPagesComplete?: boolean;
  analyticsComplete?: boolean;
  resolvedAnalytics?: Allocation[];
  analyticWarning?: string;
  /** Horodatage (secondes) et empreinte de l'en-tête, posés par `stampCache`. */
  cachedAt?: number;
  fingerprint?: string;
};

export type CustomerCacheEntry = { name: string; error: LoadError | null };

export type PcaLoadState = {
  companyId: string;
  invoices: Record<string, InvoiceLoadEntry>;
  clients: Record<string, CustomerCacheEntry>;
  /** Détails `/categories/{id}` et `/category_groups/{id}` (champs utiles seulement). */
  analyticCache: Record<string, JsonObject>;
  referencesAt?: number;
};

export type LoadBatchOptions = {
  limits: BatchLimits;
  closingDate?: IsoDate | null;
  companyId: string;
  /** Horloge en millisecondes (défaut `Date.now`). */
  now?: () => number;
};

export type LoadBatchResult = {
  enriched: PennylaneDocument[];
  state: PcaLoadState;
  progress: BatchProgress;
};

const CUSTOMER_ENDPOINTS = new Set(["customer_documents", "customer_invoices", "customer_invoice"]);
const CUSTOMER_TYPES = new Set(["customer_invoice", "sales_invoice", "outgoing_invoice", "client_invoice"]);
const LABEL_KEYS = ["invoicelines_detailslabel", "details_label", "label", "description"];
const ANALYTIC_KEYS = [
  "id",
  "label",
  "name",
  "category",
  "category_id",
  "category_group",
  "category_group_id",
  "weight",
  "analytical_code",
  "analytic_code",
  "code",
];

/** Pièces clients uniquement ; les fournisseurs ne sont jamais interrogés. */
export function customerDocuments(documents: PennylaneDocument[]): PennylaneDocument[] {
  return documents.filter((doc) => {
    const endpoint = pyStr(doc.raw._pennylane_endpoint ?? "").replace(/^\/+|\/+$/g, "");
    if (endpoint.startsWith("supplier")) return false;
    return CUSTOMER_ENDPOINTS.has(endpoint) || CUSTOMER_TYPES.has(doc.documentType);
  });
}

/** Lignes incluses dans l'en-tête, quel que soit le nom de la clé. */
export function invoiceLines(raw: JsonObject): JsonObject[] {
  for (const key of ["invoice_lines", "invoiceLines", "invoicelines", "lines", "items"]) {
    const value = raw[key];
    if (Array.isArray(value) && value.length) return value as JsonObject[];
    if (isMapping(value)) {
      for (const nested of ["data", "items", "results", "lines"]) {
        const inner = value[nested];
        if (Array.isArray(inner) && inner.length) return inner as JsonObject[];
      }
    }
  }
  if ("invoicelines_detailslabel" in raw) return [raw];
  return [];
}

function textOf(value: unknown): string {
  if (isMapping(value)) return pyStr(or(value.name, value.label, ""));
  return truthy(value) ? pyStr(value) : "";
}

function customerName(header: JsonObject): string {
  return textOf(
    or(header.customer_name, header._resolved_customer_name, header.customer, header.client),
  ).trim();
}

function analyticCode(value: unknown): string {
  if (isMapping(value)) return textOf(or(value.analytical_code, value.analytic_code, value.code, "")).trim();
  return textOf(value).trim();
}

function directAnalytic(line: JsonObject): string {
  for (const key of ["analytic_code", "analytical_code", "analytic"]) {
    const code = analyticCode(line[key]);
    if (code) return code;
  }
  return "";
}

function pick(value: JsonObject, keys: string[]): JsonObject {
  const result: JsonObject = {};
  for (const key of keys) if (key in value) result[key] = clone(value[key]);
  return result;
}

function payloadItems(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (!isMapping(payload)) return null;
  for (const key of ["items", "data", "results"])
    if (Array.isArray(payload[key])) return payload[key] as unknown[];
  return null;
}

function cursorOf(value: unknown): string | null {
  return truthy(value) ? pyStr(value) : null;
}

class AnalyticBudget extends Error {}

type Budget = { calls: number; exhausted: () => boolean };

async function loadAnalytics(
  client: PennylaneReader,
  docs: PennylaneDocument[],
  state: PcaLoadState,
  budget: Budget,
): Promise<void> {
  const cache = state.analyticCache;
  const get = async (path: string, params: QueryParams = {}): Promise<unknown> => {
    if (budget.exhausted()) throw new AnalyticBudget();
    budget.calls += 1;
    return client.get(path, params);
  };

  const detail = async (kind: string, reference: unknown): Promise<JsonObject> => {
    const value = isMapping(reference) ? reference : { id: reference };
    const identity = value.id;
    if (identity === null || identity === undefined) return value;
    const path = `/${kind}/${quote(pyStr(identity))}`;
    if (!(path in cache)) {
      const response = await get(path);
      if (!isMapping(response) || pyStr(response.id) !== pyStr(identity)) {
        throw new TypeError("Référentiel analytique incompatible");
      }
      cache[path] = pick(response, ANALYTIC_KEYS);
    }
    // Le détail fait autorité ; une référence partielle ne doit pas l'effacer.
    const filled = Object.fromEntries(Object.entries(cache[path]).filter(([, v]) => !isNoneOrEmpty(v)));
    return { ...value, ...filled };
  };

  const resolve = async (items: JsonObject[]): Promise<Allocation[]> => {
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
      if (!textOf(cat.label).trim() || !truthy(cat.category_group)) cat = await detail("categories", cat);
      const group = or(cat.category_group, cat.category_group_id);
      let groupName = "";
      if (isMapping(group) && (truthy(group.label) || truthy(group.name))) groupName = textOf(group);
      else if (truthy(group)) groupName = textOf(await detail("category_groups", group));
      resolved.push({
        code: textOf(cat.label).trim(),
        group: groupName,
        weight: "weight" in item ? item.weight : cat.weight,
      });
    }
    return resolved;
  };

  for (const doc of docs) {
    const entry = state.invoices[doc.id];
    if (!entry?.complete || entry.analyticsComplete) continue;
    entry.analyticRows ??= [];
    entry.analyticCursor ??= null;
    entry.analyticSeen ??= [];
    try {
      const indices = entry.activeLineIndices ?? entry.lines.map((_, index) => index);
      const activeLines = indices.map((index) => entry.lines[index]);
      if (!entry.analyticPagesComplete) {
        const embedded = doc.raw.categories;
        if (Array.isArray(embedded)) {
          entry.analyticRows = embedded.map((row) =>
            isMapping(row) ? pick(row, ANALYTIC_KEYS) : row,
          ) as JsonObject[];
          entry.analyticPagesComplete = true;
        } else if (activeLines.every((line) => directAnalytic(line))) {
          entry.analyticPagesComplete = true;
        } else {
          while (!entry.analyticPagesComplete) {
            const params: QueryParams = { limit: 100 };
            if (entry.analyticCursor) params.cursor = entry.analyticCursor;
            const payload = await get(`/customer_invoices/${quote(doc.id)}/categories`, params);
            const items = payloadItems(payload);
            if (items === null || items.some((item) => !isMapping(item))) {
              throw new TypeError("Liste de catégories non reconnue");
            }
            const cursor = isMapping(payload) ? cursorOf(payload.next_cursor) : null;
            if (cursor && entry.analyticSeen.includes(cursor))
              throw new TypeError("Curseur analytique répété");
            if (isMapping(payload) && truthy(payload.has_more) && !cursor) {
              throw new TypeError("Pagination analytique incomplète");
            }
            entry.analyticRows.push(...(items as JsonObject[]).map((item) => pick(item, ANALYTIC_KEYS)));
            entry.analyticCursor = cursor;
            if (cursor) entry.analyticSeen.push(cursor);
            else entry.analyticPagesComplete = true;
          }
        }
      }
      entry.resolvedAnalytics = await resolve(entry.analyticRows);
      for (const line of activeLines) {
        if (Array.isArray(line.categories))
          line._resolved_analytics = await resolve(line.categories as JsonObject[]);
      }
      entry.analyticsComplete = true;
    } catch (error) {
      if (error instanceof AnalyticBudget) break;
      // L'analytique absent reste non bloquant, mais n'est jamais inventé.
      const { type, httpStatus } = errorSummary(error);
      entry.analyticWarning = `Analytique non récupéré (${type}, HTTP ${httpStatus ?? "inconnu"})`;
      entry.analyticsComplete = true;
    }
  }
}

function selectAnalytic(line: JsonObject, header: JsonObject): [string, string] {
  const direct = directAnalytic(line);
  if (direct) return [direct, ""];
  if (truthy(header._analytic_warning)) return ["", pyStr(header._analytic_warning)];
  const allocations = (
    "_resolved_analytics" in line ? line._resolved_analytics : (header._resolved_analytics ?? [])
  ) as Allocation[];
  if (!allocations?.length)
    return ["", "Aucune affectation analytique renvoyée par Pennylane pour cette facture/ligne"];
  const pnl = allocations.filter((a) => ["p&l", "destination p&l"].includes(a.group.trim().toLowerCase()));
  if (pnl.length === 1 && pnl[0].code) {
    const weight = pnl[0].weight;
    if (weight !== null && weight !== undefined) {
      try {
        if (!pyDecimal(pyStr(weight)).eq(1))
          return ["", "Répartition P&L partielle : affectation de ligne à valider"];
      } catch {
        return ["", "Poids analytique invalide"];
      }
    }
    return [pnl[0].code, ""];
  }
  if (!pnl.length) {
    const families = [...new Set(allocations.map((a) => a.group || "(non résolue)"))].sort().join(", ");
    return ["", `Aucune affectation P&L parmi les familles reçues : ${families}`];
  }
  return [
    "",
    pnl.length > 1
      ? "Plusieurs affectations P&L : code de ligne à valider"
      : "Code analytique P&L absent ou non résolu",
  ];
}

/** Statut précoce d'une ligne : `monthly`, `expired` ou `candidate` (ambiguïté conservée). */
export function earlyStatus(
  line: JsonObject,
  closingDate?: IsoDate | null,
): "monthly" | "expired" | "candidate" {
  const parsed = parsePcaLine(line);
  if (parsed.PCA_Period_Status !== "recognized" || parsed.PCA_Period_Conflict) return "candidate";
  if (parsed.PCA_Periodicity === "monthly") return "monthly";
  const end = parsed.PCA_Date_Fin;
  if (closingDate && end && end <= closingDate) return "expired";
  return "candidate";
}

function emptyEntry(): InvoiceLoadEntry {
  return { lines: [], cursor: null, seen: [], pages: 0, complete: false, error: null };
}

/**
 * Un lot borné (nombre d'appels et durée) ; l'état retourné permet de
 * reprendre au même curseur au lot suivant. L'entrée n'est jamais modifiée.
 */
export async function loadBatch(
  client: PennylaneReader,
  documents: PennylaneDocument[],
  previous: PcaLoadState | null,
  options: LoadBatchOptions,
): Promise<LoadBatchResult> {
  const { limits, companyId } = options;
  const closingDate = options.closingDate ?? null;
  const now = options.now ?? Date.now;
  const docs = customerDocuments(documents);
  const state: PcaLoadState = previous
    ? clone(previous)
    : { companyId, invoices: {}, clients: {}, analyticCache: {} };
  if ((state.companyId ?? companyId) !== companyId) {
    throw new Error("Société modifiée : recommencer l’extraction PCA");
  }
  state.companyId = companyId;
  state.invoices ??= {};
  state.clients ??= {};
  state.analyticCache ??= {};
  const started = now();
  const budget: Budget = {
    calls: 0,
    exhausted: () => budget.calls >= limits.maxRequests || now() - started >= limits.maxSeconds * 1000,
  };
  const result = () => buildResult(docs, state, budget.calls);

  for (const doc of docs) {
    const key = doc.id;
    state.invoices[key] ??= emptyEntry();
    const entry = state.invoices[key];
    if (entry.complete) continue;
    const embedded = invoiceLines(doc.raw);
    if (embedded.length && !entry.pages) {
      entry.lines = clone(embedded);
      entry.complete = true;
      continue;
    }
    while (!budget.exhausted()) {
      const path = `/customer_invoices/${quote(key)}/invoice_lines`;
      const params: QueryParams = { limit: 100 };
      if (entry.cursor !== null) params.cursor = entry.cursor;
      budget.calls += 1;
      try {
        const payload = await client.get(path, params);
        const values = payloadItems(payload);
        if (values === null || values.some((value) => !isMapping(value))) {
          throw new TypeError("Réponse sans liste de lignes reconnue");
        }
        let cursor = isMapping(payload) ? cursorOf(payload.next_cursor) : null;
        if (isMapping(payload) && isMapping(payload.next)) cursor ??= cursorOf(payload.next.cursor);
        if (cursor !== null && entry.seen.includes(cursor))
          throw new TypeError("Curseur répété : extraction incomplète");
        if (isMapping(payload) && truthy(payload.has_more) && !cursor) {
          throw new TypeError("Pagination incomplète : curseur absent");
        }
        entry.pages += 1;
        entry.lines.push(...clone(values as JsonObject[]));
        entry.cursor = cursor;
        entry.error = null;
        if (!cursor) {
          entry.complete = true;
          break;
        }
        entry.seen.push(cursor);
      } catch (error) {
        // Aucun corps HTTP ni secret dans le diagnostic utilisateur.
        entry.error = { path, ...errorSummary(error) };
        return result();
      }
    }
    if (budget.exhausted()) break;
  }

  // Qualifier les périodes avant les appels clients et catégories.
  for (const doc of docs) {
    const entry = state.invoices[doc.id];
    if (!entry?.complete) continue;
    const active = entry.lines.flatMap((line, index) =>
      earlyStatus(line, closingDate) === "candidate" ? [index] : [],
    );
    const wasSkipped = entry.enrichmentSkipped ?? false;
    entry.activeLineIndices = active;
    entry.enrichmentSkipped = !active.length;
    if (!active.length) {
      entry.analyticsComplete = true;
      entry.customerId = null;
      continue;
    }
    if (wasSkipped) entry.analyticsComplete = false;
    // Référentiel client mis en cache pour toute l'extraction, reprises incluses.
    const reference = doc.raw.customer;
    const customerId = isMapping(reference) ? reference.id : undefined;
    const hasId = customerId !== null && customerId !== undefined;
    entry.customerId = hasId ? pyStr(customerId) : null;
    if (hasId && !customerName(doc.raw)) {
      const cacheKey = pyStr(customerId);
      const cached = state.clients[cacheKey];
      if (!cached || cached.error) {
        if (budget.exhausted()) continue;
        const path = `/customers/${quote(cacheKey)}`;
        budget.calls += 1;
        try {
          const payload = await client.get(path, {});
          if (!isMapping(payload) || pyStr(payload.id) !== cacheKey) {
            throw new TypeError("Réponse client incompatible avec son identifiant");
          }
          state.clients[cacheKey] = { name: textOf(payload.name).trim(), error: null };
          entry.error = null;
        } catch (error) {
          const failure = { path, ...errorSummary(error) };
          state.clients[cacheKey] = { name: "", error: failure };
          entry.error = failure;
          return result();
        }
      }
    }
  }
  await loadAnalytics(client, docs, state, budget);
  return result();
}

function buildResult(docs: PennylaneDocument[], state: PcaLoadState, calls: number): LoadBatchResult {
  const enriched: PennylaneDocument[] = [];
  for (const doc of docs) {
    const entry = state.invoices[doc.id];
    if (!entry) continue;
    // Les pages partielles ne sont jamais chargées dans la grille.
    const customer = entry.customerId ? state.clients[entry.customerId] : undefined;
    const needsCustomer = Boolean(entry.customerId) && !customerName(doc.raw);
    if (entry.complete && entry.analyticsComplete && (!needsCustomer || (customer && !customer.error))) {
      enriched.push({
        ...doc,
        raw: {
          ...doc.raw,
          invoice_lines: entry.lines,
          _resolved_analytics: entry.resolvedAnalytics ?? [],
          _analytic_warning: entry.analyticWarning ?? "",
          _resolved_customer_name: customer?.name ?? "",
        },
      });
    }
  }
  const progress: BatchProgress = {
    processed: enriched.length,
    total: docs.length,
    pending: docs.length - enriched.length,
    requests: calls,
    label: `${enriched.length} facture(s) client chargée(s) sur ${docs.length}`,
  };
  return { enriched: clone(enriched), state, progress };
}

/** Empreinte d'avancement (équivalent du `checkpoint` de `load_all_batches`). */
export function checkpoint(state: PcaLoadState | null): string {
  const invoices = Object.values(state?.invoices ?? {});
  const sum = (f: (entry: InvoiceLoadEntry) => number) =>
    invoices.reduce((total, entry) => total + f(entry), 0);
  return JSON.stringify([
    Object.keys(state?.analyticCache ?? {}).length,
    sum(
      (e) =>
        (e.analyticRows?.length ?? 0) +
        Number(Boolean(e.analyticPagesComplete)) +
        Number(Boolean(e.analyticsComplete)),
    ),
    Object.keys(state?.clients ?? {}).length,
    sum((e) => e.pages ?? 0),
    sum((e) => Number(Boolean(e.complete))),
  ]);
}

/** Vrai si un lot n'a rien fait avancer alors qu'il reste des factures. */
export function isStalled(
  before: PcaLoadState | null,
  after: PcaLoadState,
  progress: BatchProgress,
): boolean {
  return progress.pending > 0 && checkpoint(before) === checkpoint(after);
}

export function hasLoadErrors(state: PcaLoadState): boolean {
  return Object.values(state.invoices).some((entry) => Boolean(entry.error));
}

/**
 * Motif d'arrêt de la boucle de lots (`""` = continuer si `pending > 0`).
 * Une erreur réseau n'est jamais réessayée automatiquement.
 */
export function stopReason(
  before: PcaLoadState | null,
  after: PcaLoadState,
  progress: BatchProgress,
): string {
  if (hasLoadErrors(after)) return "Erreur de lecture Pennylane";
  if (isStalled(before, after, progress)) return "Lecture arrêtée : aucun progrès détecté";
  return "";
}

// --- Projection en lignes PCA -------------------------------------------------

type LineAmount = {
  value: Dec | null;
  currency: string;
  source: string;
  evidence: JsonObject;
  reason: string;
};

const HT_KEYS = ["currency_amount_before_tax", "amount_excl_tax", "line_amount_excl_tax", "net_amount"];
const EVIDENCE_KEYS = [
  ...HT_KEYS,
  "amount",
  "tax",
  "currency_amount",
  "currency_tax",
  "raw_currency_unit_price",
];

/** HT de ligne uniquement : aucune devise implicite ni reprise du total facture. */
function lineAmount(line: JsonObject, header: JsonObject): LineAmount {
  const currency = textOf(or(line.currency, header.currency)).toUpperCase().trim();
  const present = HT_KEYS.filter((key) => !isNoneOrEmpty(line[key]));
  const evidence: JsonObject = {};
  for (const key of EVIDENCE_KEYS) if (key in line) evidence[key] = line[key];
  const source = present[0] ?? "";
  let reason = "";
  let value: Dec | null = null;
  try {
    const values = present.map((key) => pyDecimal(pyStr(line[key]).replace(/ /g, "").replace(/,/g, ".")));
    if (!values.length) {
      reason = "HT de ligne absent : total TTC et prix unitaire non substituables";
    } else if (values.some((v) => !v.isFinite())) {
      reason = "HT de ligne non fini";
    } else if (
      values
        .reduce((a, b) => (b.gt(a) ? b : a))
        .minus(values.reduce((a, b) => (b.lt(a) ? b : a)))
        .gt("0.01")
    ) {
      reason = "Champs HT de ligne contradictoires";
    } else if (currency !== "EUR") {
      reason = "Devise absente ou non EUR : conversion comptable à valider";
    } else {
      value = values[0];
      // Contrôle en devise, seulement si les deux champs TTC et TVA existent.
      if (!isNoneOrEmpty(line.currency_amount) && !isNoneOrEmpty(line.currency_tax)) {
        const total = pyDecimal(pyStr(line.currency_amount));
        const tax = pyDecimal(pyStr(line.currency_tax));
        if (!total.isFinite() || !tax.isFinite() || value.minus(total.minus(tax)).abs().gt("0.01")) {
          reason = "HT incohérent avec TTC moins TVA de la ligne";
          value = null;
        }
      }
    }
  } catch {
    reason = "HT de ligne ou contrôle TTC/TVA invalide";
    value = null;
  }
  return { value, currency, source, evidence, reason };
}

function lineLabel(line: JsonObject): unknown {
  for (const key of LABEL_KEYS) if (truthy(line[key])) return line[key];
  return "";
}

/** Colonnes de la grille PCA renvoyées par `mapLines`. */
export const PCA_GRID_KEYS = [
  "Client",
  "N° facture",
  "Montant HT",
  "Code analytique",
  "Date début",
  "Date fin",
  "Compte",
  "Source",
  "Ligne fichier",
] as const;

export type PcaCounts = {
  lines: number;
  eligible: number;
  monthly_excluded: number;
  quarantine: number;
  expired_excluded: number;
};

export type PcaAudit = {
  excluded: JsonObject[];
  quarantine: JsonObject[];
  analytic_issues: JsonObject[];
  expired: JsonObject[];
};

export type MapLinesResult = { rows: Row[]; warnings: string[]; counts: PcaCounts; audit: PcaAudit };

function cellText(value: unknown): string | null {
  return value === null || value === undefined ? null : pyStr(value);
}

/** Lignes PCA de la grille (chaînes) et audit complet des lignes écartées. */
export function mapLines(documents: PennylaneDocument[], closingDate?: IsoDate | null): MapLinesResult {
  const candidates: JsonObject[] = [];
  const warnings: string[] = [];
  const analyticIssues: JsonObject[] = [];
  const expired: JsonObject[] = [];
  for (const doc of customerDocuments(documents)) {
    const header = doc.raw;
    const invoiceRef = pyStr(or(header.invoice_number, doc.id));
    invoiceLines(header).forEach((line, index) => {
      const position = index + 1;
      const status = earlyStatus(line, closingDate);
      if (status === "expired") {
        const parsed = parsePcaLine(line);
        expired.push({
          "N° facture": invoiceRef,
          Ligne: position,
          Libellé: lineLabel(line),
          "Date début": parsed.PCA_Date_Debut,
          "Date fin": parsed.PCA_Date_Fin,
          Clôture: closingDate ?? null,
          Motif: "Période terminée à la clôture : aucun PCA restant",
          source: clone(line),
        });
        return;
      }
      // Le libellé et le montant proviennent exclusivement de la ligne.
      const amount = lineAmount(line, header);
      const [code, analyticWarning] = status === "candidate" ? selectAnalytic(line, header) : ["", ""];
      if (analyticWarning) {
        analyticIssues.push({
          "N° facture": invoiceRef,
          Client: customerName(header),
          Ligne: position,
          Motif: analyticWarning,
        });
        warnings.push(`Facture ${invoiceRef}, ligne ${position} : ${analyticWarning}.`);
      }
      const candidate: JsonObject = {
        ...clone(line),
        Client: customerName(header),
        "N° facture": pyStr(or(header.invoice_number, header.number, doc.id)),
        "Montant HT": amount.value === null ? null : decString(amount.value),
        Devise: amount.currency,
        "Champ HT": amount.source,
        "Montants reçus": amount.evidence,
        "Erreur HT": amount.reason,
        "Code analytique": code,
        Compte: textOf(or(line.account_number, line.account)) || "706",
        Source: `Pennylane : ${doc.id} / ligne ${"id" in line ? pyStr(line.id) : position}`,
        "Ligne fichier": position,
      };
      if (closingDate) {
        const issued = pyStr(or(header.date, header.invoice_date)).slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(issued)) {
          if (issued > closingDate) {
            warnings.push(
              `Facture ${candidate["N° facture"]} émise après la clôture : contrôle comptable requis.`,
            );
          }
        } else {
          warnings.push(`Facture ${candidate["N° facture"]} : date d’émission non vérifiée.`);
        }
      }
      candidates.push(candidate);
    });
  }
  const classified = applyPcaFilter(candidates);
  const quarantine = [...classified.quarantineRows];
  for (const row of quarantine) {
    const details = [pyStr(row.PCA_Eligibility_Reason)];
    if (!truthy(row.Client)) details.push("Nom client non résolu dans le référentiel");
    if (truthy(row["Erreur HT"])) details.push(pyStr(row["Erreur HT"]));
    row.PCA_Eligibility_Reason = [...new Set(details)].join(" ; ");
  }
  const rows: Row[] = [];
  for (const row of classified.eligibleRows) {
    let amount: Dec;
    try {
      amount = pyDecimal(pyStr(row["Montant HT"]).replace(/ /g, "").replace(/,/g, "."));
      if (!amount.isFinite()) throw new Error("montant non fini");
    } catch {
      quarantine.push({ ...row, PCA_Eligibility_Reason: "Montant HT de ligne absent ou invalide" });
      continue;
    }
    rows.push({
      Client: cellText(row.Client),
      "N° facture": cellText(row["N° facture"]),
      "Montant HT": decString(amount),
      "Code analytique": cellText(row["Code analytique"]),
      "Date début": cellText(row.PCA_Date_Debut),
      "Date fin": cellText(row.PCA_Date_Fin),
      Compte: cellText(row.Compte),
      Source: cellText(row.Source),
      "Ligne fichier": cellText(row["Ligne fichier"]),
    });
  }
  const counts: PcaCounts = {
    lines: candidates.length + expired.length,
    eligible: rows.length,
    monthly_excluded: classified.excludedRows.length,
    quarantine: quarantine.length,
    expired_excluded: expired.length,
  };
  const audit: PcaAudit = {
    excluded: classified.excludedRows,
    quarantine,
    analytic_issues: analyticIssues,
    expired,
  };
  return { rows, warnings: [...new Set(warnings)], counts, audit };
}

export type QuarantineRecord = {
  "N° facture": string | null;
  Libellé: string;
  Client: string | null;
  "Montant HT": string;
  Devise: string | null;
  "Champ HT": string | null;
  "Montants reçus": string;
  Motif: string | null;
  Source: string | null;
};

/** Projection lisible de la quarantaine (les champs bruts restent dans l'audit). */
export function quarantineTable(audit: Pick<PcaAudit, "quarantine">): QuarantineRecord[] {
  return (audit.quarantine ?? []).map((row) => ({
    "N° facture": cellText(row["N° facture"]),
    Libellé: pyStr(lineLabel(row)),
    Client: cellText(row.Client),
    "Montant HT": isNoneOrEmpty(row["Montant HT"]) ? "" : pyStr(row["Montant HT"]),
    Devise: cellText(row.Devise),
    "Champ HT": cellText(row["Champ HT"]),
    "Montants reçus": JSON.stringify(row["Montants reçus"] ?? {}),
    Motif: cellText(row.PCA_Eligibility_Reason),
    Source: cellText(row.Source),
  }));
}

/** Synthèse des motifs de quarantaine, du plus fréquent au moins fréquent. */
export function pcaPeriodDiagnostic(
  audit: Pick<PcaAudit, "quarantine">,
): { Motif: string; "Nombre de lignes": number }[] {
  const reasons = new Map<string, number>();
  for (const row of audit.quarantine ?? []) {
    const reason =
      row.PCA_Period_Status !== "recognized"
        ? textOf(row.PCA_Period_Reason) || "Période non déterminée"
        : textOf(row.PCA_Eligibility_Reason) || "Champ obligatoire non exploitable";
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return [...reasons.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([Motif, count]) => ({ Motif, "Nombre de lignes": count }));
}

/** Message d'absence de résultat : une quarantaine n'implique pas l'absence de PCA. */
export function pcaEmptyMessage(
  report: { monthly_excluded?: number; expired_excluded?: number; quarantine?: number | unknown[] },
  closingDate: IsoDate,
): string {
  const quarantine = Array.isArray(report.quarantine) ? report.quarantine.length : (report.quarantine ?? 0);
  let message =
    `Aucune ligne PCA calculable au ${frDay(closingDate)} dans les données reçues. ` +
    `${report.monthly_excluded ?? 0} ligne(s) mensuelle(s) exclue(s), ` +
    `${report.expired_excluded ?? 0} période(s) terminée(s) à cette clôture, ` +
    `${quarantine} ligne(s) en quarantaine. `;
  if (truthy(report.quarantine)) {
    message +=
      "Les lignes en quarantaine ne permettent pas de conclure qu'il n'existe aucun PCA. " +
      "Consultez les motifs ci-dessus. Complétez les dates de prestation dans les lignes Pennylane, " +
      "puis relancez l'extraction avec « Relire tous les détails Pennylane ». " +
      "Vérifiez également la société connectée et le périmètre des factures.";
  } else {
    message +=
      "Les lignes reçues sont mensuelles ou ne présentent plus de prestation future à cette clôture.";
  }
  return message;
}
