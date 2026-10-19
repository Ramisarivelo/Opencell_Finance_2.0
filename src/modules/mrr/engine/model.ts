import type { IsoMonth } from "@/lib/core/dates";
import { type Lang, mrrT } from "../i18n";
import type { Frequency } from "./schema";

/**
 * Modèle du module (sérialisable : montants en chaînes décimales, mois YYYY-MM).
 *
 * Une version contient des scénarios ; chaque scénario des lignes MRR
 * (Client × Projet × Produit) avec un MRR par mois de l'horizon, et des lignes
 * Professional Services. Un mois ≤ mois de clôture est RÉEL (verrouillé),
 * un mois postérieur est PRÉVISIONNEL (modifiable).
 */
export type VersionStatus = "DRAFT" | "VALIDATED" | "ARCHIVED";
export type LineOrigin = "fact_revenue" | "import" | "manual";
export type PsSource = "fact_revenue" | "import" | "manual";

export type Horizon = { start: IsoMonth; end: IsoMonth };

export type Scenario = { id: string; code: string; label: string; position: number };

export type MrrLine = {
  id: string;
  scenarioId: string;
  client: string;
  projectCode: string;
  /** Nom du projet (facultatif) : affiché à côté du code partout. */
  projectName?: string | null;
  product: string;
  /** Date de début / d'ancrage de facturation (AAAA-MM-JJ), facultative. */
  startDate?: string | null;
  frequency: Frequency;
  vatPercent: "0" | "20" | null;
  origin: LineOrigin;
  position: number;
  /** MRR par mois (non nuls uniquement) ; absent = 0 dans l'horizon. */
  values: Record<IsoMonth, string>;
};

export type PsRow = {
  id: string;
  scenarioId: string;
  client: string;
  projectCode: string | null;
  projectName?: string | null;
  product: string | null;
  month: IsoMonth;
  amount: string;
  vatPercent: "0" | "20" | null;
  source: PsSource;
  sourceSheet: string | null;
  sourceCell: string | null;
};

export type VersionMeta = {
  id: string;
  mrrId: string;
  number: number;
  status: VersionStatus;
  revision: number;
  parentVersionId: string | null;
  origin: string;
  note: string | null;
  /** Libellé libre de la version. */
  label: string | null;
  actualsSource: "fact_revenue" | "import" | "none";
  actualsSyncedAt: string | null;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  validatedAt: string | null;
  validatedBy: string | null;
};

export type VersionData = {
  version: VersionMeta;
  closingMonth: IsoMonth;
  horizon: Horizon;
  scenarios: Scenario[];
  lines: MrrLine[];
  ps: PsRow[];
};

/** Contenu brut d'une version à créer (import, initialisation, report). */
export type ContentScenario = { key: string; code: string; label: string };
export type ContentLine = {
  scenarioKey: string;
  client: string;
  projectCode: string;
  projectName?: string | null;
  product: string;
  startDate?: string | null;
  frequency: Frequency;
  vatPercent: "0" | "20" | null;
  origin: LineOrigin;
  values: Record<IsoMonth, string>;
};
export type ContentPs = {
  scenarioKey: string;
  client: string;
  projectCode: string | null;
  projectName?: string | null;
  product: string | null;
  month: IsoMonth;
  amount: string;
  vatPercent: "0" | "20" | null;
  source: PsSource;
  sourceSheet: string | null;
  sourceCell: string | null;
};
export type MrrContent = {
  horizon: Horizon;
  scenarios: ContentScenario[];
  lines: ContentLine[];
  ps: ContentPs[];
};

/** Modification atomique d'une version brouillon (appliquée côté serveur dans une transaction). */
export type NewLine = {
  /** Identifiant temporaire (« new:… ») référencé par `values`. */
  tempId: string;
  scenarioId: string;
  client: string;
  projectCode: string;
  projectName?: string | null;
  product: string;
  startDate?: string | null;
  frequency: Frequency;
  vatPercent: "0" | "20" | null;
};
export type LineUpdate = {
  id: string;
  client?: string;
  projectCode?: string;
  projectName?: string | null;
  product?: string;
  startDate?: string | null;
  frequency?: Frequency;
  vatPercent?: "0" | "20" | null;
};
export type NewPs = Omit<PsRow, "id" | "source" | "sourceSheet" | "sourceCell"> & { tempId: string };
export type PsUpdate = Partial<Omit<PsRow, "id" | "scenarioId" | "source" | "sourceSheet" | "sourceCell">> & {
  id: string;
};
export type MrrPatch = {
  scenarios?: {
    create?: { tempId: string; code: string; label: string; copyFrom?: string | null }[];
    update?: { id: string; code?: string; label?: string }[];
    delete?: string[];
  };
  lines?: { create?: NewLine[]; update?: LineUpdate[]; delete?: string[] };
  /** Nouveau MRR du mois (0 supprime la valeur). */
  values?: { lineId: string; month: IsoMonth; amount: string }[];
  ps?: { create?: NewPs[]; update?: PsUpdate[]; delete?: string[] };
};

export const NEW_ID_PREFIX = "new:";

export function isTempId(id: string): boolean {
  return id.startsWith(NEW_ID_PREFIX);
}

/** Mois réel (verrouillé) ? */
export function isActualMonth(month: IsoMonth, closingMonth: IsoMonth): boolean {
  return month <= closingMonth;
}

/** « SU-ACME-01 · Plateforme » : code projet suivi du nom s'il existe (le tiret du classeur = vide). */
export function projectLabel(code: string | null | undefined, name?: string | null): string {
  const trimmed = (name ?? "").trim();
  const base = (code ?? "").trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return base;
  return base ? `${base} · ${trimmed}` : trimmed;
}

export const VERSION_STATUS_LABELS: Record<VersionStatus, string> = {
  DRAFT: "Brouillon",
  VALIDATED: "Validée",
  ARCHIVED: "Archivée",
};

export const DEFAULT_SCENARIOS: ContentScenario[] = [
  { key: "BC", code: "BC", label: "Board - Forecast" },
  { key: "SF", code: "SF", label: "Sales - Funnel" },
];

/** Libellé d'un statut de version dans la langue demandée (clé `engine.status.<statut>`). */
export function versionStatusLabel(status: VersionStatus, lang: Lang = "fr"): string {
  return mrrT(lang)(`engine.status.${status}`);
}
