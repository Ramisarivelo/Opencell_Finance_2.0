import { endOfMonth, isIsoDate } from "@/lib/core/dates";
import { D, type Dec, toDecimal } from "@/lib/core/money";
import type { ActionCode, JournalLine } from "@/modules/cutoff/core/types";
import { PennylaneApiError } from "./client";
import {
  type PublicationRecord,
  type PublicationRegistry,
  publicationFingerprint,
  publicationScope,
} from "./cutoff-publication-registry";
import type {
  BatchLimits,
  BatchProgress,
  PennylaneReader,
  PennylaneWriter,
  QueryParams,
} from "./cutoff-types";

/**
 * Publication des écritures de cut-off dans Pennylane (port de
 * `pca_publishing.py` et `fae_publishing.py`).
 *
 * L'ancienne application publiait PCA et FAE avec ce plan strict v2, et
 * AAE / CCA / FNP avec l'exporteur générique plus ancien (`exporter.py`).
 * Ici les cinq types passent par le même plan strict et le même publieur
 * idempotent ; seul le journal attendu diffère : « SI » pour l'AAE, « SIT »
 * pour les autres.
 */

export type CutoffType = ActionCode;

type Row = Record<string, unknown>;
type CompanyReader = PennylaneReader & { getCurrentCompany(): Promise<{ id: string; name: string }> };

export const EXPECTED_JOURNAL_CODE: Record<CutoffType, string> = {
  PCA: "SIT",
  FAE: "SIT",
  CCA: "SIT",
  FNP: "SIT",
  AAE: "SI",
};

const FAE_ACCOUNTS = new Set(["706", "4181", "44587"]);
const FAE_CREDIT_ACCOUNTS = new Set(["706", "44587"]);
const MAX_PAGES = 1000;

// ---------------------------------------------------------------- lecture

/** Lecture paginée stricte : `has_more` et `next_cursor` doivent être cohérents. */
export async function allPages(client: PennylaneReader, path: string, params?: QueryParams): Promise<Row[]> {
  const query: QueryParams = { limit: 100, ...(params ?? {}) };
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await client.get<unknown>(path, query);
    const items = (response as Row | null)?.items;
    if (!response || typeof response !== "object" || !Array.isArray(items)) {
      throw new Error(`Référentiel illisible : ${path}`);
    }
    if (items.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
      throw new Error(`Ligne invalide : ${path}`);
    }
    rows.push(...(items as Row[]));
    const more = (response as Row).has_more;
    const cursor = (response as Row).next_cursor;
    if (more === false && !cursor) return rows;
    if (more !== true || !cursor || seen.has(String(cursor))) {
      throw new Error(`Pagination incomplète : ${path}`);
    }
    seen.add(String(cursor));
    query.cursor = String(cursor);
  }
  throw new Error(`Limite de lecture atteinte : ${path}`);
}

export type PennylaneJournalRef = Row & { id: string | number; code?: string };
export type PennylaneAccountRef = Row & { id: string | number; number?: string; enabled?: boolean };

export type PublicationReferences = {
  companyId: string;
  companyName: string;
  journals: PennylaneJournalRef[];
  accounts: PennylaneAccountRef[];
  groups: Row[];
  /** Clé `${famille}\u0000${libellé}` → identifiants de catégorie. */
  categories: Record<string, (string | number)[]>;
};

export function categoryKey(family: string, label: string): string {
  return `${family}\u0000${label}`;
}

export async function fetchReferences(
  client: PennylaneWriter | CompanyReader,
): Promise<PublicationReferences> {
  const company = await client.getCurrentCompany();
  const journals = (await allPages(client, "/journals")) as PennylaneJournalRef[];
  const accounts = (await allPages(client, "/ledger_accounts")) as PennylaneAccountRef[];
  const groups = new Map<string, Row>();
  for (const group of await allPages(client, "/category_groups")) groups.set(String(group.id), group);
  const categories: Record<string, (string | number)[]> = {};
  for (const category of await allPages(client, "/categories")) {
    const embedded = (category.category_group as Row | null | undefined) ?? {};
    const group = groups.get(String(embedded.id)) ?? embedded;
    const family = String(group.label || group.name || "").trim();
    const key = categoryKey(family, String(category.label ?? "").trim());
    categories[key] ??= [];
    categories[key].push(category.id as string | number);
  }
  return {
    companyId: String(company.id),
    companyName: company.name,
    journals,
    accounts,
    groups: [...groups.values()],
    categories,
  };
}

// ---------------------------------------------------------------- utilitaires

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

function accountNumber(value: unknown): string {
  const raw = text(value);
  return raw.endsWith(".0") ? raw.slice(0, -2) : raw;
}

/** Montant comptable positif arrondi au centime (port de `money`). */
export function money(value: unknown): Dec {
  if (value === null || value === undefined || text(value) === "") return new D(0).toDecimalPlaces(2);
  let result: Dec | null;
  try {
    result = toDecimal(typeof value === "string" ? value.replace(",", ".") : value);
  } catch {
    throw new Error("Montant comptable invalide.");
  }
  if (result === null) return new D(0);
  if (!result.isFinite() || result.isNegative()) throw new Error("Montant négatif ou non fini.");
  return result.toDecimalPlaces(2, D.ROUND_HALF_UP);
}

/** Identifiant Pennylane numérique strictement positif (port de `api_id`). */
export function apiId(value: unknown): number {
  const raw = text(value);
  if (!/^\d+$/.test(raw) || Number(raw) <= 0 || !Number.isSafeInteger(Number(raw))) {
    throw new Error(`Identifiant Pennylane numérique invalide : ${raw}`);
  }
  return Number(raw);
}

type SignedLine = {
  ledger_account_id?: unknown;
  ledger_account?: { id?: unknown };
  debit?: unknown;
  credit?: unknown;
  label?: unknown;
};

function signature(line: SignedLine): string {
  const account = line.ledger_account_id ?? line.ledger_account?.id;
  return JSON.stringify([
    apiId(account),
    money(line.debit).toFixed(2),
    money(line.credit).toFixed(2),
    text(line.label),
  ]);
}

// ---------------------------------------------------------------- plan

export type LedgerEntryLinePayload = {
  ledger_account_id: number;
  debit: string;
  credit: string;
  label: string;
};

export type LedgerEntryPayload<L = LedgerEntryLinePayload> = {
  date: string;
  journal_id: number;
  currency: "EUR";
  label: string;
  piece_number: string;
  ledger_entry_lines: L[];
};

export type PreparedPublication = {
  companyId: string;
  cutoffType: CutoffType;
  payload: LedgerEntryPayload;
  analytics: (number | null)[];
  warnings: string[];
  faeCreditAccountIds?: number[];
};

export type PreviewLine = {
  ledger_account_number: string;
  debit: string;
  credit: string;
  label: string;
  category: { family: string; label: string } | null;
};

export type PayloadPreview = Omit<LedgerEntryPayload<PreviewLine>, "journal_id"> & {
  journal_code: string;
  warnings: string[];
};

type CommonLine = {
  number: string;
  debit: Dec;
  credit: Dec;
  label: string;
  family: string;
  category: string;
};

/** Contrôles indépendants du référentiel Pennylane (communs au plan et à l'aperçu). */
function checkLines(lines: JournalLine[], closingDate: string, cutoffType: CutoffType) {
  if (!(cutoffType in EXPECTED_JOURNAL_CODE)) throw new Error("Type de publication non pris en charge.");
  if (lines.length === 0) throw new Error(`Écriture ${cutoffType} vide ou colonnes comptables manquantes.`);
  if (!isIsoDate(closingDate) || endOfMonth(closingDate) !== closingDate) {
    throw new Error("La clôture doit être une fin de mois.");
  }
  const code = EXPECTED_JOURNAL_CODE[cutoffType];
  const kept: (CommonLine & { position: number })[] = [];
  const warnings: string[] = [];
  lines.forEach((line, index) => {
    const position = index + 1;
    if (text(line.date) !== closingDate || text(line.journalCode) !== code) {
      throw new Error(`Ligne ${position} : date de clôture ou journal ${code} incorrect.`);
    }
    const number = accountNumber(line.account);
    const debit = money(line.debit);
    const credit = money(line.credit);
    if (!debit.isZero() && !credit.isZero())
      throw new Error(`Ligne ${position} : débit et crédit simultanés.`);
    if (debit.isZero() && credit.isZero()) return;
    const label = text(line.lineLabel);
    if (!label) throw new Error(`Ligne ${position} : libellé obligatoire.`);
    const family = text(line.family);
    const category = text(line.category);
    if (!category && family)
      warnings.push(`Ligne ${position} : code analytique absent, envoi sans catégorie.`);
    kept.push({ number, debit, credit, label, family, category, position });
  });
  if (kept.length < 2 || kept.length > 1000) {
    throw new Error("Une écriture doit contenir entre 2 et 1000 lignes non nulles.");
  }
  const totalDebit = kept.reduce((acc, line) => acc.plus(line.debit), new D(0));
  const totalCredit = kept.reduce((acc, line) => acc.plus(line.credit), new D(0));
  if (!totalDebit.equals(totalCredit)) {
    throw new Error(`Écriture ${cutoffType} déséquilibrée après arrondi au centime.`);
  }
  const month = closingDate.slice(0, 7);
  return {
    kept,
    warnings,
    code,
    label: `Opencell ${cutoffType} ${month}`,
    pieceNumber: `OPENCELL-${cutoffType}-${month}`,
  };
}

export type PlanInput = {
  lines: JournalLine[];
  closingDate: string;
  refs: PublicationReferences;
  journalId: string | number;
  /** Numéro de compte → identifiant Pennylane choisi. */
  accountIds: Record<string, string | number>;
  cutoffType: CutoffType;
};

export function planPublication(input: PlanInput): PreparedPublication {
  const { lines, closingDate, refs, journalId, accountIds, cutoffType } = input;
  const byId = new Map(refs.accounts.map((account) => [String(account.id), account]));
  if (cutoffType === "FAE") {
    // Port de `prepare_fae` : comptes limités et correspondance exacte des numéros.
    if (!lines.every((line) => FAE_ACCOUNTS.has(accountNumber(line.account)))) {
      throw new Error("Comptes FAE autorisés : 706, 4181 et 44587.");
    }
    for (const [number, identity] of Object.entries(accountIds)) {
      if (text(byId.get(String(identity))?.number) !== number) {
        throw new Error(`Le compte Pennylane choisi doit correspondre exactement à ${number}.`);
      }
    }
  }
  const checked = checkLines(lines, closingDate, cutoffType);
  if (!refs.journals.some((j) => String(j.id) === String(journalId) && j.code === checked.code)) {
    throw new Error(`Sélectionnez le journal ${checked.code} de la société.`);
  }
  const enabled = new Set(
    refs.accounts.filter((account) => account.enabled !== false).map((account) => String(account.id)),
  );
  // Comptes contrôlés sur toutes les lignes, y compris nulles, comme l'ancienne application.
  for (const line of lines) {
    const number = accountNumber(line.account);
    if (!enabled.has(text(accountIds[number]))) {
      throw new Error(`Compte ${number} non résolu ou désactivé dans Pennylane.`);
    }
  }
  const payloadLines: LedgerEntryLinePayload[] = [];
  const analytics: (number | null)[] = [];
  for (const line of checked.kept) {
    let categoryId: number | null = null;
    if (line.category) {
      const matches = refs.categories[categoryKey(line.family, line.category)] ?? [];
      if (matches.length !== 1) {
        throw new Error(`Catégorie ${line.family} / ${line.category} absente ou ambiguë dans Pennylane.`);
      }
      categoryId = apiId(matches[0]);
    }
    payloadLines.push({
      ledger_account_id: apiId(accountIds[line.number]),
      debit: line.debit.toFixed(2),
      credit: line.credit.toFixed(2),
      label: line.label,
    });
    analytics.push(categoryId);
  }
  const signatures = new Map<string, Set<number | null>>();
  payloadLines.forEach((line, index) => {
    const key = signature(line);
    const set = signatures.get(key) ?? new Set();
    set.add(analytics[index]);
    signatures.set(key, set);
  });
  if ([...signatures.values()].some((set) => set.size > 1)) {
    throw new Error(
      "Lignes comptables identiques avec catégories différentes : distinguez leurs libellés avant publication.",
    );
  }
  const prepared: PreparedPublication = {
    companyId: refs.companyId,
    cutoffType,
    payload: {
      date: closingDate,
      journal_id: apiId(journalId),
      currency: "EUR",
      label: checked.label,
      piece_number: checked.pieceNumber,
      ledger_entry_lines: payloadLines,
    },
    analytics,
    warnings: checked.warnings,
  };
  if (cutoffType === "FAE") {
    prepared.faeCreditAccountIds = [
      ...new Set(
        refs.accounts.filter((a) => FAE_CREDIT_ACCOUNTS.has(text(a.number))).map((a) => apiId(a.id)),
      ),
    ].sort((a, b) => a - b);
  }
  return prepared;
}

/** Aperçu sans Pennylane (simulation) : numéros de compte et libellés de catégorie. */
export function previewPayload(input: {
  lines: JournalLine[];
  closingDate: string;
  cutoffType: CutoffType;
}): PayloadPreview {
  const { lines, closingDate, cutoffType } = input;
  if (cutoffType === "FAE" && !lines.every((line) => FAE_ACCOUNTS.has(accountNumber(line.account)))) {
    throw new Error("Comptes FAE autorisés : 706, 4181 et 44587.");
  }
  const checked = checkLines(lines, closingDate, cutoffType);
  return {
    date: closingDate,
    journal_code: checked.code,
    currency: "EUR",
    label: checked.label,
    piece_number: checked.pieceNumber,
    ledger_entry_lines: checked.kept.map((line) => ({
      ledger_account_number: line.number,
      debit: line.debit.toFixed(2),
      credit: line.credit.toFixed(2),
      label: line.label,
      category: line.category ? { family: line.family, label: line.category } : null,
    })),
    warnings: checked.warnings,
  };
}

/**
 * Proposition des comptes Pennylane, par numéro de compte : correspondance
 * exacte unique et active → résolue ; sinon choix explicite parmi les
 * correspondances exactes, ou tous les comptes actifs à défaut.
 */
export function suggestAccountIds(
  lines: JournalLine[],
  refs: PublicationReferences,
): { resolved: Record<string, string | number>; choices: Record<string, PennylaneAccountRef[]> } {
  const enabled = refs.accounts.filter((account) => account.enabled !== false);
  const resolved: Record<string, string | number> = {};
  const choices: Record<string, PennylaneAccountRef[]> = {};
  const numbers = [...new Set(lines.map((line) => accountNumber(line.account)))].sort();
  for (const number of numbers) {
    const exact = enabled.filter((account) => accountNumber(account.number) === number);
    if (exact.length === 1) resolved[number] = exact[0].id;
    else choices[number] = exact.length > 0 ? exact : enabled;
  }
  return { resolved, choices };
}

// ---------------------------------------------------------------- publication

export type PublishProgress = {
  phase: "verify" | "assign";
  /** Affectations analytiques restantes. */
  pending: { lineId: number; categoryId: number }[];
  total: number;
  totalRequests: number;
};

export type PublishStepInput = {
  client: PennylaneWriter;
  registry: PublicationRegistry;
  prepared: PreparedPublication;
  approved: boolean;
  actor: string;
  baseUrl: string;
  limits: BatchLimits;
  /** Garde d'écriture : `() => validatePennylaneConfig(config, true)`, appelée avant tout envoi. */
  assertWritable: () => void;
  /** Horloge injectable (tests). */
  now?: () => number;
};

export type PublishStepResult = {
  status: "published" | "already_published" | "in_progress";
  remoteId: string | null;
  progress: BatchProgress;
};

const RELEASE_STATUSES = new Set([400, 401, 403, 404, 422]);

function progressOf(state: PublishProgress | null, requests: number, label: string): BatchProgress {
  const total = state?.total ?? 0;
  const pending = state?.pending.length ?? 0;
  return {
    processed: total - pending,
    total,
    pending,
    requests,
    totalRequests: state?.totalRequests ?? requests,
    label,
  };
}

async function checkFaeBeforeCreation(client: PennylaneReader, prepared: PreparedPublication) {
  // Lire uniquement la clôture cible, pas tout l'historique ni les factures.
  const accountIds = prepared.faeCreditAccountIds ?? [];
  if (accountIds.length === 0)
    throw new Error("Comptes FAE introuvables : contrôle des doublons impossible.");
  const lines = await allPages(client, "/ledger_entry_lines", {
    filter: JSON.stringify([
      { field: "date", operator: "eq", value: prepared.payload.date },
      { field: "journal_id", operator: "eq", value: prepared.payload.journal_id },
      { field: "ledger_account_id", operator: "in", value: accountIds },
    ]),
  });
  for (const line of lines) {
    let debit: Dec | null;
    let credit: Dec | null;
    try {
      debit = toDecimal(line.debit);
      credit = toDecimal(line.credit);
    } catch {
      debit = null;
      credit = null;
    }
    if (debit === null || credit === null) {
      throw new Error("Lecture FAE invalide : contrôle des doublons impossible.");
    }
    if (debit.isZero() && !credit.isZero()) {
      throw new Error(
        `Des lignes FAE existent déjà dans ${EXPECTED_JOURNAL_CODE.FAE} à cette clôture. ` +
          "Rapprochez-les avant toute nouvelle création.",
      );
    }
  }
}

function checkExisting(record: PublicationRecord, fingerprint: string, cutoffType: CutoffType) {
  if (record.fingerprint !== fingerprint) {
    throw new Error(
      `Une publication ${cutoffType} différente existe pour cette clôture. Rapprochez-la avant tout nouvel envoi.`,
    );
  }
  if (record.status === "pending") {
    throw new Error(
      "Résultat du précédent envoi incertain. Vérifiez Pennylane avant toute nouvelle création.",
    );
  }
}

/**
 * Une étape de publication bornée (port de `PcaPublisher.publish`). À appeler
 * jusqu'à obtenir `published` ou `already_published` ; une écriture déjà créée
 * n'est jamais renvoyée (aucun second POST).
 */
export async function publishStep(input: PublishStepInput): Promise<PublishStepResult> {
  const { client, registry, prepared, approved, actor, baseUrl, limits } = input;
  const now = input.now ?? Date.now;
  const started = now();
  const type = prepared.cutoffType;
  if (!approved) throw new Error(`Confirmez explicitement la publication ${type}.`);
  input.assertWritable();

  let requests = 0;
  const company = await client.getCurrentCompany();
  requests++;
  if (String(company.id) !== prepared.companyId)
    throw new Error("Société différente de celle de la préparation.");

  const payload = prepared.payload;
  const fingerprint = publicationFingerprint(prepared);
  const scope = publicationScope(baseUrl, String(company.id), type, payload.date);
  const label = `Publication ${type}`;

  let record = await registry.get(scope);
  if (record) {
    checkExisting(record, fingerprint, type);
    if (record.status === "complete") {
      return {
        status: "already_published",
        remoteId: record.remoteId,
        progress: progressOf(null, requests, label),
      };
    }
  }

  let remoteId = record?.remoteId ?? null;
  if (!remoteId) {
    if (type === "FAE") await checkFaeBeforeCreation(client, prepared);
    // Vérification distante : les écritures créées hors de cette application ne sont pas dupliquées.
    const entries = await allPages(client, "/ledger_entries", {
      filter: JSON.stringify([
        { field: "date", operator: "eq", value: payload.date },
        { field: "journal_id", operator: "eq", value: payload.journal_id },
      ]),
    });
    if (entries.some((e) => e.piece_number === payload.piece_number || e.label === payload.label)) {
      throw new Error(
        `Une écriture ${type} Opencell existe déjà à cette clôture dans Pennylane. Rapprochement requis.`,
      );
    }
    const reservation = await registry.insertPending({ scope, module: type, fingerprint, actor, prepared });
    if (!reservation.inserted) {
      // Un autre envoi a réservé entre-temps : on applique ses règles, sans créer.
      checkExisting(reservation.record, fingerprint, type);
      if (reservation.record.status === "complete") {
        return {
          status: "already_published",
          remoteId: reservation.record.remoteId,
          progress: progressOf(null, requests, label),
        };
      }
      throw new Error("Publication en cours par un autre envoi. Reprenez dans quelques instants.");
    }
    let response: unknown;
    try {
      requests++;
      response = await client.post("/ledger_entries", payload);
    } catch (error) {
      const status = error instanceof PennylaneApiError ? error.details.status : undefined;
      if (status !== undefined && RELEASE_STATUSES.has(status)) await registry.remove(scope);
      throw error;
    }
    const rawId = response && typeof response === "object" ? (response as Row).id : undefined;
    let createdId = "";
    try {
      createdId = String(apiId(rawId));
    } catch {
      createdId = "";
    }
    if (!createdId) {
      throw new Error(
        "Réponse de création sans identifiant : vérification manuelle requise, ne pas renvoyer.",
      );
    }
    remoteId = createdId;
    await registry.markCreated(scope, remoteId);
    record = null;
  }

  let state = (record?.progress as PublishProgress | null | undefined) ?? null;
  try {
    if (!state || state.phase === "verify") {
      state = await verifyEntry(client, prepared, remoteId, () => requests++);
      state.totalRequests += requests;
      await registry.saveProgress(scope, state);
    } else {
      state = { ...state, pending: [...state.pending], totalRequests: state.totalRequests + requests };
    }
    let done = 0;
    while (state.pending.length > 0) {
      const budgetExhausted =
        requests + 2 > limits.maxRequests || now() - started >= limits.maxSeconds * 1000;
      // Au moins une affectation par étape pour garantir l'avancement.
      if (budgetExhausted && done > 0) break;
      const { lineId, categoryId } = state.pending[0];
      requests += 2;
      state.totalRequests += 2;
      await client.put(`/ledger_entry_lines/${lineId}/categories`, [{ id: categoryId, weight: "1" }]);
      const assigned = await allPages(client, `/ledger_entry_lines/${lineId}/categories`);
      if (
        assigned.length !== 1 ||
        apiId(assigned[0].id) !== categoryId ||
        !(toDecimal(assigned[0].weight)?.equals(1) ?? false)
      ) {
        throw new Error(
          `Écriture ${remoteId} créée : affectation analytique non confirmée. Reprenez pour compléter.`,
        );
      }
      state.pending.shift();
      done++;
      await registry.saveProgress(scope, state);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Écriture Pennylane ${remoteId} déjà créée, vérification ou analytique incomplète : ${message}. ` +
        "Reprenez pour compléter sans recréer.",
      { cause: error },
    );
  }
  if (state.pending.length > 0) {
    return {
      status: "in_progress",
      remoteId,
      progress: { ...progressOf(state, requests, label), stoppedReason: "Limite du lot atteinte" },
    };
  }
  await registry.markComplete(scope);
  return { status: "published", remoteId, progress: progressOf(state, requests, label) };
}

async function verifyEntry(
  client: PennylaneReader,
  prepared: PreparedPublication,
  remoteId: string,
  count: () => void,
): Promise<PublishProgress> {
  const payload = prepared.payload;
  let requests = 1;
  count();
  const remote = ((await client.get<Row>(`/ledger_entries/${remoteId}`)) ?? {}) as Row;
  const remoteJournal = remote.journal_id ?? (remote.journal as Row | undefined)?.id;
  if (remote.date !== payload.date || String(remoteJournal) !== String(payload.journal_id)) {
    throw new Error(`Écriture ${remoteId} créée mais date ou journal non confirmé : rapprochement requis.`);
  }
  // Relire les lignes : leur ordre de réponse est indépendant de celui de la requête.
  const counting: PennylaneReader = {
    get: (path, params) => {
      requests++;
      count();
      return client.get(path, params);
    },
  };
  const received = await allPages(counting, `/ledger_entries/${remoteId}/ledger_entry_lines`);
  if (new Set(received.map((line) => apiId(line.id))).size !== received.length) {
    throw new Error("Identifiants de lignes distants dupliqués : vérification requise.");
  }
  const tally = (list: SignedLine[]) => {
    const map = new Map<string, number>();
    for (const line of list) map.set(signature(line), (map.get(signature(line)) ?? 0) + 1);
    return map;
  };
  const got = tally(received as SignedLine[]);
  const want = tally(payload.ledger_entry_lines);
  if (got.size !== want.size || [...want].some(([key, n]) => got.get(key) !== n)) {
    throw new Error(
      `Écriture ${remoteId} créée mais lignes non conformes. Ne pas recréer : rapprocher dans Pennylane.`,
    );
  }
  const grouped = new Map<string, Row[]>();
  for (const line of received) {
    const key = signature(line as SignedLine);
    grouped.set(key, [...(grouped.get(key) ?? []), line]);
  }
  const wanted = new Map<string, Set<number | null>>();
  payload.ledger_entry_lines.forEach((line, index) => {
    const key = signature(line);
    const set = wanted.get(key) ?? new Set();
    set.add(prepared.analytics[index] ?? null);
    wanted.set(key, set);
  });
  const pending: PublishProgress["pending"] = [];
  for (const [key, categories] of wanted) {
    if (categories.size > 1) {
      throw new Error(
        `Écriture ${remoteId} créée : lignes identiques avec catégories différentes, rapprochement requis.`,
      );
    }
    const categoryId = [...categories][0];
    if (categoryId === null) continue;
    for (const line of grouped.get(key) ?? []) pending.push({ lineId: apiId(line.id), categoryId });
  }
  return { phase: "assign", pending, total: pending.length, totalRequests: requests - requests };
}
