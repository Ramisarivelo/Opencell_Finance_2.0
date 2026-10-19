import type { IssueSeverity } from "@/lib/contracts/billing-source";
import type { IsoDate, IsoMonth } from "@/lib/core/dates";
import type { FieldSource } from "../reference/reclassify";

/** Les 30 colonnes du classeur « Revenue.xlsx » (REFERENCE_COLUMNS de l'ancienne application). */
export const REVENUE_COLUMNS = [
  { header: "End customer", key: "endCustomer", type: "text" },
  { header: "Billable customer", key: "billableCustomer", type: "text" },
  { header: "Short code", key: "shortCode", type: "text" },
  { header: "Long code", key: "longCode", type: "text" },
  { header: "Project", key: "project", type: "text" },
  { header: "TransType", key: "transType", type: "text" },
  { header: "Invoice ID", key: "invoiceId", type: "date" },
  { header: "VAT rate", key: "vatRate", type: "rate" },
  { header: "Invoice Line ID", key: "invoiceLineId", type: "text" },
  { header: "Source", key: "source", type: "text" },
  { header: "Revenue category", key: "revenueCategory", type: "text" },
  { header: "Revenue sub-category", key: "revenueSubCategory", type: "text" },
  { header: "Invoice date", key: "invoiceDate", type: "date" },
  { header: "Accrual date", key: "accrualDate", type: "date" },
  { header: "Period start date", key: "periodStartDate", type: "date" },
  { header: "Period end date", key: "periodEndDate", type: "date" },
  { header: "Payment terms", key: "paymentTerms", type: "text" },
  { header: "Due date", key: "dueDate", type: "date" },
  { header: "Payment status", key: "paymentStatus", type: "text" },
  { header: "Date paid", key: "datePaid", type: "date" },
  { header: "Date payment expected", key: "datePaymentExpected", type: "date" },
  { header: "Bad debt status", key: "badDebtStatus", type: "text" },
  { header: "Bad debt transfer date", key: "badDebtTransferDate", type: "date" },
  { header: "Currency", key: "currency", type: "text" },
  { header: "Base Amount Ex VAT", key: "baseAmountExVat", type: "money" },
  { header: "Amount Inc VAT", key: "amountIncVat", type: "money" },
  { header: "Amount VAT", key: "amountVat", type: "money" },
  { header: "Deal status", key: "dealStatus", type: "text" },
  { header: "Sales status", key: "salesStatus", type: "text" },
  { header: "Note", key: "note", type: "text" },
] as const;

export type RevenueColumn = (typeof REVENUE_COLUMNS)[number];
export type ColumnKey = RevenueColumn["key"];

export const STATUSES = ["READY", "INCOMPLETE", "BLOCKED", "NOT_DUE", "NO_AMOUNT"] as const;
export type DecisionStatus = (typeof STATUSES)[number];

/** Référence de traçabilité : cellule source ou origine de l'ancrage. */
export type SourceRef = {
  role: string;
  sourceId?: string | null;
  sheet?: string | null;
  row?: number | null;
  cell?: string | null;
  /** Clé de ligne MRR (n° de ligne v6, « 54#2 »…). */
  line?: string | null;
  origin?: string;
  date?: IsoDate | null;
};

export type EngineIssue = {
  code: string;
  message: string;
  /** Paramètres du message (mois/dates ISO, nombres) pour le rendu dans la langue de l'interface. */
  params?: Record<string, string | number>;
  blocking: boolean;
  severity: IssueSeverity;
  scenario: string | null;
  sourceRefs?: SourceRef[];
};

/** Ligne générée : 30 colonnes (chaînes ; dates ISO, montants décimaux) + colonnes techniques. */
export type ForecastRow = Record<ColumnKey, string | null> & {
  scenario: string;
  decisionId: string;
  status: DecisionStatus;
  alerts: string | null;
  billingMode: string;
  anchorDate: IsoDate | null;
  anchorOrigin: string | null;
  sourceRefs: SourceRef[];
  /** Licence (ligne MRR récurrente) ou prestation de services. */
  kind: "licensing" | "services";
  /** Clé du complément (code projet + client) et source de chaque champ reclassé. */
  completionKey: string;
  fieldSources: Partial<Record<ColumnKey | "paymentDelay", FieldSource | null>>;
};

export type Decision = {
  decisionId: string;
  scenario: string;
  endCustomer: string;
  projectCode: string | null;
  period: IsoMonth;
  status: DecisionStatus;
  issues: EngineIssue[];
  sourceRefs: SourceRef[];
};
