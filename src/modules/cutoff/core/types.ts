import type { IsoDate, IsoMonth } from "@/lib/core/dates";

/**
 * Types communs aux écritures de cut-off (PCA, FAE, AAE).
 *
 * Une ligne de saisie est un dictionnaire « colonne métier → texte » : les
 * en-têtes sont ceux de l'ancienne application (« Montant HT », « Date
 * début »…). Toutes les valeurs restent des chaînes : montants en décimal
 * exact (« 1234.5 »), dates ISO (« 2026-08-31 ») lorsqu'elles sont lisibles,
 * sinon le texte saisi tel quel pour que la validation le signale. Aucune
 * valeur illisible n'est convertie silencieusement en zéro.
 */
export type ActionCode = "PCA" | "FAE" | "AAE";
export const ACTION_CODES: readonly ActionCode[] = ["PCA", "FAE", "AAE"];

export type CellValue = string | null;
export type Row = Record<string, CellValue>;

export type Severity = "bloquant" | "avertissement" | "info";

export type Problem = {
  /** Ligne de la grille (1 = première ligne) ; 0 pour un contrôle global. */
  line: number;
  code: string;
  severity: Severity;
  /** Message français (tests, exports) ; l'interface le traduit à partir de `code` et `params`. */
  message: string;
  /** Valeurs insérées dans le message traduit (numéros de ligne, taux…). */
  params?: Record<string, string | number>;
};

export type RowStatus = "vide" | "valide" | "valide_avertissement" | "invalide" | "exclue" | "sans_pca";

export type ValidationResult = {
  problems: Problem[];
  statuses: RowStatus[];
  hasBlocking: boolean;
};

export function errorsOf(result: ValidationResult): Problem[] {
  return result.problems.filter((problem) => problem.severity === "bloquant");
}

export function warningsOf(result: ValidationResult): Problem[] {
  return result.problems.filter((problem) => problem.severity === "avertissement");
}

export function infosOf(result: ValidationResult): Problem[] {
  return result.problems.filter((problem) => problem.severity === "info");
}

/** Ligne d'écriture comptable (montants en chaînes décimales au centime). */
export type JournalLine = {
  date: IsoDate;
  journalCode: string;
  account: string;
  pieceLabel: string;
  lineLabel: string;
  debit: string | null;
  credit: string | null;
  family: string | null;
  category: string | null;
  /** « Ligne source » : numéro de ligne de la grille. */
  sourceLine: number | string | null;
  /** Position unique dans la grille (0-based), pour les filtres ; null pour une ligne agrégée. */
  position: number | null;
};

export type JournalResult = {
  lines: JournalLine[];
  hasBlocking: boolean;
  exportAllowed: boolean;
  excludedLines: number[];
  sourceLineCount: number;
  retainedLineCount: number;
};

export type Balance = {
  totalDebit: string;
  totalCredit: string;
  difference: string;
  balanced: boolean;
};

/** Contexte de calcul d'un mois de clôture. */
export type CutoffContext = {
  month: IsoMonth;
  closingDate: IsoDate;
};

export type CustomColumnKind = "texte" | "nombre" | "date";
export type CustomColumn = { name: string; kind: CustomColumnKind };
