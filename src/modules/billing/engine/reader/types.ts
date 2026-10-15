import type { IsoDate } from "@/lib/core/dates";
import type { GridValue } from "./grid";

/** Dimensions d'une ligne de détail MRR (valeurs source nettoyées). */
export const DIMENSIONS = [
  "endCustomer",
  "dealStatus",
  "projectCode",
  "projectName",
  "revenueSubcategory",
  "billingMode",
  "annualRenewalDate",
  "billingStartDate",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** Nom Python des dimensions (messages et champs des anomalies). */
export const DIMENSION_FIELD: Record<Dimension, string> = {
  endCustomer: "end_customer",
  dealStatus: "deal_status",
  projectCode: "project_code",
  projectName: "project_name",
  revenueSubcategory: "revenue_subcategory",
  billingMode: "billing_mode",
  annualRenewalDate: "annual_renewal_date",
  billingStartDate: "billing_start_date",
};

export const BLOCKS: Record<string, string> = {
  "opening mrr": "Opening",
  churn: "Churn",
  downsell: "Downsell",
  upsell: "Upsell",
  new: "New",
  "closing mrr": "Closing",
};
export const BLOCK_ROLES = ["Opening", "Churn", "Downsell", "Upsell", "New", "Closing"] as const;
export const MOVEMENTS = ["Churn", "Downsell", "Upsell", "New"] as const;
export type Movement = (typeof MOVEMENTS)[number];

export const MODES: Record<string, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  "semi annual": "Semi-annual",
  annual: "Annual",
};
export const MODE_VALUES = new Set(Object.values(MODES));

/** Ligne source (équivalent de `raw_data`). */
export type RawRow = {
  sourceId: string;
  sourceSheet: string;
  sourceRow: number;
  scenario: string;
  revenueCategory: string | null;
  sourceBlock: string;
  dims: Record<Dimension, GridValue>;
  startDate: GridValue;
  lineNumber: number | null;
  rowKey: string | null;
};

/** Observation mensuelle (équivalent de `data`), montants et périodes éventuellement invalides. */
export type Observation = {
  sourceId: string;
  sourceSheet: string;
  sourceRow: number;
  sourceCell: string;
  sourceColumn: string;
  sourceFormula: string | null;
  scenario: string;
  revenueCategory: string | null;
  sourceBlock: string;
  dims: Record<Dimension, GridValue>;
  period: IsoDate | null;
  periodRaw: GridValue;
  amount: string | null;
  amountRaw: GridValue;
  startDate: GridValue;
  lineNumber: number | null;
  rowKey: string | null;
};

/** Séries de contrôle d'une feuille v6 (synthèse, services, revenus par client). */
export type SheetControls = {
  summaryClosing: Record<IsoDate, string> | null;
  servicesTotal: Record<IsoDate, string> | null;
  customers: Record<string, Record<IsoDate, string>>;
  customerLicensing: Record<string, Record<IsoDate, string>>;
  customerServices: Record<string, Record<IsoDate, string>>;
  firstMonth: IsoDate;
};

export type MonthColumn = { col: number; period: IsoDate | null; header: GridValue };
