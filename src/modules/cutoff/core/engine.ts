import type { IsoDate, IsoMonth } from "@/lib/core/dates";
import type { Workbook } from "@/lib/excel/workbook";
import type { ExportVariant } from "./excel-export";
import type { ActionCode, CustomColumn, JournalResult, Row, ValidationResult } from "./types";
import type { VatReferential } from "./vat";

/**
 * Contrat commun des trois écritures : la page de cut-off est générique et ne
 * connaît que cette interface. Chaque type fournit ses colonnes, son calcul,
 * sa validation, son journal, ses totaux et son export.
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
  ;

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
  /** Rapport d'extraction joint à l'export « deux feuilles ». */
  report?: Record<string, unknown> | null;
};

export type TotalsSummary = {
  items: { key: string; label: string; value: string }[];
  coherent: boolean | null;
  coherenceMessage?: string;
};

export type CutoffEngine = {
  code: ActionCode;
  label: string;
  domain: "ventes" | "achats";
  journalCode: string;
  /** Colonnes de la grille, dans l'ordre d'affichage (hors colonnes techniques et statut). */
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
  /** Libellé des statuts « sans écriture » propres au type. */
  zeroStatusLabel?: string;
};

/** Colonnes techniques communes, en fin de grille. */
export const TECHNICAL_COLUMNS: ColumnDef[] = [
  { key: "Source", kind: "text", readOnly: true, width: 220 },
  { key: "Ligne fichier", kind: "integer", readOnly: true, width: 96 },
];
