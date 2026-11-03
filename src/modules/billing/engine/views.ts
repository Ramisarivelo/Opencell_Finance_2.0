import type { BillingSource, SourceIssue } from "@/lib/contracts/billing-source";
import { type IsoMonth, monthOf } from "@/lib/core/dates";
import { type Dec, dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { EPS, FIRST_MONTH_ORIGIN, lineRegimes } from "./forecast/engine";
import type { GeneratedIssue } from "./forecast/generate";
import { scenariosFromSource } from "./forecast/model";
import type { Decision, SourceRef } from "./forecast/types";
import { frequency } from "./frequency";
import type { CustomerHint, InvoiceReference } from "./reference/invoice-reference";
import type { ManualCompletion, ManualField, ManualValues } from "./reference/manual";
import { type LineProfile, type MatchLevel, resolveLineProfile } from "./reference/reclassify";

/**
 * Tables d'affichage et de téléchargement (port de `workflow.issue_table`,
 * `decision_table`, `safe_csv`) et vues dérivées de la source.
 */

type AnyIssue = (SourceIssue | GeneratedIssue) & {
  count?: number;
  locations?: { row: number | null; cell: string | null }[];
  sourceRefs?: SourceRef[];
};

export type IssueRow = {
  code: string;
  message: string;
  scenario: string;
  count: number;
  sheet: string;
  source: string;
  severity: string;
};

/** Une ligne par anomalie, avec les cellules ou lignes concernées. */
export function issueTable(issues: AnyIssue[]): IssueRow[] {
  return issues.map((item) => {
    const refs = item.sourceRefs ?? [];
    let locations: string[] = [];
    if (refs.length) {
      locations = refs.filter((r) => r.cell).map((r) => `${r.sheet}!${r.cell}`);
    } else {
      const sheet = item.sheet ?? "";
      if (item.cell) locations.push(sheet ? `${sheet}!${item.cell}` : String(item.cell));
      else if (item.row !== null && item.row !== undefined) {
        locations.push(sheet ? `${sheet}!ligne ${item.row}` : `ligne ${item.row}`);
      }
      for (const location of item.locations ?? []) {
        const address = location.cell ?? (location.row !== null ? `ligne ${location.row}` : "");
        if (address) locations.push(sheet ? `${sheet}!${address}` : address);
      }
      if (!locations.length && sheet) locations.push(sheet);
    }
    return {
      code: item.code,
      message: item.message,
      scenario: item.scenario ?? "",
      count: item.count ?? 1,
      sheet: item.sheet ?? "",
      source: locations.join(", "),
      severity: item.severity,
    };
  });
}

export const ISSUE_HEADERS = ["Code", "Message", "Scénario", "Nombre", "Feuille", "Source"];
export function issueCsvRows(issues: AnyIssue[]): (string | number)[][] {
  return [
    ISSUE_HEADERS,
    ...issueTable(issues).map((r) =>
      [r.code, r.message, r.scenario, r.count, r.sheet, r.source].map(safeCsv),
    ),
  ];
}

export type DecisionRow = {
  scenario: string;
  customer: string;
  project: string;
  month: string;
  status: string;
  source: string;
  reasons: string;
};

/** Une ligne par décision (ligne MRR ou service × mois), avec cellule source et motifs. */
export function decisionTable(decisions: Decision[]): DecisionRow[] {
  return decisions.map((d) => {
    const refs = d.sourceRefs.filter((r) => r.cell);
    const last = refs[refs.length - 1];
    return {
      scenario: d.scenario,
      customer: d.endCustomer,
      project: d.projectCode ?? "",
      month: `${d.period}-01`,
      status: d.status,
      source: last ? `${last.sheet}!${last.cell}` : "",
      reasons: d.issues.map((i) => i.message).join(" | "),
    };
  });
}

export const DECISION_HEADERS = ["Scénario", "Client", "Projet", "Mois", "Statut", "Source", "Motifs"];
export function decisionCsvRows(decisions: Decision[]): (string | number)[][] {
  return [
    DECISION_HEADERS,
    ...decisionTable(decisions).map((r) =>
      [r.scenario, r.customer, r.project, r.month, r.status, r.source, r.reasons].map(safeCsv),
    ),
  ];
}

/** Cellule CSV sûre : ni tabulation ni saut de ligne, formules neutralisées. */
export function safeCsv<T>(value: T): T | string {
  if (typeof value !== "string") return value;
  const text = value.replace(/[\t\r\n]/g, " ");
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

export function causeLabel(message: string): string {
  return message.split(" | ")[0].slice(0, 120) || "Cause non précisée";
}

export function actionFor(cause: string): string {
  const text = cause.toLowerCase();
  if (text.includes("tva") || text.includes("tax"))
    return "Compléter le taux de TVA dans Points à compléter.";
  if (text.includes("facture fact_revenue") || text.includes("client facturé")) {
    return "Compléter la ligne dans Points à compléter (ou actualiser les factures).";
  }
  if (text.includes("mouvement") || text.includes("align") || text.includes("opening")) {
    return "Corriger les blocs MRR et réimporter le fichier.";
  }
  if (text.includes("date") || text.includes("période")) return "Corriger la date ou la période dans le MRR.";
  if (text.includes("paiement") || text.includes("délai")) return "Saisir le délai de paiement du client.";
  return "Corriger la donnée indiquée puis régénérer.";
}

// --------------------------------------------------------------------------- source

export type SourceStats = {
  customers: number;
  projects: number;
  scenarios: string[];
  months: IsoMonth[];
  billingModes: string[];
};

export function sourceStats(source: BillingSource): SourceStats {
  const customers = new Set<string>();
  const projects = new Set<string>();
  const months = new Set<IsoMonth>();
  const modes = new Set<string>();
  for (const r of source.records) {
    if (r.endCustomer) customers.add(r.endCustomer);
    if (r.projectCode) projects.add(r.projectCode);
    months.add(monthOf(r.period));
    if (r.billingMode) modes.add(r.billingMode);
  }
  return {
    customers: customers.size,
    projects: projects.size,
    scenarios: source.metadata.scenarios,
    months: [...months].sort(),
    billingModes: [...modes].sort(),
  };
}

/** Montants du mois par scénario : License = Closing MRR (stock), Services = Professional services. */
export function mrrByMonth(
  source: BillingSource,
  month: IsoMonth,
): { scenario: string; nature: string; amount: string }[] {
  const totals = new Map<string, Dec>();
  for (const r of source.records) {
    if (monthOf(r.period) !== month) continue;
    if (r.sourceBlock !== "Closing" && r.sourceBlock !== "Professional Services") continue;
    const key = `${r.scenario}|${r.sourceBlock}`;
    totals.set(key, (totals.get(key) ?? ZERO).plus(dec(r.amount)));
  }
  return [...totals.entries()]
    .map(([key, amount]) => {
      const [scenario, block] = key.split("|");
      return { scenario, nature: block === "Closing" ? "License" : "Services", amount: amount.toFixed(2) };
    })
    .sort((a, b) => (a.scenario + a.nature < b.scenario + b.nature ? -1 : 1));
}

// --------------------------------------------------------------------------- compléments

export type CompletionCandidate = {
  key: string;
  projectCode: string | null;
  customer: string;
  kind: "licensing" | "services";
  subCategories: string[];
  scenarios: string[];
  match: MatchLevel | null;
  profile: LineProfile;
  /** Champs à saisir pour que la ligne soit complète. */
  needs: ManualField[];
  mrrMode: string | null;
  hint: CustomerHint | null;
  manual: ManualValues | null;
  delay: { days: number | null; source: "invoice" | "manual" | "category" | "global" | null };
};

/**
 * Lignes MRR à compléter : sans facture Fact_Revenue, ou dont les factures n'apportent
 * pas une donnée nécessaire (TVA, client facturé, Deal status, périodicité, ancrage, délai).
 * Une entrée par code projet + client, quel que soit le nombre de scénarios.
 */
export function completionCandidates(
  source: BillingSource,
  reference: InvoiceReference,
  manual: Record<string, ManualCompletion>,
  closing: IsoMonth | null,
): CompletionCandidate[] {
  const out = new Map<string, CompletionCandidate>();
  const add = (
    input: {
      kind: "licensing" | "services";
      customer: string;
      projectCode: string | null;
      subCategory: string | null;
    },
    scenario: string,
    needs: ManualField[],
    profile: LineProfile,
    mrrMode: string | null,
  ) => {
    let entry = out.get(profile.key);
    if (!entry) {
      const delayKey = [profile.fields.endCustomer.value, input.customer]
        .map(norm)
        .find((k) => k in reference.delays.lookup);
      const categoryKey = norm(
        profile.fields.revenueCategory.value ?? (input.kind === "licensing" ? "License" : "Services"),
      );
      const categoryDays = reference.delays.categoryLookup[categoryKey];
      entry = {
        key: profile.key,
        projectCode: input.projectCode,
        customer: input.customer,
        kind: input.kind,
        subCategories: [],
        scenarios: [],
        match: profile.match,
        profile,
        needs: [],
        mrrMode,
        hint: reference.customerHints[norm(input.customer)] ?? null,
        manual: profile.manual,
        delay: delayKey
          ? { days: reference.delays.lookup[delayKey], source: "invoice" }
          : typeof profile.manual?.paymentDelayDays === "number"
            ? { days: profile.manual.paymentDelayDays, source: "manual" }
            : categoryDays !== undefined
              ? { days: categoryDays, source: "category" }
              : {
                  days: reference.delays.globalDays,
                  source: reference.delays.globalDays === null ? null : "global",
                },
      };
      out.set(profile.key, entry);
    }
    if (input.subCategory && !entry.subCategories.includes(input.subCategory))
      entry.subCategories.push(input.subCategory);
    if (!entry.scenarios.includes(scenario)) entry.scenarios.push(scenario);
    for (const need of needs) if (!entry.needs.includes(need)) entry.needs.push(need);
  };
  const due = (values: Iterable<[IsoMonth, Dec]>) => {
    for (const [month, amount] of values)
      if ((closing === null || month > closing) && amount.abs().gt(EPS)) return true;
    return false;
  };

  for (const [code, scenario] of scenariosFromSource(source)) {
    for (const line of scenario.lines) {
      if (!due(line.closing)) continue;
      const input = {
        kind: "licensing" as const,
        customer: line.customer,
        projectCode: line.projectCode,
        subCategory: line.subCategory,
      };
      const profile = resolveLineProfile(input, reference, manual);
      const needs = baseNeeds(profile);
      if (!line.dealStatus && !profile.fields.dealStatus.value) needs.push("dealStatus");
      const regimes = lineRegimes(line, profile);
      if (!regimes.length) needs.push("billingMode");
      else if ((frequency(regimes[0].mode) ?? 1) > 1 && regimes[0].source === FIRST_MONTH_ORIGIN)
        needs.push("anchorDate");
      if (needs.length || !profile.match) add(input, code, needs, profile, line.billingMode);
    }
    for (const service of scenario.services) {
      if (!due([...service.values].map(([m, v]) => [m, v.amount] as [IsoMonth, Dec]))) continue;
      const input = {
        kind: "services" as const,
        customer: service.customer,
        projectCode: service.projectCode,
        subCategory: service.subCategory,
      };
      const profile = resolveLineProfile(input, reference, manual);
      const needs = baseNeeds(profile);
      if (needs.length || !profile.match) add(input, code, needs, profile, null);
    }
  }
  return [...out.values()].sort(
    (a, b) =>
      a.customer.localeCompare(b.customer, "fr") ||
      String(a.projectCode).localeCompare(String(b.projectCode), "fr"),
  );
}

function baseNeeds(profile: LineProfile): ManualField[] {
  const needs: ManualField[] = [];
  if (!profile.fields.billableCustomer.value) needs.push("billableCustomer");
  if (!profile.fields.vatRate.value) needs.push("vatRate");
  return needs;
}
