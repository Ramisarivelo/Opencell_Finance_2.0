import type { IsoDate } from "@/lib/core/dates";
import type { Dec } from "@/lib/core/money";
import { decString, frDay } from "@/modules/cutoff/core/parsing";
import type { Row } from "@/modules/cutoff/core/types";
import type { PennylaneDocument } from "../cutoff-types";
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
 * Projection des factures clients Pennylane en lignes PCA (port de `pca_loading.py`
 * et `pca_lines.py`) : montants HT de ligne, période, analytique, éligibilité.
 * La lecture HTTP (parallèle, cache, reprise) est dans `extraction.ts`.
 */

export type Allocation = { code: string; group: string; weight: unknown };

const CUSTOMER_ENDPOINTS = new Set(["customer_documents", "customer_invoices", "customer_invoice"]);
const CUSTOMER_TYPES = new Set(["customer_invoice", "sales_invoice", "outgoing_invoice", "client_invoice"]);
const LABEL_KEYS = ["invoicelines_detailslabel", "details_label", "label", "description"];
export const ANALYTIC_KEYS = [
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

export function textOf(value: unknown): string {
  if (isMapping(value)) return pyStr(or(value.name, value.label, ""));
  return truthy(value) ? pyStr(value) : "";
}

export function customerName(header: JsonObject): string {
  return textOf(
    or(header.customer_name, header._resolved_customer_name, header.customer, header.client),
  ).trim();
}

export function analyticCode(value: unknown): string {
  if (isMapping(value)) return textOf(or(value.analytical_code, value.analytic_code, value.code, "")).trim();
  return textOf(value).trim();
}

export function directAnalytic(line: JsonObject): string {
  for (const key of ["analytic_code", "analytical_code", "analytic"]) {
    const code = analyticCode(line[key]);
    if (code) return code;
  }
  return "";
}

export function pick(value: JsonObject, keys: string[]): JsonObject {
  const result: JsonObject = {};
  for (const key of keys) if (key in value) result[key] = clone(value[key]);
  return result;
}

export function payloadItems(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (!isMapping(payload)) return null;
  for (const key of ["items", "data", "results"])
    if (Array.isArray(payload[key])) return payload[key] as unknown[];
  return null;
}

export function cursorOf(value: unknown): string | null {
  return truthy(value) ? pyStr(value) : null;
}

export function selectAnalytic(line: JsonObject, header: JsonObject): [string, string] {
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
