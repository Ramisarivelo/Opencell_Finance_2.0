import { type IsoDate, isIsoDate } from "@/lib/core/dates";
import { D, type Dec } from "@/lib/core/money";
import { AGING_BUCKETS, type AgingBucket, type OverdueRow, type Treatment } from "./types";

/**
 * Logique d'affichage de la grille, en fonctions pures (testées) : états visuels
 * d'une ligne, tri, segments, indicateurs et fraîcheur de la synchronisation.
 */

/** Au-delà de cette ancienneté, la page relance une synchronisation incrémentale. */
export const FRESH_MS = 3 * 60_000;
/** Une facture reste « Nouvelle » pendant cette durée après sa première apparition. */
export const NEW_WINDOW_MS = 7 * 24 * 3_600_000;

export type MonthRelation = "past" | "current" | "future";

/** Position du mois d'une date par rapport au mois en cours. */
export function monthRelation(date: IsoDate, today: IsoDate): MonthRelation {
  const month = date.slice(0, 7);
  const current = today.slice(0, 7);
  return month < current ? "past" : month === current ? "current" : "future";
}

export const ALERT_MESSAGE =
  "Date attendue antérieure au mois en cours : corrigez-la pour refléter l’encaissement réellement espéré.";

/** Écart en mois entre le mois de `date` et celui de `today` (positif si `date` est avant). */
export function monthsBefore(date: IsoDate, today: IsoDate): number {
  const index = (iso: IsoDate) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
  return index(today) - index(date);
}

export type AlertLevel = "warning" | "danger";

export type RowVisual = {
  treatment: Treatment;
  relation: MonthRelation;
  /** Contour discret : règlement espéré ce mois-ci. */
  ring: boolean;
  /** Alerte : date attendue antérieure au mois en cours. */
  alert: boolean;
  /** Avertissement : mois précédent ; danger : deux mois ou plus avant le mois en cours. */
  alertLevel: AlertLevel | null;
  alertMessage: string | null;
};

/** États visuels d'une ligne selon son statut et la date attendue effective (saisie en cours incluse). */
export function rowVisual(input: { treatment: Treatment; expectedDate: IsoDate; today: IsoDate }): RowVisual {
  const relation = monthRelation(input.expectedDate, input.today);
  return {
    treatment: input.treatment,
    relation,
    ring: relation === "current",
    alert: relation === "past",
    alertLevel:
      relation !== "past" ? null : monthsBefore(input.expectedDate, input.today) >= 2 ? "danger" : "warning",
    alertMessage: relation === "past" ? ALERT_MESSAGE : null,
  };
}

/** Saisie « jj/mm/aaaa » (séparateurs / - .) → date ISO, `null` si invalide. */
export function parseFrDate(text: string): IsoDate | null {
  const match = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*$/.exec(text);
  if (!match) return null;
  const iso = `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : null;
}

/** « Nouvelle » : apparue après la première synchronisation, récente, et non traitée. */
export function isNewInvoice(input: {
  firstSeenAt: string;
  initialSyncAt: string | null;
  validated: boolean;
  nowMs: number;
}): boolean {
  if (input.validated || !input.initialSyncAt) return false;
  const seen = Date.parse(input.firstSeenAt);
  return seen > Date.parse(input.initialSyncAt) && input.nowMs - seen < NEW_WINDOW_MS;
}

/**
 * Tri par défaut : « À traiter » d'abord, les nouvelles factures en tête, puis
 * le retard le plus ancien (échéance croissante), puis le numéro.
 */
export function sortRows<T extends Pick<OverdueRow, "treatment" | "isNew" | "dueDate" | "invoiceNumber">>(
  rows: T[],
): T[] {
  const rank = (row: T) => (row.treatment === "À traiter" ? (row.isNew ? 0 : 1) : 2);
  return [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0) ||
      a.invoiceNumber.localeCompare(b.invoiceNumber, "fr", { numeric: true }),
  );
}

export type Segment = "À traiter" | "Traité" | "Toutes";
export const SEGMENTS: Segment[] = ["À traiter", "Traité", "Toutes"];

export function segmentCounts(rows: Pick<OverdueRow, "treatment">[]): Record<Segment, number> {
  const todo = rows.filter((r) => r.treatment === "À traiter").length;
  return { "À traiter": todo, Traité: rows.length - todo, Toutes: rows.length };
}

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

export function filterRows<T extends Pick<OverdueRow, "treatment" | "customer" | "invoiceNumber">>(
  rows: T[],
  segment: Segment,
  query: string,
): T[] {
  const needle = fold(query.trim());
  return rows.filter(
    (row) =>
      (segment === "Toutes" || row.treatment === segment) &&
      (needle === "" || fold(`${row.customer} ${row.invoiceNumber}`).includes(needle)),
  );
}

export type CurrencyTotal = { currency: string; amount: string; count: number };

function totalsByCurrency(rows: Pick<OverdueRow, "currency" | "remaining">[]): CurrencyTotal[] {
  const map = new Map<string, { amount: Dec; count: number }>();
  for (const row of rows) {
    const entry = map.get(row.currency) ?? { amount: new D(0), count: 0 };
    entry.amount = entry.amount.plus(row.remaining);
    entry.count += 1;
    map.set(row.currency, entry);
  }
  return [...map]
    .map(([currency, v]) => ({ currency, amount: v.amount.toFixed(2), count: v.count }))
    .sort((a, b) => b.count - a.count || a.currency.localeCompare(b.currency));
}

export type Summary = {
  count: number;
  total: CurrencyTotal[];
  todo: CurrencyTotal[];
  todoCount: number;
  buckets: { bucket: AgingBucket; count: number; amount: string }[];
  /** Devise des montants des tranches (la plus fréquente). */
  bucketCurrency: string;
  otherCurrencies: boolean;
};

export function summarize(rows: OverdueRow[]): Summary {
  const todo = rows.filter((r) => r.treatment === "À traiter");
  const total = totalsByCurrency(rows);
  const bucketCurrency = total[0]?.currency ?? "EUR";
  return {
    count: rows.length,
    total,
    todo: totalsByCurrency(todo),
    todoCount: todo.length,
    bucketCurrency,
    otherCurrencies: total.length > 1,
    buckets: AGING_BUCKETS.map((bucket) => {
      const inBucket = rows.filter((r) => r.agingBucket === bucket);
      const amount = inBucket
        .filter((r) => r.currency === bucketCurrency)
        .reduce((acc, r) => acc.plus(r.remaining), new D(0));
      return { bucket, count: inBucket.length, amount: amount.toFixed(2) };
    }),
  };
}

export type SyncAge = { kind: "never" | "now" | "minutes" | "hours" | "days"; count: number };

/** Fraîcheur de la synchronisation, sans texte : l'interface la traduit (`sync.age.<kind>`). */
export function syncAge(lastSyncAt: string | null, nowMs: number): SyncAge {
  if (!lastSyncAt) return { kind: "never", count: 0 };
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(lastSyncAt)) / 1000));
  if (seconds < 45) return { kind: "now", count: 0 };
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return { kind: "minutes", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { kind: "hours", count: hours };
  return { kind: "days", count: Math.floor(hours / 24) };
}

/** Indicateur « mis à jour il y a … » en français (l'interface traduit `syncAge`). */
export function syncAgeLabel(lastSyncAt: string | null, nowMs: number): string {
  const { kind, count } = syncAge(lastSyncAt, nowMs);
  if (kind === "never") return "jamais synchronisé";
  if (kind === "now") return "mis à jour à l’instant";
  if (kind === "minutes") return `mis à jour il y a ${count} min`;
  if (kind === "hours") return `mis à jour il y a ${count} h`;
  return `mis à jour il y a ${count} ${count > 1 ? "jours" : "jour"}`;
}

/** Une synchronisation incrémentale est due : jamais faite ou plus ancienne que `FRESH_MS`. */
export function refreshDue(lastSyncAt: string | null, nowMs: number): boolean {
  return !lastSyncAt || nowMs - Date.parse(lastSyncAt) > FRESH_MS;
}

/** Clés de messages des libellés (les valeurs internes restent les codes français stockés/testés). */
export const SEGMENT_KEY: Record<Segment, "todo" | "processed" | "all"> = {
  "À traiter": "todo",
  Traité: "processed",
  Toutes: "all",
};
export const TREATMENT_KEY: Record<Treatment, "todo" | "processed"> = {
  "À traiter": "todo",
  Traité: "processed",
};
export const bucketKey = (bucket: AgingBucket) => `b${AGING_BUCKETS.indexOf(bucket) + 1}` as const;
