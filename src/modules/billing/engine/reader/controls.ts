import { addMonths, type IsoDate, type IsoMonth, monthOf, parts } from "@/lib/core/dates";
import { D, type Dec, dec, ZERO } from "@/lib/core/money";
import { frequency } from "../frequency";
import { missing, readDate } from "./common";
import { MOVEMENTS, type Observation, type SheetControls } from "./types";

/**
 * Contrôles de cohérence du MRR (port de `mrr_controls.py`). Chaque fonction
 * renvoie les écarts constatés (vide = contrôle réussi). Tolérance d'un centime :
 * les montants du MRR sont des résultats de formules Excel.
 */

export const TOLERANCE = new D("0.01");
const RESIDUAL = new D(1);
const TRANSFER_WINDOW = 12;

type Lines = Map<string, Map<string, Map<IsoMonth, Dec>>>;

function licensing(observations: Observation[], scenario: string): Lines {
  const subset = observations.filter((o) => o.scenario === scenario && o.revenueCategory === "Licensing");
  const byKey = subset.some((o) => o.rowKey !== null);
  const lines: Lines = new Map();
  for (const o of subset) {
    if (o.period === null) continue;
    const key = byKey ? String(o.rowKey) : String(o.sourceRow);
    const roles = lines.get(key) ?? new Map<string, Map<IsoMonth, Dec>>();
    lines.set(key, roles);
    const months = roles.get(o.sourceBlock) ?? new Map<IsoMonth, Dec>();
    roles.set(o.sourceBlock, months);
    months.set(monthOf(o.period), dec(o.amount));
  }
  return lines;
}

export type Gap = Record<string, unknown>;

/** Opening + mouvements = Closing et Opening = Closing du mois précédent, à partir de `start`. */
export function rollforward(observations: Observation[], scenario: string, start?: IsoMonth): Gap[] {
  const gaps: Gap[] = [];
  for (const [line, roles] of licensing(observations, scenario)) {
    const closing = roles.get("Closing") ?? new Map<IsoMonth, Dec>();
    const months = [...closing.keys()].sort();
    months.forEach((month, index) => {
      if (start && month < start) return;
      const previous = index > 0 ? months[index - 1] : null;
      const opening = roles.get("Opening")?.get(month) ?? ZERO;
      let moves = ZERO;
      for (const role of MOVEMENTS) moves = moves.plus(roles.get(role)?.get(month) ?? ZERO);
      const value = closing.get(month) ?? ZERO;
      if (opening.plus(moves).minus(value).abs().gt(TOLERANCE)) {
        gaps.push({
          line,
          month,
          check: "opening+mouvements≠closing",
          gap: opening.plus(moves).minus(value),
        });
      }
      const before = previous ? (closing.get(previous) ?? ZERO) : null;
      if (before !== null && opening.minus(before).abs().gt(TOLERANCE)) {
        gaps.push({ line, month, check: "opening≠closing(m-1)", gap: opening.minus(before) });
      }
    });
  }
  return gaps;
}

/** Somme des Closing détaillés = ligne Closing MRR de la synthèse, pour chaque mois dès `start`. */
export function summaryClosing(
  observations: Observation[],
  controls: Record<string, SheetControls>,
  scenario: string,
  start?: IsoMonth,
): Gap[] {
  const summary = controls[scenario]?.summaryClosing;
  if (!summary) return [{ check: "synthèse absente" }];
  const totals = new Map<IsoMonth, Dec>();
  for (const roles of licensing(observations, scenario).values()) {
    for (const [month, amount] of roles.get("Closing") ?? []) {
      totals.set(month, (totals.get(month) ?? ZERO).plus(amount));
    }
  }
  const gaps: Gap[] = [];
  for (const [period, expected] of Object.entries(summary)) {
    const month = monthOf(period);
    if (start && month < start) continue;
    const total = totals.get(month) ?? ZERO;
    if (total.minus(expected).abs().gt(TOLERANCE)) {
      gaps.push({ month, detail: total, summary: dec(expected), gap: total.minus(expected) });
    }
  }
  return gaps;
}

function servicesByMonth(observations: Observation[], scenario: string) {
  const total = new Map<IsoMonth, Dec>();
  const byCustomer = new Map<string, Map<IsoMonth, Dec>>();
  for (const o of observations) {
    if (o.scenario !== scenario || o.revenueCategory !== "Professional Services" || o.period === null)
      continue;
    const month = monthOf(o.period);
    total.set(month, (total.get(month) ?? ZERO).plus(dec(o.amount)));
    const key = String(o.dims.endCustomer ?? "")
      .trim()
      .toLowerCase();
    const series = byCustomer.get(key) ?? new Map<IsoMonth, Dec>();
    byCustomer.set(key, series);
    series.set(month, (series.get(month) ?? ZERO).plus(dec(o.amount)));
  }
  return { total, byCustomer };
}

/** Somme des lignes de services = ligne Total de NON RECURRING REVENUE. */
export function servicesTotal(
  observations: Observation[],
  controls: Record<string, SheetControls>,
  scenario: string,
): Gap[] {
  const expected = controls[scenario]?.servicesTotal;
  if (!expected) return [{ check: "total des services absent" }];
  const { total } = servicesByMonth(observations, scenario);
  const gaps: Gap[] = [];
  for (const [period, value] of Object.entries(expected)) {
    const month = monthOf(period);
    const lines = total.get(month) ?? ZERO;
    if (lines.minus(value).abs().gt(TOLERANCE))
      gaps.push({ month, lines, total: dec(value), gap: lines.minus(value) });
  }
  return gaps;
}

/** REVENUE BY CUSTOMER = licences + services ; licences = Closing détaillés ; services = lignes NRR. */
export function customerRevenue(
  observations: Observation[],
  controls: Record<string, SheetControls>,
  scenario: string,
): Gap[] {
  const sheet = controls[scenario];
  if (!sheet || !Object.keys(sheet.customers).length) return [{ check: "REVENUE BY CUSTOMER absent" }];
  const closing = new Map<string, Map<IsoMonth, Dec>>();
  for (const o of observations) {
    if (o.scenario !== scenario || o.sourceBlock !== "Closing" || o.period === null) continue;
    const key = String(o.dims.endCustomer ?? "")
      .trim()
      .toLowerCase();
    const series = closing.get(key) ?? new Map<IsoMonth, Dec>();
    closing.set(key, series);
    const month = monthOf(o.period);
    series.set(month, (series.get(month) ?? ZERO).plus(dec(o.amount)));
  }
  const { byCustomer: services } = servicesByMonth(observations, scenario);
  const lower = (record: Record<string, Record<IsoDate, string>>) =>
    new Map(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]));
  const licensingParts = lower(sheet.customerLicensing);
  const serviceParts = lower(sheet.customerServices);
  const gaps: Gap[] = [];
  for (const [name, series] of Object.entries(sheet.customers)) {
    const key = name.toLowerCase();
    for (const [period, total] of Object.entries(series)) {
      const month = monthOf(period);
      const lic = dec(licensingParts.get(key)?.[period]);
      const ps = dec(serviceParts.get(key)?.[period]);
      const checks: [string, Dec, Dec][] = [
        ["total≠licences+services", dec(total), lic.plus(ps)],
        ["licences≠Closing détaillés", lic, closing.get(key)?.get(month) ?? ZERO],
        ["services≠lignes NRR", ps, services.get(key)?.get(month) ?? ZERO],
      ];
      for (const [check, left, right] of checks) {
        if (left.minus(right).abs().gt(TOLERANCE))
          gaps.push({ customer: name, month, check, gap: left.minus(right) });
      }
    }
  }
  return gaps;
}

/** Montant au format français (« 7 500 », « 7 500,50 »). */
export function money(amount: Dec | string | number): string {
  const fixed = dec(amount).toFixed(2);
  const negative = fixed.startsWith("-");
  const [int, frac] = (negative ? fixed.slice(1) : fixed).split(".");
  const text = `${negative ? "-" : ""}${int.replace(/\B(?=(\d{3})+(?!\d))/g, " ")},${frac}`;
  return text.endsWith(",00") ? text.slice(0, -3) : text;
}

type LicensingLine = {
  key: string;
  number: number;
  customer: string;
  code: unknown;
  sub: unknown;
  mode: unknown;
  start: unknown;
  sheet: string;
  row: number | null;
  closing: Map<IsoMonth, Dec>;
  movements: Record<string, Map<IsoMonth, { amount: Dec; cell: string }>>;
  net?: Map<IsoMonth, Dec>;
};

/** Lignes de licence du format de référence : identité, cellule Closing et mouvements par mois. */
function licensingLines(observations: Observation[], scenario: string): LicensingLine[] {
  const subset = observations.filter((o) => o.scenario === scenario && o.revenueCategory === "Licensing");
  if (!subset.length || !subset.some((o) => o.rowKey !== null)) return [];
  const lines = new Map<string, LicensingLine>();
  for (const o of subset) {
    const key = String(o.rowKey);
    let line = lines.get(key);
    if (!line) {
      line = {
        key,
        number: Number(o.lineNumber),
        customer: String(o.dims.endCustomer),
        code: o.dims.projectCode,
        sub: o.dims.revenueSubcategory,
        mode: o.dims.billingMode,
        start: o.startDate,
        sheet: o.sourceSheet,
        row: null,
        closing: new Map(),
        movements: Object.fromEntries(MOVEMENTS.map((m) => [m, new Map()])),
      };
      lines.set(key, line);
    }
    if (o.period === null) continue;
    const month = monthOf(o.period);
    if (o.sourceBlock === "Closing") {
      line.closing.set(month, dec(o.amount));
      line.row = o.sourceRow;
    } else if ((MOVEMENTS as readonly string[]).includes(o.sourceBlock)) {
      line.movements[o.sourceBlock].set(month, { amount: dec(o.amount), cell: o.sourceCell });
    }
  }
  return [...lines.values()];
}

const describe = (line: LicensingLine) => `n°${line.number} (${line.sub})`;
const fmtMonth = (month: IsoMonth) => `${month.slice(5, 7)}/${month.slice(0, 4)}`;

export type ControlFinding = { sheet: string; row: number | null; message: string };

/** Lignes non mensuelles facturées sans Start date. */
export function missingStartDates(observations: Observation[], scenario: string): ControlFinding[] {
  const found: ControlFinding[] = [];
  for (const line of licensingLines(observations, scenario)) {
    const count = frequency(line.mode);
    if (count === null || count <= 1 || !(missing(line.start) || readDate(line.start) === null)) continue;
    if (![...line.closing.values()].some((v) => v.abs().gte(RESIDUAL))) continue;
    found.push({
      sheet: line.sheet,
      row: line.row,
      message:
        `Ligne n°${line.number} ${line.customer} / ${line.code} / ${line.sub} (${line.mode}) : Start date absente ` +
        "dans le MRR ; à compléter (à défaut, date des factures Fact_Revenue ou 1er mois de MRR).",
    });
  }
  return found;
}

/** Deux lignes d'un même client et d'un même code avec le même mouvement, du même montant, le même mois. */
export function probableDuplicates(observations: Observation[], scenario: string): ControlFinding[] {
  const groups = new Map<string, LicensingLine[]>();
  for (const line of licensingLines(observations, scenario)) {
    const key = JSON.stringify([line.customer.trim().toLowerCase(), String(line.code).trim().toLowerCase()]);
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  const found: ControlFinding[] = [];
  for (const lines of groups.values()) {
    if (lines.length < 2) continue;
    for (const role of MOVEMENTS) {
      const same = new Map<string, { month: IsoMonth; amount: Dec; entries: [LicensingLine, string][] }>();
      for (const line of lines) {
        for (const [month, { amount, cell }] of line.movements[role]) {
          if (amount.abs().lt(RESIDUAL)) continue;
          const key = `${month}|${amount.toString()}`;
          const group = same.get(key) ?? { month, amount, entries: [] };
          group.entries.push([line, cell]);
          same.set(key, group);
        }
      }
      const sorted = [...same.values()].sort((a, b) =>
        a.month !== b.month ? (a.month < b.month ? -1 : 1) : a.amount.comparedTo(b.amount),
      );
      for (const { month, amount, entries } of sorted) {
        if (entries.length < 2) continue;
        const first = entries[0][0];
        const names = entries.map(([line, cell]) => `${describe(line)} ${cell}`).join(" et ");
        found.push({
          sheet: first.sheet,
          row: first.row,
          message:
            `${first.customer} / ${first.code} : les lignes ${names} portent le même mouvement ${role} de ` +
            `${money(amount)} € en ${fmtMonth(month)} : doublon probable de saisie.`,
        });
      }
    }
  }
  return found;
}

function monthsBetween(a: IsoMonth, b: IsoMonth): number {
  const pa = parts(`${a}-01`);
  const pb = parts(`${b}-01`);
  return (pb.year - pa.year) * 12 + pb.month - pa.month;
}

/** Mouvement +X puis −X sur une ligne, repris à l'identique (ou en miroir) sur une autre ligne du client. */
export function temporaryTransfers(observations: Observation[], scenario: string): ControlFinding[] {
  const byCustomer = new Map<string, LicensingLine[]>();
  for (const line of licensingLines(observations, scenario)) {
    const net = new Map<IsoMonth, Dec>();
    for (const role of MOVEMENTS) {
      for (const [month, { amount }] of line.movements[role])
        net.set(month, (net.get(month) ?? ZERO).plus(amount));
    }
    line.net = new Map([...net].filter(([, v]) => v.abs().gte(RESIDUAL)));
    const key = line.customer.trim().toLowerCase();
    byCustomer.set(key, [...(byCustomer.get(key) ?? []), line]);
  }
  const found: ControlFinding[] = [];
  const seen = new Set<string>();
  for (const group of byCustomer.values()) {
    for (const line of group) {
      const net = line.net ?? new Map<IsoMonth, Dec>();
      const months = [...net.keys()].sort();
      months.forEach((first, index) => {
        const amount = net.get(first) as Dec;
        const second = months
          .slice(index + 1)
          .find((m) => (net.get(m) as Dec).eq(amount.neg()) && monthsBetween(first, m) <= TRANSFER_WINDOW);
        if (second === undefined) return;
        for (const other of group) {
          const otherNet = other.net ?? new Map<IsoMonth, Dec>();
          const otherFirst = otherNet.get(first) ?? ZERO;
          if (other === line || !otherFirst.abs().eq(amount.abs())) continue;
          const otherSecond = otherNet.get(second);
          if (!otherSecond || !otherSecond.eq(otherFirst.neg())) continue;
          const key = JSON.stringify([[line.key, other.key].sort(), first, second, amount.abs().toString()]);
          if (seen.has(key)) continue;
          seen.add(key);
          const sign = amount.gt(0) ? "+" : "-";
          const mirror = otherFirst.eq(amount) ? "à l'identique" : "en miroir";
          found.push({
            sheet: line.sheet,
            row: line.row,
            message:
              `${line.customer} : mouvement ${sign}${money(amount.abs())} € en ${fmtMonth(first)} puis ` +
              `${sign === "+" ? "-" : "+"}${money(amount.abs())} € en ${fmtMonth(second)} sur la ligne ` +
              `${describe(line)} ${line.code}, repris ${mirror} sur la ligne ${describe(other)} ${other.code} : ` +
              "transfert temporaire ou saisie en double à vérifier.",
          });
        }
      });
    }
  }
  return found;
}

export function nextMonth(month: IsoMonth): IsoMonth {
  return addMonths(month, 1);
}
