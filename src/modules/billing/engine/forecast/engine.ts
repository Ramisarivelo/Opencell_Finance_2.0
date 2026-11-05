import type { IssueSeverity } from "@/lib/contracts/billing-source";
import {
  addDays,
  addMonths,
  daysInMonth,
  type IsoDate,
  type IsoMonth,
  lastDay,
  makeDate,
  parts,
} from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { coxDelayFor } from "@/modules/payment-prediction/calculation";
import { frequency } from "../frequency";
import type { InferenceDetail, InvoiceReference } from "../reference/invoice-reference";
import type { ManualCompletion } from "../reference/manual";
import {
  type FieldSource,
  type LineProfile,
  type Resolved,
  resolveLineProfile,
  withFallback,
} from "../reference/reclassify";
import { MOVEMENTS, type Movement, type MrrLine, type ScenarioData } from "./model";
import { isNegativeAllowedCustomer, NEGATIVE_MRR_CODE } from "./negative-mrr";
import type { ColumnKey, Decision, DecisionStatus, EngineIssue, ForecastRow, SourceRef } from "./types";

/**
 * Moteur de facturation prévisionnelle : MRR → lignes au format Revenue.xlsx
 * (port de `forecast_engine.py`).
 *
 * Licences — une ligne MRR = client × code projet × sous-catégorie × périodicité :
 *  - montant du mois = Closing MRR de la ligne ;
 *  - Sales status par exercice civil N : Carry-over = Closing de décembre N-1 (plus les
 *    reclassements internes de l'exercice) ; New / Upsell / Downsell / Churn = cumul, de
 *    janvier N au mois facturé, des mouvements réels du bloc ; la somme redonne le Closing ;
 *  - reclassement : un mouvement qui se compense entre lignes d'un même client, pour un
 *    même type et un même mois, reste en Carry-over ; le net est porté par la ligne dont
 *    le mouvement est le plus proche du net ;
 *  - Monthly : facture le 1er du mois. Quarterly / Semi-annual / Annual (N = 3/6/12) :
 *    facture d'avance N × MRR, les mois alignés sur l'ancrage, au jour de l'ancrage ;
 *    fin de période = début + N mois − 1 jour.
 * Ancrage, par priorité : v2 / module MRR : Billing start date > Annual renewal date ;
 * v6 : Start date ; puis factures Fact_Revenue de la ligne ; puis date saisie ; enfin
 * 1er mois de MRR (alerte). Périodicité : MRR, sinon factures, sinon saisie.
 * Services : mensuels. Invoice date = Accrual date = Period start date ; Date payment
 * expected = Invoice date + délai moyen du client (factures payées), sinon saisie,
 * sinon délai moyen global (alerte). Seules les périodes postérieures à la clôture sont
 * générées. Aucune TVA, aucun client facturé ni délai n'est inventé.
 */

export const EPS = new D("0.005");
const RESIDUAL = new D(1);
export const FIRST_MONTH_ORIGIN = "1er mois de MRR";
export const START_DATE_ORIGIN = "Start date (MRR v6)";
export const INVOICE_ORIGIN = "Factures Fact_Revenue";
export const MANUAL_ORIGIN = "Saisie (Points à compléter)";
export const MONTHLY_ORIGIN = "MRR (Monthly)";

export type Regime = { mode: string; anchor: IsoDate | null; source: string };

export type EngineContext = {
  reference: InvoiceReference;
  manual: Record<string, ManualCompletion>;
  allowIncomplete: boolean;
  /**
   * Délai de paiement : médianes client/catégorie/globale, médiane globale seule, ou « model » (mêmes règles
   * que le module de prédiction : médiane client, puis modèle Cox pour un client dont le comportement évolue,
   * puis catégorie, puis global).
   */
  paymentDelayMode?: "customer" | "global" | "model";
};

const cents = (value: Dec) => value.toDecimalPlaces(2, D.ROUND_HALF_UP);
const monthIndex = (month: IsoMonth) => {
  const { year, month: m } = parts(`${month}-01`);
  return year * 12 + m - 1;
};
const mod = (a: number, n: number) => ((a % n) + n) % n;
const yearOf = (month: IsoMonth) => Number(month.slice(0, 4));
const frMonth = (month: IsoMonth) => `${month.slice(5, 7)}/${month.slice(0, 4)}`;
/** Paramètres du message ANCHOR_FROM_INVOICES : l'explication de la déduction, sans texte localisé. */
function inferenceParams(detail: InferenceDetail | null | undefined): Record<string, string | number> {
  if (!detail) return { inferenceKind: "none" };
  if (detail.kind === "period")
    return { inferenceKind: "period", start: detail.start, end: detail.end, months: detail.months };
  if (detail.kind === "gap")
    return { inferenceKind: "gap", fromMonth: detail.from, toMonth: detail.to, gap: detail.gap };
  return { inferenceKind: "last", lastDate: detail.date };
}

const frDay = (date: IsoDate) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

/** Projet du MRR (« - » = absent). */
function mrrProject(name: string | null): Resolved {
  return name && name !== "-" ? { value: name, source: "mrr" } : { value: null, source: null };
}

export const MID_PERIOD_NOTE = "Hausse de MRR pendant une période facturée";

/**
 * Hausse de MRR d'un mois non facturé par rapport au MRR du mois de début de la période en cours
 * (périodes alignées sur l'ancrage), ou `null` s'il n'y en a pas.
 */
export function midPeriodChange(line: MrrLine, month: IsoMonth, anchor: IsoDate, count: number): Dec | null {
  const back = mod(monthIndex(month) - monthIndex(anchor.slice(0, 7)), count);
  const base = line.closing.get(addMonths(month, -back));
  if (base === undefined) return null;
  const change = (line.closing.get(month) ?? ZERO).minus(base);
  // Seule une hausse est facturée : une baisse en cours de période n'est pas remboursée (le Revenue
  // validé n'en contient aucune).
  return change.gt(EPS) ? change : null;
}

/** Sous-catégorie des factures identique à celle du MRR à la casse près : on garde l'écriture du MRR. */
function sameSpelling(resolved: Resolved, mrr: string | null): Resolved {
  if (resolved.value && mrr && resolved.value !== mrr && norm(resolved.value) === norm(mrr))
    return { value: mrr, source: resolved.source };
  return resolved;
}

/** Équivalent de `add_months` : même jour, borné à la fin du mois. */
export function addMonthsToDate(date: IsoDate, count: number): IsoDate {
  const { year, month, day } = parts(date);
  const target = addMonths(makeDate(year, month, 1).slice(0, 7), count);
  const { year: ty, month: tm } = parts(`${target}-01`);
  return makeDate(ty, tm, Math.min(day, daysInMonth(ty, tm)));
}

function issue(
  code: string,
  message: string,
  options: {
    blocking?: boolean;
    scenario?: string | null;
    refs?: SourceRef[];
    severity?: IssueSeverity;
    params?: Record<string, string | number>;
  } = {},
): EngineIssue {
  const blocking = options.blocking ?? false;
  return {
    code,
    message,
    ...(options.params ? { params: options.params } : {}),
    blocking,
    scenario: options.scenario ?? null,
    severity: options.severity ?? (blocking ? "ERROR" : "WARNING"),
    sourceRefs: options.refs ?? [],
  };
}

// --------------------------------------------------------------------------- statuts

type LineMovements = { real: Record<Movement, Map<IsoMonth, Dec>>; remap: Map<IsoMonth, Dec> };

/** Sépare mouvements réels et reclassements internes (compensés au sein d'un client). */
export function realMovements(lines: MrrLine[], months: IsoMonth[]): LineMovements[] {
  const out: LineMovements[] = lines.map(() => ({
    real: { Churn: new Map(), Downsell: new Map(), Upsell: new Map(), New: new Map() },
    remap: new Map(),
  }));
  const byCustomer = new Map<string, number[]>();
  lines.forEach((line, index) => {
    const key = norm(line.customer);
    byCustomer.set(key, [...(byCustomer.get(key) ?? []), index]);
  });
  const add = (map: Map<IsoMonth, Dec>, month: IsoMonth, value: Dec) =>
    map.set(month, (map.get(month) ?? ZERO).plus(value));
  for (const group of byCustomer.values()) {
    for (const movement of MOVEMENTS) {
      for (const month of months) {
        const values = group
          .map((index) => [index, lines[index].movements[movement].get(month) ?? ZERO] as const)
          .filter(([, v]) => v.abs().gt(EPS));
        if (!values.length) continue;
        const net = values.reduce((sum, [, v]) => sum.plus(v), ZERO);
        const sign = net.gte(0) ? 1 : -1;
        const same = values
          .filter(([, v]) => v.times(sign).gt(0))
          .sort((a, b) => a[1].minus(net).abs().comparedTo(b[1].minus(net).abs()));
        let remaining = net.abs();
        const real = new Map<number, Dec>();
        for (const [index, value] of same) {
          const take = D.min(value.abs(), remaining);
          real.set(index, take.times(sign));
          remaining = remaining.minus(take);
        }
        for (const [index, value] of values) {
          const part = real.get(index) ?? ZERO;
          if (part.abs().gt(EPS)) add(out[index].real[movement], month, part);
          if (value.minus(part).abs().gt(EPS)) add(out[index].remap, month, value.minus(part));
        }
      }
    }
  }
  return out;
}

/** Décompose le Closing du mois en Carry-over + mouvements réels cumulés de l'exercice. */
export function statusSplit(
  line: MrrLine,
  month: IsoMonth,
  movements: LineMovements,
  monthsSet: Set<IsoMonth>,
): Record<string, Dec> {
  const year = yearOf(month);
  const fiscalOpen = `${year - 1}-12`;
  let carry = monthsSet.has(fiscalOpen)
    ? (line.closing.get(fiscalOpen) ?? ZERO)
    : (line.opening.get(`${year}-01`) ?? ZERO);
  for (const [m, v] of movements.remap) if (yearOf(m) === year && m <= month) carry = carry.plus(v);
  const result: Record<string, Dec> = { "Carry-over": carry };
  for (const movement of MOVEMENTS) {
    let total = ZERO;
    for (const [m, v] of movements.real[movement])
      if (yearOf(m) === year && m <= month) total = total.plus(v);
    result[movement] = total;
  }
  return result;
}

/** Répartit `amount` entre statuts au prorata de `parts`. */
export function scaleSplit(split: Record<string, Dec>, amount: Dec): [string, Dec][] {
  const total = Object.values(split).reduce((sum, v) => sum.plus(v), ZERO);
  if (total.abs().lt(EPS)) return [["Carry-over", amount]];
  return Object.entries(split)
    .filter(([, v]) => v.abs().gt(EPS))
    .map(([k, v]) => [k, v.times(amount).div(total)]);
}

// --------------------------------------------------------------------------- régimes

/** Ancrage tiré des factures de la ligne (si leur périodicité ne contredit pas le MRR), sinon de la saisie. */
function fallbackAnchor(count: number, profile: LineProfile): { anchor: IsoDate; source: string } | null {
  const invoice = profile.lineInvoice;
  if (invoice?.anchorDate) {
    const inferred = frequency(invoice.inferredMode);
    if (inferred === null || inferred === count)
      return { anchor: invoice.anchorDate, source: INVOICE_ORIGIN };
  }
  const manual = profile.manual?.anchorDate;
  if (manual) return { anchor: manual, source: MANUAL_ORIGIN };
  return null;
}

/** Périodicité de la ligne : MRR, sinon factures, sinon saisie. */
function lineMode(
  line: MrrLine,
  profile: LineProfile,
): { mode: string | null; source: "mrr" | "invoice" | "manual" | null } {
  if (frequency(line.billingMode) !== null) return { mode: line.billingMode, source: "mrr" };
  const inferred = profile.lineInvoice?.inferredMode ?? null;
  if (inferred && frequency(inferred) !== null) return { mode: inferred, source: "invoice" };
  const manual = profile.manual?.billingMode ?? null;
  if (manual && frequency(manual) !== null) return { mode: manual, source: "manual" };
  return { mode: line.billingMode, source: null };
}

/** Régime d'une ligne : périodicité et date d'ancrage, par ordre de priorité. */
export function lineRegimes(line: MrrLine, profile: LineProfile): Regime[] {
  const { mode, source } = lineMode(line, profile);
  const count = frequency(mode);
  if (count === null || mode === null) return [];
  if (count === 1)
    return [{ mode, anchor: null, source: source === "mrr" ? MONTHLY_ORIGIN : modeOrigin(source) }];
  if (line.fmt === "v6" && line.startDate)
    return [{ mode, anchor: line.startDate, source: START_DATE_ORIGIN }];
  if (line.fmt !== "v6") {
    if (line.billingStartDate)
      return [{ mode, anchor: line.billingStartDate, source: "Billing start date (MRR)" }];
    if (line.renewalDate) return [{ mode, anchor: line.renewalDate, source: "Annual renewal date (MRR)" }];
  }
  const fallback = fallbackAnchor(count, profile);
  if (fallback) return [{ mode, anchor: fallback.anchor, source: fallback.source }];
  return [{ mode, anchor: null, source: FIRST_MONTH_ORIGIN }];
}

function modeOrigin(source: "mrr" | "invoice" | "manual" | null): string {
  if (source === "invoice") return INVOICE_ORIGIN;
  if (source === "manual") return MANUAL_ORIGIN;
  return MONTHLY_ORIGIN;
}

// --------------------------------------------------------------------------- génération

type Customer = {
  profile: LineProfile;
  vatRate: Dec | null;
  billable: string | null;
  issues: EngineIssue[];
};

class Builder {
  rows: ForecastRow[] = [];
  decisions: Decision[] = [];
  issues: EngineIssue[] = [];
  scenarioIssues: EngineIssue[] = [];

  constructor(
    private sc: ScenarioData,
    private ctx: EngineContext,
  ) {}

  decisionId(...items: unknown[]): string {
    return [this.sc.code, ...items].map((item) => String(item ?? "")).join("|");
  }

  decide(input: {
    key: unknown[];
    customer: string;
    projectCode: string | null;
    period: IsoMonth;
    status: DecisionStatus;
    issues: EngineIssue[];
    refs: SourceRef[];
  }) {
    this.decisions.push({
      decisionId: this.decisionId(...input.key, input.period),
      scenario: this.sc.code,
      endCustomer: input.customer,
      projectCode: input.projectCode,
      period: input.period,
      status: input.status,
      issues: input.issues,
      sourceRefs: input.refs,
    });
  }

  /** TVA, client facturé : factures, puis saisie ; leur absence est une alerte (HT) ou un blocage (strict). */
  customerTerms(profile: LineProfile, name: string, code: string | null): Customer {
    const issues: EngineIssue[] = [];
    const blocking = !this.ctx.allowIncomplete;
    const label = profile.fields.endCustomer.value ?? name;
    const vat = profile.fields.vatRate.value;
    const billable = profile.fields.billableCustomer.value;
    if (!profile.match && !profile.manual && !(vat !== null && billable)) {
      issues.push(
        issue(
          "CUSTOMER_UNKNOWN",
          `${name}${code ? ` / ${code}` : ""} : aucune facture Fact_Revenue ni saisie pour cette ligne ` +
            "(TVA, client facturé et délai inconnus). À compléter dans « Points à compléter ».",
          { blocking, scenario: this.sc.code, params: { name: code ? `${name} / ${code}` : name } },
        ),
      );
    } else {
      if (vat === null) {
        issues.push(
          issue("VAT_MISSING", `${label} : taux de TVA absent des factures et de la saisie.`, {
            blocking,
            scenario: this.sc.code,
            params: { label },
          }),
        );
      }
      if (!billable) {
        issues.push(
          issue("BILLABLE_MISSING", `${label} : client facturé absent des factures et de la saisie.`, {
            blocking,
            scenario: this.sc.code,
            params: { label },
          }),
        );
      }
    }
    let rate: Dec | null = null;
    if (vat !== null) {
      try {
        rate = new D(vat);
      } catch {
        rate = null;
      }
    }
    return { profile, vatRate: rate, billable, issues };
  }

  /** Délai : médiane client, saisie, catégorie, globale (alerte), sinon vide (alerte). */
  paymentDelay(
    names: (string | null)[],
    profile: LineProfile,
    revenueCategory: string | null,
    invoiceDate: IsoDate,
  ): { days: number | null; source: FieldSource | null; issues: EngineIssue[] } {
    const { lookup, categoryLookup, globalDays } = this.ctx.reference.delays;
    const label = names[0] ?? "";
    const globalMode = this.ctx.paymentDelayMode === "global";
    const manual = profile.manual?.paymentDelayDays;
    if (!globalMode) {
      for (const name of names) {
        const days = lookup[norm(name)];
        if (days !== undefined) return { days, source: "invoice", issues: [] };
      }
    }
    if (typeof manual === "number" && Number.isFinite(manual))
      return { days: manual, source: "manual", issues: [] };
    const { model } = this.ctx.reference.delays;
    if (this.ctx.paymentDelayMode === "model" && model) {
      // Client en évolution (moins de cinq paiements, dérive nette) : estimation Cox, comme la prédiction.
      for (const name of names) {
        const days = coxDelayFor(model, norm(name), norm(revenueCategory) || null, invoiceDate);
        if (days !== null) return { days: Math.round(days), source: "invoice", issues: [] };
      }
    }
    const categoryDays = categoryLookup[norm(revenueCategory)];
    if (!globalMode && categoryDays !== undefined) {
      return {
        days: categoryDays,
        source: "default",
        issues: [
          issue(
            "DELAY_FROM_CATEGORY",
            `${label} : moins de cinq paiements client ; médiane de la catégorie utilisée (${categoryDays} j).`,
            { scenario: this.sc.code, params: { label, days: categoryDays } },
          ),
        ],
      };
    }
    // Mode « médiane globale » : choix explicite, donc sans alerte.
    if (globalMode && globalDays !== null) return { days: globalDays, source: "invoice", issues: [] };
    if (globalDays !== null) {
      return {
        days: globalDays,
        source: "default",
        issues: [
          issue(
            "DELAY_FROM_HISTORY",
            `${label} : moins de cinq paiements client et catégorie insuffisante ; médiane globale utilisée (${globalDays} j).`,
            { scenario: this.sc.code, params: { label, days: Number(globalDays) } },
          ),
        ],
      };
    }
    return {
      days: null,
      source: null,
      issues: [
        issue(
          "DELAY_MISSING",
          `${label} : délai de paiement inconnu, date de paiement prévue laissée vide.`,
          {
            scenario: this.sc.code,
            params: { label },
          },
        ),
      ],
    };
  }

  row(input: {
    cust: Customer;
    start: IsoDate;
    end: IsoDate;
    amount: Dec;
    fields: Partial<Record<ColumnKey, Resolved>> & { endCustomer: Resolved; salesStatus: Resolved };
    mrrCustomer: string;
    issues: EngineIssue[];
    refs: SourceRef[];
    decisionId: string;
    kind: "licensing" | "services";
    regime?: Regime | null;
    anchorOrigin?: string | null;
  }): { status: DecisionStatus; issues: EngineIssue[] } {
    const { cust, start, end, amount } = input;
    const vatAmount = cust.vatRate === null ? null : cents(amount.times(cust.vatRate));
    const category =
      input.fields.revenueCategory?.value ?? (input.kind === "licensing" ? "License" : "Services");
    const delay = this.paymentDelay(
      [input.fields.endCustomer.value, input.mrrCustomer],
      cust.profile,
      category,
      start,
    );
    const all = [...input.issues, ...delay.issues];
    const status: DecisionStatus = all.some((i) => i.blocking)
      ? "BLOCKED"
      : all.length
        ? "INCOMPLETE"
        : "READY";
    const record = {
      endCustomer: null,
      billableCustomer: cust.billable,
      shortCode: null,
      longCode: null,
      project: null,
      transType: "Forecast",
      invoiceId: start,
      vatRate: cust.vatRate === null ? null : cust.vatRate.toString(),
      invoiceLineId: "NA",
      source: "Forecast",
      revenueCategory: null,
      revenueSubCategory: null,
      invoiceDate: start,
      accrualDate: start,
      periodStartDate: start,
      periodEndDate: end,
      // Les conditions de paiement ne sont jamais reprises des factures : colonne laissée vide (validé).
      paymentTerms: null,
      dueDate: null,
      paymentStatus: "Unpaid",
      datePaid: null,
      datePaymentExpected: delay.days === null ? null : addDays(start, delay.days),
      badDebtStatus: "FALSE",
      badDebtTransferDate: null,
      currency: "EUR",
      baseAmountExVat: amount.toFixed(2),
      amountIncVat: vatAmount === null ? null : amount.plus(vatAmount).toFixed(2),
      amountVat: vatAmount === null ? null : vatAmount.toFixed(2),
      dealStatus: null,
      salesStatus: null,
      note: null,
    } as Record<ColumnKey, string | null>;
    const fieldSources: ForecastRow["fieldSources"] = {
      billableCustomer: cust.profile.fields.billableCustomer.source,
      vatRate: cust.profile.fields.vatRate.source,
      paymentDelay: delay.source,
    };
    for (const [key, resolved] of Object.entries(input.fields) as [ColumnKey, Resolved][]) {
      record[key] = resolved.value;
      fieldSources[key] = resolved.source;
    }
    this.rows.push({
      ...record,
      scenario: this.sc.code,
      decisionId: input.decisionId,
      status,
      alerts: [...new Set(all.map((i) => i.message))].join(" | ") || null,
      billingMode: input.regime?.mode ?? "Monthly",
      anchorDate: input.regime?.anchor ?? null,
      anchorOrigin: input.anchorOrigin ?? null,
      sourceRefs: input.refs,
      kind: input.kind,
      completionKey: cust.profile.key,
      fieldSources,
    });
    return { status, issues: all };
  }

  profileFor(input: Parameters<typeof resolveLineProfile>[0]): LineProfile {
    return resolveLineProfile(input, this.ctx.reference, this.ctx.manual);
  }

  // -- licences
  licensing(horizon: IsoMonth[]) {
    const sc = this.sc;
    const monthsSet = new Set(sc.months);
    const movements = realMovements(sc.lines, sc.months);
    const v6 = sc.fmt === "v6";
    let missingDeal = 0;
    sc.lines.forEach((line, lineIndex) => {
      if (!horizon.some((m) => (line.closing.get(m) ?? ZERO).abs().gt(EPS))) return;
      const profile = this.profileFor({
        kind: "licensing",
        customer: line.customer,
        projectCode: line.projectCode,
        subCategory: line.subCategory,
      });
      const { regimes, issues: lineIssues } = this.resolve(line, profile);
      const reference = this.customerTerms(profile, line.customer, line.projectCode);
      // Deal status : celui du MRR (v2), sinon celui des factures, sinon la saisie.
      // Le Deal status des factures n'est pas repris (statut historique) : vide si le MRR ne le porte pas.
      const deal: Resolved = line.dealStatus
        ? { value: line.dealStatus, source: "mrr" }
        : { value: profile.manual?.dealStatus ?? null, source: profile.manual?.dealStatus ? "manual" : null };
      for (const month of horizon) {
        let vatRate = reference.vatRate;
        let custIssues = reference.issues;
        const explicitVat = line.vatByMonth.get(month);
        if (explicitVat !== undefined) {
          vatRate = explicitVat;
          custIssues = custIssues.filter((i) => i.code !== "VAT_MISSING");
        }
        const cust: Customer = { ...reference, vatRate, issues: custIssues };
        const closingRef = line.cells.get(month)?.Closing;
        const baseRefs: SourceRef[] = closingRef
          ? [
              {
                sourceId: closingRef.sourceId,
                sheet: sc.sheet,
                row: closingRef.row,
                cell: closingRef.cell,
                role: "Closing",
                line: line.lineKey,
              },
            ]
          : [];
        const key = [line.sheet, line.row];
        const total = line.closing.get(month) ?? ZERO;
        const decision = { key, customer: line.customer, projectCode: line.projectCode, period: month };
        if (total.abs().lt(EPS)) {
          this.decide({ ...decision, status: "NO_AMOUNT", issues: [], refs: baseRefs });
          continue;
        }
        // MRR négatif sur un mois futur : bloquant, sauf clients NBN / NBI (avoirs prévisionnels attendus).
        if (total.lt(EPS.neg()) && !isNegativeAllowedCustomer(line.customer)) {
          const blocked = issue(
            NEGATIVE_MRR_CODE,
            `${line.customer} / ${line.subCategory} : MRR négatif (${total.toFixed(2).replace(".", ",")} €) sur ${frMonth(month)}, mois postérieur à la clôture.`,
            {
              blocking: true,
              scenario: sc.code,
              refs: baseRefs,
              params: { label: `${line.customer} / ${line.subCategory}`, amount: total.toFixed(2), month },
            },
          );
          this.decide({ ...decision, status: "BLOCKED", issues: [blocked], refs: baseRefs });
          continue;
        }
        const regime = regimes.length ? regimes[regimes.length - 1] : null;
        const count = regime ? frequency(regime.mode) : null;
        if (regime === null || count === null) {
          const blocked = issue(
            "UNKNOWN_BILLING_MODE",
            `${line.customer} / ${line.subCategory} : mode de facturation inconnu (${line.billingMode === null ? "vide" : `'${line.billingMode}'`}).`,
            {
              blocking: true,
              scenario: sc.code,
              refs: baseRefs,
              params: {
                label: `${line.customer} / ${line.subCategory}`,
                mode: line.billingMode ?? "",
              },
            },
          );
          this.decide({ ...decision, status: "BLOCKED", issues: [blocked], refs: baseRefs });
          continue;
        }
        const split = statusSplit(line, month, movements[lineIndex], monthsSet);
        const chunks: [number, Dec, Regime][] = [];
        if (count === 1) chunks.push([1, total, regime]);
        else if (
          regime.anchor &&
          mod(monthIndex(month) - monthIndex(regime.anchor.slice(0, 7)), count) === 0
        ) {
          chunks.push([count, total, regime]);
        }
        // Hausse de MRR au milieu d'une période déjà facturée d'avance : l'écart au MRR de
        // début de période est facturé mensuellement jusqu'au prochain ancrage.
        let midPeriod: Dec | null = null;
        if (!chunks.length && count > 1 && regime.anchor) {
          midPeriod = midPeriodChange(line, month, regime.anchor, count);
          if (midPeriod !== null) chunks.push([1, midPeriod, regime]);
        }
        if (!chunks.length) {
          this.decide({ ...decision, status: "NOT_DUE", issues: [], refs: baseRefs });
          continue;
        }
        const decisionId = this.decisionId(...key, month);
        const statuses: DecisionStatus[] = [];
        const decisionIssues: EngineIssue[] = [];
        for (const [countMonths, amount, reg] of chunks) {
          const start =
            countMonths === 1 || !reg.anchor
              ? `${month}-01`
              : makeDate(
                  yearOf(month),
                  Number(month.slice(5, 7)),
                  Math.min(parts(reg.anchor).day, daysInMonth(yearOf(month), Number(month.slice(5, 7)))),
                );
          const end = addDays(addMonthsToDate(start, countMonths), -1);
          let anchorIssues = countMonths > 1 && reg.source === FIRST_MONTH_ORIGIN ? lineIssues : [];
          if (total.abs().lt(RESIDUAL) && total.abs().gt(0)) {
            anchorIssues = [
              ...anchorIssues,
              issue(
                "RESIDUAL_MRR",
                `${line.customer} / ${line.subCategory} : résidu de MRR (${total.toFixed(2).replace(".", ",")} € sur ` +
                  `${frMonth(month)}) généré ; à vérifier dans le MRR.`,
                {
                  scenario: sc.code,
                  params: {
                    label: `${line.customer} / ${line.subCategory}`,
                    amount: total.toFixed(2),
                    month,
                  },
                },
              ),
            ];
          }
          const refs: SourceRef[] = [...baseRefs, { role: "Ancrage", origin: reg.source, date: reg.anchor }];
          const fields = {
            endCustomer: withFallback(profile.fields.endCustomer, line.customer),
            shortCode: withFallback(
              profile.fields.shortCode,
              line.projectCode ? line.projectCode.split("-")[0] : null,
            ),
            longCode: { value: line.projectCode, source: line.projectCode ? "mrr" : null } as Resolved,
            // Projet : celui du MRR ; absent (« - »), la colonne reste vide (le nom de projet des factures
            // est souvent un nom générique ou obsolète).
            project: mrrProject(line.projectName),
            revenueCategory: withFallback(profile.fields.revenueCategory, null, "License"),
            revenueSubCategory: sameSpelling(
              withFallback(
                profile.fields.revenueSubCategory,
                line.subCategory && line.subCategory !== "(vide)" ? line.subCategory : null,
              ),
              line.subCategory,
            ),
            dealStatus: deal,
          };
          if (v6 && !deal.value) missingDeal += 1;
          const pieces: [string, Dec][] =
            midPeriod === null ? scaleSplit(split, amount) : [["Upsell", midPeriod]];
          for (const [statusName, value] of pieces) {
            const rounded = cents(value.times(countMonths));
            if (rounded.abs().lt(EPS)) continue;
            const result = this.row({
              cust,
              start,
              end,
              amount: rounded,
              fields: {
                ...fields,
                salesStatus: { value: statusName, source: "mrr" },
                ...(midPeriod === null
                  ? {}
                  : { note: { value: MID_PERIOD_NOTE, source: "mrr" } as Resolved }),
              },
              mrrCustomer: line.customer,
              issues: [...cust.issues, ...anchorIssues],
              refs,
              decisionId,
              kind: "licensing",
              regime: reg,
              anchorOrigin: reg.source,
            });
            statuses.push(result.status);
            decisionIssues.push(...result.issues);
          }
        }
        const status: DecisionStatus = statuses.includes("BLOCKED")
          ? "BLOCKED"
          : statuses.includes("INCOMPLETE")
            ? "INCOMPLETE"
            : statuses.length
              ? "READY"
              : "NO_AMOUNT";
        const unique = new Map(decisionIssues.map((i) => [i.message, i]));
        this.decisions.push({
          decisionId,
          scenario: sc.code,
          endCustomer: line.customer,
          projectCode: line.projectCode,
          period: month,
          status,
          issues: [...unique.values()],
          sourceRefs: baseRefs,
        });
      }
    });
    if (v6 && missingDeal) {
      this.scenarioIssues.push(
        issue(
          "DEAL_STATUS_MISSING",
          `Deal status absent du MRR v6 et des factures : colonne laissée vide sur ${missingDeal} facture(s) de ` +
            "licence. Le compléter dans « Points à compléter ».",
          { scenario: sc.code, params: { count: missingDeal } },
        ),
      );
    }
  }

  /** Complète l'ancrage absent par le 1er mois de MRR, avec une alerte. */
  resolve(line: MrrLine, profile: LineProfile): { regimes: Regime[]; issues: EngineIssue[] } {
    const regimes = lineRegimes(line, profile).map((r) => ({ ...r }));
    const issues: EngineIssue[] = [];
    regimes.forEach((regime, index) => {
      const count = frequency(regime.mode);
      if (count === null || count <= 1 || regime.anchor !== null) return;
      const first = this.sc.months.find((m) => (line.closing.get(m) ?? ZERO).abs().gt(EPS)) ?? null;
      regimes[index] = { ...regime, anchor: first ? `${first}-01` : null, source: FIRST_MONTH_ORIGIN };
      const firstLabel = first ? frMonth(first) : "—";
      if (line.fmt === "v6") {
        issues.push(
          issue(
            "START_DATE_MISSING",
            `Ligne n°${line.lineNumber} ${line.customer} / ${line.projectCode} / ${line.subCategory} ${regime.mode} : ` +
              `Start date à compléter dans la v6 ; 1er mois de MRR (${firstLabel}) utilisé en secours.`,
            {
              scenario: this.sc.code,
              params: {
                line: line.lineNumber ?? "",
                label: `${line.customer} / ${line.projectCode} / ${line.subCategory} ${regime.mode}`,
                month: first ?? "",
              },
            },
          ),
        );
      } else {
        issues.push(
          issue(
            "ANCHOR_FIRST_MRR_MONTH",
            `${line.customer} / ${line.subCategory} ${regime.mode} sans date de début de facturation : ` +
              `1er mois de MRR (${firstLabel}) utilisé.`,
            {
              scenario: this.sc.code,
              params: { label: `${line.customer} / ${line.subCategory} ${regime.mode}`, month: first ?? "" },
            },
          ),
        );
      }
    });
    for (const regime of regimes) {
      if (regime.source === INVOICE_ORIGIN && regime.anchor && profile.lineInvoice?.inference) {
        issues.push(
          issue(
            "ANCHOR_FROM_INVOICES",
            `${line.customer} / ${line.projectCode} / ${line.subCategory} : ${regime.mode}, ancrage au ` +
              `${frDay(regime.anchor)} déduit des factures (${profile.lineInvoice.inference}).`,
            {
              scenario: this.sc.code,
              severity: "INFO",
              params: {
                label: `${line.customer} / ${line.projectCode} / ${line.subCategory}`,
                mode: regime.mode,
                date: regime.anchor,
                ...inferenceParams(profile.lineInvoice.inferenceDetail),
              },
            },
          ),
        );
      }
    }
    // L'ancrage déduit des factures est informatif : il ne dégrade pas le statut des lignes.
    this.scenarioIssues.push(...issues.filter((i) => i.code === "ANCHOR_FROM_INVOICES"));
    const lineIssues = issues.filter((i) => i.code !== "ANCHOR_FROM_INVOICES");
    this.issues.push(...lineIssues);
    return { regimes, issues: lineIssues };
  }

  // -- professional services
  services(horizon: IsoMonth[]) {
    const perLine = this.sc.fmt === "v6" || this.sc.fmt === "mrr_module";
    for (const line of this.sc.services) {
      const customer = line.customer;
      const profile = this.profileFor({
        kind: "services",
        customer,
        projectCode: line.projectCode,
        subCategory: line.subCategory,
      });
      const longCode = withFallback(profile.fields.longCode, perLine ? line.projectCode : null);
      // Le code long reste celui du MRR quand il existe (clé de rapprochement).
      const code: Resolved =
        perLine && line.projectCode ? { value: line.projectCode, source: "mrr" } : longCode;
      const shortCode = withFallback(profile.fields.shortCode, code.value ? code.value.split("-")[0] : null);
      const sub = withFallback(profile.fields.revenueSubCategory, perLine ? line.subCategory : null);
      const missing =
        !perLine && !profile.match
          ? [
              issue(
                "SERVICE_UNKNOWN",
                `${customer} : aucune facture de services Fact_Revenue pour ce client (code et projet inconnus).`,
                { scenario: this.sc.code, params: { name: customer } },
              ),
            ]
          : [];
      const reference = this.customerTerms(profile, customer, code.value);
      const key = ["Professional services", line.key || customer];
      for (const month of horizon) {
        let vatRate = reference.vatRate;
        let custIssues = reference.issues;
        const explicitVat = line.vatByMonth.get(month);
        if (explicitVat !== undefined) {
          vatRate = explicitVat;
          custIssues = custIssues.filter((i) => i.code !== "VAT_MISSING");
        }
        const cust: Customer = { ...reference, vatRate, issues: custIssues };
        const entry = line.values.get(month);
        const amount = entry?.amount ?? ZERO;
        const refs: SourceRef[] = entry?.ref ? [entry.ref] : [];
        if (amount.abs().lt(EPS)) {
          this.decide({
            key,
            customer,
            projectCode: code.value,
            period: month,
            status: "NO_AMOUNT",
            issues: [],
            refs,
          });
          continue;
        }
        const project = withFallback(
          profile.fields.project,
          perLine && line.projectName && line.projectName !== "-" ? line.projectName : null,
        );
        const decisionId = this.decisionId(...key, month);
        const start = `${month}-01`;
        const result = this.row({
          cust,
          start,
          end: lastDay(month),
          amount: cents(amount),
          fields: {
            endCustomer: withFallback(profile.fields.endCustomer, customer),
            shortCode,
            longCode: code,
            project,
            revenueCategory: withFallback(profile.fields.revenueCategory, null, "Services"),
            revenueSubCategory: sub,
            dealStatus: withFallback(profile.fields.dealStatus, null, "Open"),
            salesStatus: withFallback(profile.fields.salesStatus, null, "Upsell"),
          },
          mrrCustomer: customer,
          issues: [...cust.issues, ...missing],
          refs,
          decisionId,
          kind: "services",
        });
        this.decisions.push({
          decisionId,
          scenario: this.sc.code,
          endCustomer: customer,
          projectCode: code.value,
          period: month,
          status: result.status,
          issues: result.issues,
          sourceRefs: refs,
        });
      }
    }
  }
}

function sortKey(row: ForecastRow): [number, string][] {
  const text = (value: string | null): [number, string] => (value === null ? [0, ""] : [1, value]);
  return [
    text(row.endCustomer),
    text(row.longCode),
    text(row.revenueCategory),
    text(row.revenueSubCategory),
    text(row.dealStatus),
    text(row.salesStatus),
    [1, row.periodStartDate ?? ""],
  ];
}

function compareRows(a: ForecastRow, b: ForecastRow): number {
  const ka = sortKey(a);
  const kb = sortKey(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i][0] !== kb[i][0]) return ka[i][0] - kb[i][0];
    if (ka[i][1] !== kb[i][1]) return ka[i][1] < kb[i][1] ? -1 : 1;
  }
  return 0;
}

/** Renvoie les lignes de sortie, les décisions et les alertes d'un scénario. */
export function generateScenario(
  scenario: ScenarioData,
  closing: IsoMonth | null,
  ctx: EngineContext,
  horizonEnd: IsoMonth | null = null,
): { rows: ForecastRow[]; decisions: Decision[]; alerts: EngineIssue[] } {
  const horizon = scenario.months.filter(
    (m) => (closing === null || m > closing) && (horizonEnd === null || m <= horizonEnd),
  );
  const builder = new Builder(scenario, ctx);
  builder.licensing(horizon);
  builder.services(horizon);
  builder.rows.sort(compareRows);
  return {
    rows: builder.rows,
    decisions: builder.decisions,
    alerts: [...builder.issues, ...builder.scenarioIssues],
  };
}
