import "server-only";
import { createHash } from "node:crypto";
import type {
  BillingSource,
  MrrRole,
  MrrSourceRecord,
  Recap,
  RecapScenario,
  SourceIssue,
} from "@/lib/contracts/billing-source";
import { MRR_ROLES, PROFESSIONAL_SERVICES_BLOCK } from "@/lib/contracts/billing-source";
import { frMonth } from "@/lib/core/format";
import { type Dec, toNumber, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { calculateMrr } from "../engine/calculate";
import { checkVersion } from "../engine/controls";
import type { VersionData } from "../engine/model";
import { listNegatives, type NegativeAck, negativeKey, unconfirmedCount } from "../engine/negatives";
import { billingMonthly, billingRoles, computeScenario, linesToRows } from "../engine/scenario";
import { type Lang, mrrT } from "../i18n";

/**
 * Port des règles de `mrr_input/billing_adapter.py` : une version VALIDÉE du
 * module devient la source de la Base de facturation.
 *
 * - refus si une anomalie bloquante subsiste (contrôles du module) ;
 * - refus d'une ligne PS sans projet ou produit, d'un doublon PS, ou d'une
 *   prestation présente à la fois dans le MRR et les PS (double comptage) ;
 * - six enregistrements par ligne × mois (Opening, Churn, Downsell, Upsell, New,
 *   Closing) avec le signe métier : Churn et Downsell négatifs ;
 * - un enregistrement par ligne PS (catégorie et bloc « Professional Services »).
 */

export class BillingTransferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BillingTransferError";
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function sheetName(code: string, label: string): string {
  if (code === "BC") return "Board - Forecast";
  if (code === "SF") return "Sales - Funnel";
  return label.trim() || `MRR - ${code}`;
}

function identity(scenario: string, client: string, project: string | null, product: string | null) {
  return [scenario, client, project, product].map((v) => norm(v)).join("\u0000");
}

/** `lang` : langue des messages d'erreur et d'avertissement (le classeur de facturation reste inchangé). */
export function buildBillingSource(
  data: VersionData,
  lang: Lang = "fr",
  acks: NegativeAck[] = [],
): BillingSource {
  const t = mrrT(lang);
  if (data.version.status !== "VALIDATED") {
    throw new BillingTransferError(t("facts.billing.onlyValidated"));
  }
  if (data.lines.length === 0 && data.ps.length === 0) {
    throw new BillingTransferError(t("facts.billing.noLines"));
  }
  const scenarios = [...data.scenarios].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  // Contrôles PS (port de build_billing_reader) avant tout calcul.
  const recurring = new Set<string>();
  for (const scenario of scenarios) {
    for (const line of data.lines.filter((l) => l.scenarioId === scenario.id)) {
      recurring.add(identity(scenario.code, line.client, line.projectCode, line.product));
    }
  }
  const psSeen = new Set<string>();
  for (const row of data.ps) {
    const scenario = data.scenarios.find((s) => s.id === row.scenarioId);
    if (!scenario) throw new BillingTransferError(t("facts.billing.psNoScenario"));
    if (!row.projectCode || !row.product) {
      throw new BillingTransferError(t("facts.billing.psNeedsProjectProduct", { client: row.client }));
    }
    const key = `${identity(scenario.code, row.client, row.projectCode, row.product)}\u0000${row.month}`;
    if (psSeen.has(key)) throw new BillingTransferError(t("facts.billing.psDuplicate"));
    psSeen.add(key);
    if (recurring.has(identity(scenario.code, row.client, row.projectCode, row.product))) {
      throw new BillingTransferError(t("facts.billing.doubleCount"));
    }
  }
  // MRR négatif : jamais bloquant ici (la règle de facturation est appliquée côté Base de facturation) ;
  // le statut de confirmation accompagne chaque enregistrement concerné.
  const negatives = listNegatives(data, acks);
  const negativeByKey = new Map(negatives.map((item) => [item.key, item]));
  const report = checkVersion(data, lang, acks);
  const rows = scenarios.flatMap((scenario) =>
    linesToRows(
      data.lines.filter((line) => line.scenarioId === scenario.id),
      data.horizon,
      scenario.code,
    ),
  );
  const calculation = rows.length
    ? calculateMrr(rows, { openingConvention: "reference" })
    : { rows: [], issues: [], valid: true };
  const blocking = [
    ...calculation.issues.filter((issue) => issue.blocking).map((issue) => issue.message),
    ...report.blocking.map((control) => `${control.label} (${control.count})`),
  ];
  if (blocking.length) {
    const unique = [...new Set(blocking)];
    throw new BillingTransferError(
      t("facts.billing.blocked", {
        list: `${unique.slice(0, 5).join("; ")}${unique.length > 5 ? " …" : ""}`,
      }),
    );
  }
  const versionId = data.version.id;
  const records: MrrSourceRecord[] = [];
  const lineCounts: Record<string, number> = {};
  for (const scenario of scenarios) {
    const sheet = sheetName(scenario.code, scenario.label);
    // Mouvements : règle DAX au niveau code projet (voir engine/codes.ts), répartis sur les lignes ;
    // la Reactivation est repliée dans New (disposition de la Base de facturation).
    const scenarioLines = data.lines.filter((line) => line.scenarioId === scenario.id);
    const computation = computeScenario(scenarioLines, data.horizon, data.closingMonth, scenario.code);
    const sortedLines = [...scenarioLines].sort((a, b) => {
      const ka = [a.client, a.projectCode, a.product].join("|");
      const kb = [b.client, b.projectCode, b.product].join("|");
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    const order = new Map<string, number>();
    for (const line of sortedLines) {
      order.set(line.id, order.size + 1);
      const lineNumber = order.size;
      for (const row of computation.lineRows.get(line.id) ?? []) {
        const roles = billingRoles(row);
        const amounts: Record<MrrRole, Dec> = {
          Opening: row.previousMrr,
          Churn: roles.churn,
          Downsell: roles.downsell,
          Upsell: roles.upsell,
          New: roles.newMrr,
          Closing: row.mrr,
        };
        const sourceKey = [
          scenario.code,
          line.client,
          line.projectCode,
          line.product,
          `${row.period}-01`,
        ].join("|");
        const prefix = `mrr-module:${versionId}:${sha256(sourceKey).slice(0, 16)}`;
        const negative = row.mrr.lt(0)
          ? negativeByKey.get(
              negativeKey({
                scenarioCode: scenario.code,
                client: line.client,
                projectCode: line.projectCode,
                product: line.product,
                month: row.period,
              }),
            )
          : undefined;
        for (const role of MRR_ROLES) {
          records.push({
            ...(negative ? { negativeMrr: { confirmed: negative.ack !== null } } : {}),
            scenario: scenario.code,
            endCustomer: line.client,
            projectCode: line.projectCode,
            projectName: line.projectName ?? null,
            revenueSubcategory: line.product,
            revenueCategory: "Licensing",
            dealStatus: null,
            billingMode: line.frequency,
            mrrVatPercent: line.vatPercent ?? null,
            annualRenewalDate: null,
            billingStartDate: null,
            startDate: line.startDate ?? null,
            period: `${row.period}-01`,
            sourceBlock: role,
            amount: amounts[role].toFixed(2),
            sourceSheet: sheet,
            sourceRow: lineNumber,
            sourceId: `${prefix}:${role}`,
            sourceCell: `${sheet}!${role}:${lineNumber}`,
            sourceColumn: role,
            lineNumber,
            rowKey: `${scenario.code}:${lineNumber}`,
          });
        }
      }
    }
    lineCounts[scenario.code] = order.size;
  }
  const psIdentities = new Map<string, number>();
  for (const row of data.ps) {
    const scenario = data.scenarios.find((s) => s.id === row.scenarioId);
    if (!scenario) continue;
    const key = identity(scenario.code, row.client, row.projectCode, row.product);
    if (!psIdentities.has(key)) psIdentities.set(key, psIdentities.size + 1);
    const lineNumber = psIdentities.get(key) as number;
    const sourceId = `ps-module:${sha256(JSON.stringify([scenario.code, row.client, row.projectCode, row.product, row.month])).slice(0, 20)}`;
    records.push({
      scenario: scenario.code,
      endCustomer: row.client,
      projectCode: row.projectCode,
      projectName: row.projectName ?? null,
      revenueSubcategory: row.product,
      revenueCategory: "Professional Services",
      dealStatus: null,
      billingMode: null,
      mrrVatPercent: row.vatPercent,
      annualRenewalDate: null,
      billingStartDate: null,
      startDate: null,
      period: `${row.month}-01`,
      sourceBlock: PROFESSIONAL_SERVICES_BLOCK,
      amount: row.amount,
      sourceSheet: row.sourceSheet || "Professional Services",
      sourceRow: lineNumber,
      sourceId,
      sourceCell: row.sourceCell || `PS:${lineNumber}`,
      sourceColumn: "Montant HT (€)",
      lineNumber,
      rowKey: `${scenario.code}:PS:${lineNumber}`,
    });
  }
  const warnings: SourceIssue[] = [
    {
      code: "MISSING_CONTRACT_FIELDS",
      message: t("facts.billing.missingContractFields"),
      severity: "WARNING",
      blocking: false,
    },
  ];
  for (const control of report.controls.filter((c) => !c.blocking && c.count > 0)) {
    warnings.push({
      code: control.code,
      message: t("facts.billing.controlWarning", { label: control.label, count: control.count }),
      severity: "WARNING",
      blocking: false,
    });
  }
  const scenarioLabels = Object.fromEntries(scenarios.map((s) => [s.code, `${s.label} (${s.code})`]));
  return {
    records,
    errors: [],
    warnings,
    metadata: {
      format: "mrr_module",
      valid: true,
      sourceName: `MRR ${frMonth(data.closingMonth)} — v${data.version.number}`,
      sourceSha256: sha256(JSON.stringify(records)),
      sourceVersionId: versionId,
      scenarios: [...new Set(records.map((r) => r.scenario))].sort(),
      scenarioLabels,
      closingMonth: data.closingMonth,
      closingSource: "Module MRR",
      lineCounts,
      negativeMrr: { total: negatives.length, unconfirmed: unconfirmedCount(negatives) },
    },
    recap: buildRecap(data, scenarios),
  };
}

/** Récapitulatif : YTD au mois de clôture et fin de chaque année de l'horizon. */
function buildRecap(data: VersionData, scenarios: VersionData["scenarios"]): Recap {
  const result: Recap = {
    available: false,
    sheet: "Recap",
    scenarios: {},
    source: "Module MRR — version validée",
  };
  const closingYear = Number(data.closingMonth.slice(0, 4));
  for (const scenario of scenarios) {
    const computation = computeScenario(
      data.lines.filter((line) => line.scenarioId === scenario.id),
      data.horizon,
      data.closingMonth,
      scenario.code,
    );
    const billing = billingMonthly(computation);
    const ps = data.ps.filter((row) => row.scenarioId === scenario.id);
    const section: RecapScenario = {
      name: `${scenario.label} (${scenario.code})`,
      periods: { ytd: { label: "Mois de clôture (YTD)", fiscalYear: closingYear } },
      metrics: {},
      closing: data.closingMonth,
    };
    const set = (metric: string, period: string, value: Dec) => {
      section.metrics[metric] ??= {};
      section.metrics[metric][period] = toNumber(value);
    };
    const window = (from: string, to: string) =>
      computation.monthly.filter((m) => m.month >= from && m.month <= to);
    const fill = (period: string, months: typeof computation.monthly, psFrom: string, psTo: string) => {
      if (months.length === 0) return;
      set("Net MRR", period, months[months.length - 1].closing);
      set("Carry-over", period, months[0].opening);
      for (const [metric, field] of [
        ["Churn", "churn"],
        ["Downsell", "downsell"],
        ["Upsell", "upsell"],
        ["New", "newMrr"],
      ] as const) {
        set(
          metric,
          period,
          // Disposition de la Base de facturation : Reactivation repliée dans New.
          months.reduce((acc, m) => acc.plus(billing.get(m.month)?.[field] ?? ZERO), ZERO),
        );
      }
      const services = ps.filter((row) => row.month >= psFrom && row.month <= psTo);
      if (ps.length)
        set(
          "Professional services",
          period,
          services.reduce((acc, row) => acc.plus(row.amount), ZERO),
        );
    };
    fill("ytd", window(`${closingYear}-01`, data.closingMonth), `${closingYear}-01`, data.closingMonth);
    const years = [...new Set(computation.months.map((m) => Number(m.slice(0, 4))))];
    for (const year of years) {
      const months = window(`${year}-01`, `${year}-12`);
      if (months.length === 0 || (months.length === 1 && months[0].month === data.horizon.start)) continue;
      const key = `fy${String(year % 100).padStart(2, "0")}`;
      section.periods[key] = { label: `Fin ${year}`, fiscalYear: year };
      fill(key, months, `${year}-01`, `${year}-12`);
    }
    result.scenarios[scenario.code] = section;
  }
  result.available = Object.keys(result.scenarios).length > 0;
  return result;
}
