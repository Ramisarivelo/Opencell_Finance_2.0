import type { IsoDate, IsoMonth } from "@/lib/core/dates";
import type { Workbook } from "@/lib/excel/workbook";
import type { DetectionResult, TableSpec } from "./detection";
import type { ExportVariant } from "./excel-export";
import type { ActionCode, CustomColumn, JournalResult, Row, ValidationResult } from "./types";
import type { VatReferential } from "./vat";

/**
 * Contrat commun des cinq écritures : la page de cut-off est générique et ne
 * connaît que cette interface. Chaque type fournit ses colonnes, son calcul,
 * sa validation, son journal, ses totaux, son import et son export.
 */

export type ColumnKind =
  | "text"
  | "money"
  | "date"
  | "rate"
  | "percentage"
  | "account"
  | "integer"
  | "ratio"
  | "expression"
  | "invoiceDate";

export type ColumnDef = {
  /** En-tête métier (identique à l'ancienne application et aux exports). */
  key: string;
  label?: string;
  kind: ColumnKind;
  /** Colonne calculée (lecture seule, recalculée à chaque modification). */
  calculated?: boolean;
  /** Colonne technique (lecture seule, non calculée). */
  readOnly?: boolean;
  width?: number;
  options?: readonly string[];
  placeholder?: string;
  help?: string;
};

export type EngineContext = {
  month: IsoMonth;
  closingDate: IsoDate;
  /** Taux de TVA par client (FAE, AAE). */
  vat?: VatReferential;
  /** FAE reprise des lignes comptables Pennylane (règles de préparation). */
  faeLedgerOrigin?: boolean;
  /** Rapport d'import ou d'extraction joint à l'export « deux feuilles ». */
  report?: Record<string, unknown> | null;
};

export type TotalsSummary = {
  items: { key: string; label: string; value: string }[];
  coherent: boolean | null;
  coherenceMessage?: string;
};

export type ImportOutcome = { rows: Row[]; warnings: string[]; reconciliation: Reconciliation | null };

export type Reconciliation = { coherent: boolean; alerts: string[]; details: Record<string, string | null> };

export type ImportOptions = {
  defaultAccount?: string;
  confirmType?: boolean;
  vat?: VatReferential;
};

export type CutoffEngine = {
  code: ActionCode;
  label: string;
  domain: "ventes" | "achats";
  journalCode: string;
  /** Colonnes de la grille, dans l'ordre d'affichage (hors Source / Ligne fichier / Statut). */
  columns: ColumnDef[];
  /** Comptes proposés dans la grille. */
  accountOptions?: readonly string[];
  /** Ligne vide pour une saisie manuelle. */
  newRow(): Row;
  /** Calcule une copie des lignes (colonnes calculées remplies, entrées intactes). */
  compute(rows: Row[], context: EngineContext): Row[];
  validate(computed: Row[], context: EngineContext): ValidationResult;
  buildJournal(computed: Row[], context: EngineContext, validation: ValidationResult): JournalResult;
  totals(computed: Row[]): TotalsSummary;
  exportWorkbook(input: {
    computed: Row[];
    statuses: string[];
    journal: JournalResult;
    variant: ExportVariant;
    context: EngineContext;
    customColumns: CustomColumn[];
  }): Promise<Workbook>;
  /** Nombre de lignes attendu sur la feuille d'écriture si l'export est autorisé. */
  importSpec?: TableSpec;
  importRows?(detection: DetectionResult, options: ImportOptions): ImportOutcome;
  reconcile?(rows: Row[], detection: DetectionResult, context: EngineContext): Reconciliation;
  /** Ajustement d'une ligne modifiée dans la grille (ex. priorité HT de la FNP). */
  onEdit?(previous: Row, next: Row): Row;
  /** Libellé des statuts « sans écriture » propres au type. */
  zeroStatusLabel?: string;
};

/** Colonnes techniques communes, en fin de grille. */
export const TECHNICAL_COLUMNS: ColumnDef[] = [
  { key: "Source", kind: "text", readOnly: true, width: 220 },
  { key: "Ligne fichier", kind: "integer", readOnly: true, width: 96 },
];
