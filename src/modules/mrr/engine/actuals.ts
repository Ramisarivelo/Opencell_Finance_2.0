import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import {
  addMonths,
  daysInMonth,
  diffDays,
  firstDay,
  type IsoDate,
  type IsoMonth,
  lastDay,
  monthOf,
  monthRange,
} from "@/lib/core/dates";
import { D, type Dec, toDecimal, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { ContentLine, ContentPs, ContentScenario, Horizon, MrrContent } from "./model";
import { type Frequency, q } from "./schema";

/**
 * Mois réels du MRR depuis Fact_Revenue (Source = Pennylane ou Legacy).
 *
 * Règles (documentées dans docs/mrr-fact-revenue-forecast.md) :
 * 1. MRR = somme de la colonne `MRR` de Fact_Revenue par `Period` (une ligne par ligne de facture ET par
 *    période, MRR mensuel). Aucune répartition de montant, aucune dérivation depuis `Base Amount Ex VAT`.
 * 2. Identité : Projet (code) = « Long code » (à défaut « Short code ») ;
 *    Produit = sous-catégorie ; Client = End customer (à défaut Billable customer).
 *    Le rapprochement se fait sur client + code + produit normalisés.
 * 3. Seuls les mois ≤ clôture (et ≥ début d'horizon) sont des mois réels : une ligne réelle dont `Period`
 *    dépasse la clôture n'est jamais utilisée (la prévision vient des lignes de prévision).
 * 4. Un MRR mensuel négatif (avoir) est conservé tel quel, comme la somme DAX, et compté dans le rapport.
 * 5. Professional Services : colonne `Revenue MTD` (revenu mensuel de la ligne pour sa `Period`), sommée par
 *    (client × code projet × sous-catégorie × `Period`) sur toutes les lignes classées PS (catégorie
 *    « Services » / « Professional Services » / non récurrent). Jamais `Base Amount Ex VAT` (répété sur
 *    chaque `Period` d'un contrat). Un avoir (Revenue MTD négatif) est conservé tel quel.
 * 6. Périodicité déduite de la période de service de la ligne (≈1, 3, 6, 12 mois), TVA de « VAT rate ».
 */
export type InvoiceClass = "licensing" | "ps" | "other";

const RECURRING_SUBCATEGORY = /licen|saas|hosting|support|maintenance|subscription|abonnement|cloud|run/;

export function classifyInvoice(line: Pick<FactRevenueLine, "revenueCategory" | "revenueSubCategory">) {
  const category = norm(line.revenueCategory);
  const subcategory = norm(line.revenueSubCategory);
  if (category.includes("non recurring") || category.includes("non recurrent")) return "ps" as const;
  if (/licen|recurr|subscription|saas/.test(category)) return "licensing" as const;
  if (category.includes("service") || category === "ps") return "ps" as const;
  if (!category && RECURRING_SUBCATEGORY.test(subcategory)) return "licensing" as const;
  return "other" as const;
}

export type Allocation = { month: IsoMonth; amount: Dec };

/** Étale le montant HT d'une facture sur les mois de sa période (règle 3). */
export function allocateInvoice(
  line: Pick<
    FactRevenueLine,
    "baseAmountExVat" | "periodStartDate" | "periodEndDate" | "accrualDate" | "invoiceDate"
  >,
): { allocations: Allocation[]; coveredMonths: Dec | null } {
  const amount = toDecimal(line.baseAmountExVat);
  if (amount === null || amount.eq(0)) return { allocations: [], coveredMonths: null };
  const start = line.periodStartDate;
  const end = line.periodEndDate;
  if (start && end && end >= start) {
    const months = monthRange(monthOf(start), monthOf(end));
    const weights = months.map((month) => {
      const from: IsoDate = start > firstDay(month) ? start : firstDay(month);
      const to: IsoDate = end < lastDay(month) ? end : lastDay(month);
      const [y, m] = month.split("-").map(Number);
      return new D(diffDays(from, to) + 1).div(daysInMonth(y, m));
    });
    const total = weights.reduce((acc, w) => acc.plus(w), ZERO);
    if (months.length === 1 || total.eq(0)) {
      return { allocations: [{ month: months[0], amount }], coveredMonths: total };
    }
    const allocations: Allocation[] = [];
    let allocated = ZERO;
    months.forEach((month, index) => {
      const share =
        index === months.length - 1 ? amount.minus(allocated) : q(amount.times(weights[index]).div(total));
      allocated = allocated.plus(share);
      allocations.push({ month, amount: share });
    });
    return { allocations, coveredMonths: total };
  }
  const anchor = start ?? line.accrualDate ?? line.invoiceDate;
  if (!anchor) return { allocations: [], coveredMonths: null };
  return { allocations: [{ month: monthOf(anchor), amount }], coveredMonths: null };
}

export function frequencyFromCoverage(months: Dec | null): Frequency | null {
  if (months === null) return null;
  const value = months.toNumber();
  if (value <= 1.5) return "Monthly";
  if (value <= 4.5) return "Quarterly";
  if (value <= 9) return "Semi-annual";
  return "Annual";
}

export function vatFromRate(rate: string | null): "0" | "20" | null {
  const value = toDecimal(rate);
  if (value === null) return null;
  if (value.eq(0)) return "0";
  if (value.eq("0.2") || value.eq(20)) return "20";
  return null;
}

/** Valeur la plus fréquente (premier rencontré en cas d'égalité). */
class Tally<T> {
  private counts = new Map<T, number>();
  add(value: T | null | undefined) {
    if (value === null || value === undefined) return;
    this.counts.set(value, (this.counts.get(value) ?? 0) + 1);
  }
  top(): T | null {
    let best: T | null = null;
    let count = 0;
    for (const [value, n] of this.counts) {
      if (n > count) {
        best = value;
        count = n;
      }
    }
    return best;
  }
}

export type ActualIdentity = {
  key: string;
  codeKey: string;
  client: string;
  projectCode: string;
  /** Nom du projet : champ « Project » de Fact_Revenue (le plus fréquent pour le Long code). */
  projectName: string | null;
  /** Début de facturation (AAAA-MM-JJ) : première période facturée. */
  startDate: string | null;
  product: string;
  frequency: Frequency;
  vatPercent: "0" | "20" | null;
  /** Montants réels par mois (≤ clôture, ≥ début d'horizon). */
  values: Map<IsoMonth, Dec>;
};

export type ActualsReport = {
  /** Lignes Fact_Revenue lues (une par facture × ligne × période). */
  invoiceLines: number;
  /** Lignes dont la colonne MRR est non nulle et dont le mois est un mois réel de l'horizon. */
  mrrRows: number;
  /** Lignes sans valeur MRR (colonne absente, vide ou illisible) : comptées pour 0. */
  rowsWithoutMrr: number;
  /** Lignes à MRR non nul dont Period est illisible ou vide : écartées (aucun mois). */
  rowsWithoutPeriod: number;
  /** Lignes à MRR non nul postérieures à la clôture : jamais utilisées comme réels. */
  rowsAfterClosing: number;
  /** Lignes à MRR non nul antérieures à l'ouverture de l'horizon. */
  rowsBeforeHorizon: number;
  /** Lignes à MRR non nul sans Long code ni Short code, écartées. */
  ignoredWithoutCode: number;
  /** Montant MRR des lignes écartées faute de code. */
  ignoredWithoutCodeAmount: string;
  /** Mois d'identités à MRR négatif (avoirs), conservés tels quels comme dans le DAX. */
  negativeMonths: number;
  /** Aucune ligne n'a de MRR : la colonne MRR manque ou l'instantané est ancien (actualiser). */
  noMrrData: boolean;
  /** Aucune ligne n'a de Revenue MTD : colonne absente ou instantané ancien (actualiser) ; pas de PS. */
  noRevenueMtdData: boolean;
  /** Lignes PS à Revenue MTD non nul retenues sur un mois de la fenêtre. */
  psRows: number;
  /** Lignes PS à Revenue MTD non nul sans Long code ni Short code, écartées. */
  psIgnoredWithoutCode: number;
  /** Lignes PS à Revenue MTD non nul sans Period lisible, écartées. */
  psIgnoredWithoutPeriod: number;
  licensingLines: number;
  psLines: number;
  /** Lignes PS (factures) ignorées car ni MRR ni catégorie reconnue. */
  ignoredOther: number;
  /** Conservé pour compatibilité (plus aucun plancher à zéro : le MRR est repris tel quel). */
  flooredMonths: number;
  /** Σ du MRR des mois réels retenus. */
  licensingAmount: string;
  psAmount: string;
};

export type Actuals = {
  closingMonth: IsoMonth;
  fromMonth: IsoMonth;
  licensing: ActualIdentity[];
  ps: ActualIdentity[];
  report: ActualsReport;
};

type Builder = {
  key: string;
  codeKey: string;
  clients: Tally<string>;
  codes: Tally<string>;
  projects: Tally<string>;
  /** Début de la plus ancienne période facturée (date d'ancrage des lignes non mensuelles). */
  firstStart: string | null;
  products: Tally<string>;
  frequencies: Tally<Frequency>;
  vats: Tally<"0" | "20">;
  values: Map<IsoMonth, Dec>;
};

export function identityKeyOf(projectCode: string, product: string, client: string): string {
  return `${norm(client)}\u0000${norm(projectCode)}\u0000${norm(product)}`;
}

/** Nombre de mois couverts par une période de service (≈ jours / 30,4375). */
function coverageMonths(start: IsoDate | null, end: IsoDate | null): Dec | null {
  if (!start || !end || end < start) return null;
  return new D(diffDays(start, end) + 1).div("30.4375");
}

/**
 * Dérive les mois réels depuis Fact_Revenue.
 *
 * MRR Licensing : somme de la colonne `MRR` par (client × code projet × produit) et par `Period`. Aucune
 * répartition de montant : une ligne de facture couvrant plusieurs mois est répétée dans Fact_Revenue pour
 * chaque `Period` avec son MRR mensuel. Les lignes dont `Period` est postérieur à la clôture ne sont
 * jamais des mois réels. PS : colonne `Revenue MTD` par `Period`, sommée sur toutes les lignes classées PS.
 */
export function deriveActuals(
  rows: FactRevenueLine[],
  { closingMonth, fromMonth }: { closingMonth: IsoMonth; fromMonth: IsoMonth },
): Actuals {
  const report: ActualsReport = {
    invoiceLines: rows.length,
    mrrRows: 0,
    rowsWithoutMrr: 0,
    rowsWithoutPeriod: 0,
    rowsAfterClosing: 0,
    rowsBeforeHorizon: 0,
    ignoredWithoutCode: 0,
    ignoredWithoutCodeAmount: "0.00",
    negativeMonths: 0,
    noMrrData: false,
    noRevenueMtdData: false,
    psRows: 0,
    psIgnoredWithoutCode: 0,
    psIgnoredWithoutPeriod: 0,
    licensingLines: 0,
    psLines: 0,
    ignoredOther: 0,
    flooredMonths: 0,
    licensingAmount: "0.00",
    psAmount: "0.00",
  };
  const builders = { licensing: new Map<string, Builder>(), ps: new Map<string, Builder>() };
  const builderFor = (kind: "licensing" | "ps", key: string, projectCode: string): Builder => {
    const map = builders[kind];
    let builder = map.get(key);
    if (!builder) {
      builder = {
        key,
        codeKey: norm(projectCode),
        clients: new Tally(),
        codes: new Tally(),
        projects: new Tally(),
        firstStart: null,
        products: new Tally(),
        frequencies: new Tally(),
        vats: new Tally(),
        values: new Map(),
      };
      map.set(key, builder);
    }
    return builder;
  };
  const describe = (
    builder: Builder,
    row: FactRevenueLine,
    client: string,
    code: string,
    product: string,
  ) => {
    builder.clients.add(client);
    builder.codes.add(code);
    builder.projects.add(row.project?.trim() || null);
    const anchor = row.periodStartDate ?? row.invoiceDate;
    if (anchor && (builder.firstStart === null || anchor < builder.firstStart)) builder.firstStart = anchor;
    builder.products.add(product);
    builder.vats.add(vatFromRate(row.vatRate));
  };
  let ignoredCodeAmount = ZERO;
  let anyMrr = false;

  // 1. MRR Licensing : colonne MRR par Period.
  for (const row of rows) {
    const mrr = toDecimal(row.mrr);
    if (mrr === null) {
      report.rowsWithoutMrr++;
      continue;
    }
    anyMrr = true;
    if (mrr.eq(0)) continue;
    const month = row.periodMonth ?? null;
    if (!month) {
      report.rowsWithoutPeriod++;
      continue;
    }
    if (month > closingMonth) {
      report.rowsAfterClosing++;
      continue;
    }
    if (month < fromMonth) {
      report.rowsBeforeHorizon++;
      continue;
    }
    const projectCode = row.longCode?.trim() || row.shortCode?.trim() || "";
    if (!projectCode) {
      report.ignoredWithoutCode++;
      ignoredCodeAmount = ignoredCodeAmount.plus(mrr);
      continue;
    }
    const kind = classifyInvoice(row);
    const product =
      row.revenueSubCategory?.trim() ||
      row.revenueCategory?.trim() ||
      (kind === "ps" ? "Professional Services" : "Licensing");
    const client = row.endCustomer?.trim() || row.billableCustomer?.trim() || "Client inconnu";
    const builder = builderFor("licensing", identityKeyOf(projectCode, product, client), projectCode);
    describe(builder, row, client, projectCode, product);
    builder.frequencies.add(frequencyFromCoverage(coverageMonths(row.periodStartDate, row.periodEndDate)));
    builder.values.set(month, (builder.values.get(month) ?? ZERO).plus(mrr));
    report.mrrRows++;
    report.licensingLines++;
  }
  report.noMrrData = rows.length > 0 && !anyMrr;
  report.ignoredWithoutCodeAmount = ignoredCodeAmount.toFixed(2);

  // 2. Professional Services : colonne Revenue MTD par Period, toutes les lignes classées PS.
  let anyRevenueMtd = false;
  for (const row of rows) {
    const revenue = toDecimal(row.revenueMtd);
    if (revenue === null) continue;
    anyRevenueMtd = true;
    if (revenue.eq(0)) continue;
    const kind = classifyInvoice(row);
    if (kind !== "ps") {
      if (kind === "other") report.ignoredOther++;
      continue;
    }
    const month = row.periodMonth ?? null;
    if (!month) {
      report.psIgnoredWithoutPeriod++;
      continue;
    }
    if (month > closingMonth || month < fromMonth) continue;
    const projectCode = row.longCode?.trim() || row.shortCode?.trim() || "";
    if (!projectCode) {
      report.psIgnoredWithoutCode++;
      continue;
    }
    const product = row.revenueSubCategory?.trim() || row.revenueCategory?.trim() || "Professional Services";
    const client = row.endCustomer?.trim() || row.billableCustomer?.trim() || "Client inconnu";
    const builder = builderFor("ps", identityKeyOf(projectCode, product, client), projectCode);
    describe(builder, row, client, projectCode, product);
    builder.values.set(month, (builder.values.get(month) ?? ZERO).plus(revenue));
    report.psRows++;
    report.psLines++;
  }
  report.noRevenueMtdData = rows.length > 0 && !anyRevenueMtd;
  const finish = (map: Map<string, Builder>, countNegative: boolean): ActualIdentity[] =>
    [...map.values()]
      .map((builder) => {
        const values = new Map<IsoMonth, Dec>();
        for (const [month, value] of [...builder.values].sort(([a], [b]) => (a < b ? -1 : 1))) {
          const amount = q(value);
          if (countNegative && amount.lt(0)) report.negativeMonths++;
          if (!amount.eq(0)) values.set(month, amount);
        }
        return {
          key: builder.key,
          codeKey: builder.codeKey,
          client: builder.clients.top() ?? "Client inconnu",
          projectCode: builder.codes.top() ?? "",
          projectName: builder.projects.top(),
          startDate: builder.firstStart,
          product: builder.products.top() ?? "",
          frequency: builder.frequencies.top() ?? "Monthly",
          vatPercent: builder.vats.top(),
          values,
        };
      })
      .sort((a, b) =>
        `${a.client}\u0000${a.projectCode}\u0000${a.product}`.localeCompare(
          `${b.client}\u0000${b.projectCode}\u0000${b.product}`,
          "fr",
        ),
      );
  // Le MRR est repris tel quel (somme DAX) : pas de plancher à zéro ; les avoirs sont comptés et signalés.
  const licensing = finish(builders.licensing, true);
  // Les PS gardent leur signe : un avoir PS est un revenu négatif réel.
  const ps = finish(builders.ps, false);
  const total = (items: ActualIdentity[]) =>
    items
      .flatMap((item) => [...item.values.values()])
      .reduce((acc, v) => acc.plus(v), ZERO)
      .toFixed(2);
  report.licensingAmount = total(licensing);
  report.psAmount = total(ps);
  return { closingMonth, fromMonth, licensing, ps, report };
}

/**
 * Horizon par défaut d'un MRR : décembre N−1 (mois d'ouverture) jusqu'à décembre
 * de l'année qui contient clôture + 12 mois (au moins un exercice de prévision).
 */
export function defaultHorizon(closingMonth: IsoMonth): Horizon {
  const closingYear = Number(closingMonth.slice(0, 4));
  const endYear = Number(addMonths(closingMonth, 12).slice(0, 4));
  return { start: `${closingYear - 1}-12`, end: `${endYear}-12` };
}

function valuesRecord(values: Map<IsoMonth, Dec>): Record<IsoMonth, string> {
  const record: Record<IsoMonth, string> = {};
  for (const [month, value] of values) if (!value.eq(0)) record[month] = value.toFixed(2);
  return record;
}

/** Prévision « à plat » : le MRR du mois de clôture est prolongé jusqu'à la fin de l'horizon. */
export function extendFlat(
  values: Record<IsoMonth, string>,
  fromMonth: IsoMonth,
  horizon: Horizon,
): Record<IsoMonth, string> {
  const base = values[fromMonth];
  const result = { ...values };
  for (const month of monthRange(addMonths(fromMonth, 1), horizon.end)) {
    if (base) result[month] = base;
    else delete result[month];
  }
  return result;
}

function psRows(actuals: Actuals, scenarioKey: string, horizon: Horizon): ContentPs[] {
  return actuals.ps.flatMap((identity) =>
    [...identity.values]
      .filter(([month]) => month >= horizon.start && month <= horizon.end)
      .map(([month, amount]) => ({
        scenarioKey,
        client: identity.client,
        projectCode: identity.projectCode,
        projectName: identity.projectName,
        product: identity.product,
        month,
        amount: amount.toFixed(2),
        vatPercent: identity.vatPercent,
        source: "fact_revenue" as const,
        sourceSheet: "Fact_Revenue",
        sourceCell: null,
      })),
  );
}

/** Contenu initial d'un MRR depuis les factures : mêmes lignes dans chaque scénario, prévision à plat. */
export function contentFromActuals(
  actuals: Actuals,
  scenarios: ContentScenario[],
  horizon: Horizon,
): MrrContent {
  const lines: ContentLine[] = [];
  const ps: ContentPs[] = [];
  for (const scenario of scenarios) {
    for (const identity of actuals.licensing) {
      lines.push({
        scenarioKey: scenario.key,
        client: identity.client,
        projectCode: identity.projectCode,
        projectName: identity.projectName,
        startDate: identity.frequency === "Monthly" ? null : identity.startDate,
        product: identity.product,
        frequency: identity.frequency,
        vatPercent: identity.vatPercent,
        origin: "fact_revenue",
        values: extendFlat(valuesRecord(identity.values), actuals.closingMonth, horizon),
      });
    }
    ps.push(...psRows(actuals, scenario.key, horizon));
  }
  return { horizon, scenarios, lines, ps };
}

/** Ligne du classeur absente des mois réels de Fact_Revenue (ses mois réels sont mis à zéro). */
export type UnmatchedLine = {
  scenario: string;
  client: string;
  projectCode: string;
  product: string;
  /** MRR du classeur au dernier mois réel (clôture). */
  fileClosing: string;
  /** Σ du MRR du classeur sur les mois réels, remplacé par 0. */
  fileActualSum: string;
};

/** Écart par code projet au mois de clôture : classeur (avant alignement) − Fact_Revenue (après). */
export type CodeBoundaryDiff = {
  scenario: string;
  projectCode: string;
  fileClosing: string;
  actualClosing: string;
  /** classeur − Fact_Revenue : mouvement parasite créé au mois suivant la clôture si non nul. */
  diff: string;
};

export type AlignReport = {
  matchedLines: number;
  addedLines: number;
  unmatchedLines: number;
  changedValues: number;
  psReplaced: number;
  psAdded: number;
  /** Instantané sans Revenue MTD : les PS réels du classeur ont été conservés tels quels. */
  psKept?: boolean;
  /** Lignes du classeur sans équivalent dans les mois réels de Fact_Revenue (au plus 100 détaillées). */
  unmatched?: UnmatchedLine[];
  /** Σ des MRR du classeur à la clôture remplacés par 0 faute de correspondance. */
  unmatchedClosingAmount?: string;
  /** Lignes Fact_Revenue ajoutées au classeur (au plus 100 détaillées). */
  added?: { scenario: string; client: string; projectCode: string; product: string; actualClosing: string }[];
  /** Codes dont le MRR de clôture diffère entre classeur et Fact_Revenue, plus gros écarts d'abord (100 max). */
  boundary?: CodeBoundaryDiff[];
  boundaryCount?: number;
  /** MRR total par mois réel : classeur avant alignement vs Fact_Revenue, premier scénario. */
  monthTotals?: { month: IsoMonth; file: string; actual: string }[];
};

const code2 = (value: string) => norm(value);

/**
 * Aligne les mois réels d'un contenu (import, report d'un MRR précédent,
 * actualisation d'un brouillon) sur Fact_Revenue : pour chaque scénario, les
 * mois ≤ clôture de chaque ligne prennent le MRR réel (colonne MRR par Period ; 0 sans
 * ligne), les lignes réelles absentes sont ajoutées avec une prévision à plat, et les
 * PS des mois réels sont remplacés par les PS facturés.
 *
 * Rapprochement (casse, accents, espaces et ponctuation ignorés) : client + code + produit ; à défaut
 * code + produit, ou le code seul, s'ils désignent une seule ligne des deux côtés. Les lignes du
 * classeur sans correspondance sont mises à 0 sur les mois réels ET listées (`unmatched`) avec leur
 * montant, ainsi que l'écart par code à la clôture (`boundary`) qui explique tout mouvement parasite
 * du mois suivant (le classeur y garde sa prévision).
 */
export function alignActuals(
  content: MrrContent,
  actuals: Actuals,
): { content: MrrContent; report: AlignReport } {
  const closing = actuals.closingMonth;
  const report: AlignReport = {
    matchedLines: 0,
    addedLines: 0,
    unmatchedLines: 0,
    changedValues: 0,
    psReplaced: 0,
    psAdded: 0,
    unmatched: [],
    added: [],
    boundary: [],
    boundaryCount: 0,
    monthTotals: [],
  };
  const actualMonths = monthRange(
    content.horizon.start,
    closing < content.horizon.end ? closing : content.horizon.end,
  );
  const lastActual = actualMonths[actualMonths.length - 1] ?? closing;
  const byKey = new Map(actuals.licensing.map((identity) => [identity.key, identity]));
  const byCode = new Map<string, ActualIdentity[]>();
  const byCodeProduct = new Map<string, ActualIdentity[]>();
  for (const identity of actuals.licensing) {
    byCode.set(identity.codeKey, [...(byCode.get(identity.codeKey) ?? []), identity]);
    const cp = `${identity.codeKey}\u0000${norm(identity.product)}`;
    byCodeProduct.set(cp, [...(byCodeProduct.get(cp) ?? []), identity]);
  }
  const lines: ContentLine[] = [];
  const monthFile = new Map<IsoMonth, Dec>();
  const monthActual = new Map<IsoMonth, Dec>();
  const unmatchedAll: UnmatchedLine[] = [];
  const boundary: CodeBoundaryDiff[] = [];
  let unmatchedClosing = ZERO;
  let firstScenario = true;
  for (const scenario of content.scenarios) {
    const scenarioLines = content.lines.filter((line) => line.scenarioKey === scenario.key);
    const linesPerCode = new Map<string, number>();
    const linesPerCodeProduct = new Map<string, number>();
    for (const line of scenarioLines) {
      const code = code2(line.projectCode);
      linesPerCode.set(code, (linesPerCode.get(code) ?? 0) + 1);
      const cp = `${code}\u0000${norm(line.product)}`;
      linesPerCodeProduct.set(cp, (linesPerCodeProduct.get(cp) ?? 0) + 1);
    }
    const used = new Set<string>();
    const fileByCode = new Map<string, { code: string; value: Dec }>();
    const outByCode = new Map<string, Dec>();
    const addClosing = (map: Map<string, Dec>, code: string, value: Dec) =>
      map.set(code, (map.get(code) ?? ZERO).plus(value));
    const fileCodeLabel = new Map<string, string>();
    for (const line of scenarioLines) {
      let identity = byKey.get(identityKeyOf(line.projectCode, line.product, line.client));
      const code = code2(line.projectCode);
      if (!identity) {
        const candidates = byCode.get(code) ?? [];
        if (candidates.length === 1 && linesPerCode.get(code) === 1) identity = candidates[0];
      }
      if (!identity) {
        const cp = `${code}\u0000${norm(line.product)}`;
        const candidates = byCodeProduct.get(cp) ?? [];
        if (candidates.length === 1 && linesPerCodeProduct.get(cp) === 1) identity = candidates[0];
      }
      if (identity && used.has(identity.key)) identity = undefined;
      const values = { ...line.values };
      const fileClosing = new D(line.values[lastActual] ?? "0");
      fileCodeLabel.set(code, line.projectCode.trim());
      if (identity) {
        used.add(identity.key);
        report.matchedLines++;
      } else {
        report.unmatchedLines++;
      }
      let fileSum = ZERO;
      for (const month of actualMonths) {
        const actual = identity?.values.get(month);
        const next = actual && !actual.eq(0) ? actual.toFixed(2) : undefined;
        const previous = values[month];
        const prevDec = previous ? new D(previous) : ZERO;
        fileSum = fileSum.plus(prevDec);
        if (firstScenario) monthFile.set(month, (monthFile.get(month) ?? ZERO).plus(prevDec));
        if (prevDec.eq(next ? new D(next) : ZERO)) continue;
        report.changedValues++;
        if (next) values[month] = next;
        else delete values[month];
      }
      fileByCode.set(code, {
        code: line.projectCode.trim(),
        value: (fileByCode.get(code)?.value ?? ZERO).plus(fileClosing),
      });
      addClosing(outByCode, code, new D(values[lastActual] ?? "0"));
      if (!identity && (!fileSum.eq(0) || !fileClosing.eq(0))) {
        unmatchedClosing = unmatchedClosing.plus(fileClosing);
        unmatchedAll.push({
          scenario: scenario.key,
          client: line.client,
          projectCode: line.projectCode,
          product: line.product,
          fileClosing: fileClosing.toFixed(2),
          fileActualSum: fileSum.toFixed(2),
        });
      }
      lines.push({
        ...line,
        projectName: line.projectName ?? identity?.projectName ?? null,
        startDate: line.startDate ?? (line.frequency === "Monthly" ? null : (identity?.startDate ?? null)),
        vatPercent: line.vatPercent ?? identity?.vatPercent ?? null,
        values,
      });
    }
    for (const identity of actuals.licensing) {
      if (used.has(identity.key)) continue;
      if (![...identity.values.keys()].some((month) => month >= content.horizon.start)) continue;
      report.addedLines++;
      const added: ContentLine = {
        scenarioKey: scenario.key,
        client: identity.client,
        projectCode: identity.projectCode,
        projectName: identity.projectName,
        startDate: identity.frequency === "Monthly" ? null : identity.startDate,
        product: identity.product,
        frequency: identity.frequency,
        vatPercent: identity.vatPercent,
        origin: "fact_revenue",
        values: extendFlat(valuesRecord(identity.values), closing, content.horizon),
      };
      lines.push(added);
      const code = code2(identity.projectCode);
      fileCodeLabel.set(code, fileCodeLabel.get(code) ?? identity.projectCode);
      addClosing(outByCode, code, new D(added.values[lastActual] ?? "0"));
      if (report.added && report.added.length < 100) {
        report.added.push({
          scenario: scenario.key,
          client: identity.client,
          projectCode: identity.projectCode,
          product: identity.product,
          actualClosing: new D(added.values[lastActual] ?? "0").toFixed(2),
        });
      }
    }
    if (firstScenario) {
      for (const identity of actuals.licensing) {
        for (const month of actualMonths) {
          const value = identity.values.get(month);
          if (value) monthActual.set(month, (monthActual.get(month) ?? ZERO).plus(value));
        }
      }
    }
    for (const code of new Set([...fileByCode.keys(), ...outByCode.keys()])) {
      const fileValue = fileByCode.get(code)?.value ?? ZERO;
      const outValue = outByCode.get(code) ?? ZERO;
      if (fileValue.minus(outValue).abs().lt("0.005")) continue;
      boundary.push({
        scenario: scenario.key,
        projectCode: fileByCode.get(code)?.code ?? fileCodeLabel.get(code) ?? code,
        fileClosing: fileValue.toFixed(2),
        actualClosing: outValue.toFixed(2),
        diff: fileValue.minus(outValue).toFixed(2),
      });
    }
    firstScenario = false;
  }
  report.unmatched = unmatchedAll
    .sort((a, b) => Math.abs(Number(b.fileActualSum)) - Math.abs(Number(a.fileActualSum)))
    .slice(0, 100);
  report.unmatchedClosingAmount = unmatchedClosing.toFixed(2);
  boundary.sort((a, b) => Math.abs(Number(b.diff)) - Math.abs(Number(a.diff)));
  report.boundaryCount = boundary.length;
  report.boundary = boundary.slice(0, 100);
  report.monthTotals = actualMonths.map((month) => ({
    month,
    file: (monthFile.get(month) ?? ZERO).toFixed(2),
    actual: (monthActual.get(month) ?? ZERO).toFixed(2),
  }));
  const ps: ContentPs[] = [];
  // Sans Revenue MTD dans l'instantané (ancien), les PS réels du classeur sont conservés tels quels :
  // jamais de remplacement par des montants dérivés d'autre chose.
  const keepFilePs = actuals.report.noRevenueMtdData;
  report.psKept = keepFilePs;
  for (const row of content.ps) {
    if (row.month <= closing && !keepFilePs) report.psReplaced++;
    else ps.push(row);
  }
  if (!keepFilePs) {
    for (const scenario of content.scenarios) {
      const rows = psRows(actuals, scenario.key, content.horizon);
      report.psAdded += rows.length;
      ps.push(...rows);
    }
  }
  return { content: { ...content, lines, ps }, report };
}

/**
 * Recadre un contenu sur un nouvel horizon (report d'un MRR sur une clôture
 * suivante) : les mois hors horizon sont retirés, les mois ajoutés en fin
 * prolongent la dernière valeur connue.
 */
export function reframeContent(content: MrrContent, horizon: Horizon): MrrContent {
  const lastMonth = content.horizon.end;
  const lines = content.lines.map((line) => {
    const values: Record<IsoMonth, string> = {};
    for (const [month, value] of Object.entries(line.values)) {
      if (month >= horizon.start && month <= horizon.end) values[month] = value;
    }
    const base = line.values[lastMonth];
    if (base && horizon.end > lastMonth) {
      for (const month of monthRange(addMonths(lastMonth, 1), horizon.end)) {
        if (month >= horizon.start) values[month] = base;
      }
    }
    return { ...line, values };
  });
  const ps = content.ps.filter((row) => row.month >= horizon.start && row.month <= horizon.end);
  return { ...content, horizon, lines, ps };
}
