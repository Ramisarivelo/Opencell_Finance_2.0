import type ExcelJS from "exceljs";
import { type IsoMonth, lastDay, monthRange, parts } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { newWorkbook, type Workbook } from "@/lib/excel/workbook";
import { aliasTable, normalizeScenarioLabel, scenarioFor } from "@/modules/billing/engine/scenarios";
import type { MrrLine, PsRow, Scenario, VersionData } from "./engine/model";
import {
  billingMonthly,
  billingRoles,
  computeScenario,
  fiscalYears,
  type ScenarioComputation,
} from "./engine/scenario";

/**
 * Export au format « MRR final » de la Base de facturation (le même classeur que celui
 * déposé dans la Base de facturation) :
 *
 * - `Summary` : un bloc par scénario (Net MRR, Carry-over, Churn, Downsell, Upsell, New,
 *   Revenue / Licensing / Professional services), valeurs en k€, périodes « FY26 YTD »,
 *   « FY26 F », « FY27 P » ; le Net MRR « YTD » égale le Closing MRR du mois de clôture, ce
 *   qui permet à la Base de facturation (et au module à la réimportation) de retrouver la clôture.
 * - une feuille par scénario : en-têtes ligne 1 (code projet, nom projet, sous-catégorie,
 *   fréquence, date de début, mois en colonnes), sections RECURRING REVENUE (totaux puis six
 *   blocs détaillés Opening / Churn / Downsell / Upsell / New / Closing), NON RECURRING REVENUE
 *   (services), REVENUE BY CUSTOMER et REVENUE BY SUB-CATEGORY, colonnes FY à droite.
 *
 * La première colonne mensuelle (mois d'ouverture de l'horizon) ne porte que Closing :
 * Opening et mouvements y sont vides (lus comme 0).
 */

const FONT = "Montserrat";
const MONEY = '_-* #,##0\\ [$€-40C]_-;\\-* #,##0\\ [$€-40C]_-;_-* "-"??\\ [$€-40C]_-;_-@_-';
const RED = "FFC00000";
const BLACK = "FF000000";
const WHITE = "FFFFFFFF";
const GREY = "FFF2F2F2";
const YELLOW = "FFFFF2CC";
const YELLOW_TEXT = "FF7F6000";
const GREEN = "FFDAF2D0";
const EDGE = { style: "thin" as const, color: { argb: "FFD9D9D9" } };
const BORDER = { top: EDGE, left: EDGE, bottom: EDGE, right: EDGE };

const FIRST_MONTH_COL = 9; // colonne I
const ROLES = ["Opening", "Churn", "Downsell", "Upsell", "New", "Closing"] as const;
type Role = (typeof ROLES)[number];
const ROLE_TITLES: Record<Role, string> = {
  Opening: "Opening MRR",
  Churn: "Churn",
  Downsell: "Downsell",
  Upsell: "Upsell",
  New: "New",
  Closing: "Closing MRR",
};

export function colLetter(col: number): string {
  let n = col;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const num = (value: Dec): number => Number(value.toFixed(2));

/** Feuille « reconnue » par la Base de facturation pour un scénario (sinon libellé libre). */
const CANONICAL_SHEETS: Record<string, string> = {
  BC: "Board - Forecast",
  SF: "Sales - Funnel",
  MC: "Sales - Funnel",
  WC: "Worst case",
};

export function scenarioSheetName(scenario: Scenario, taken: Set<string> = new Set()): string {
  const known = CANONICAL_SHEETS[scenario.code.toUpperCase()];
  const table = aliasTable();
  const label = scenario.label.trim();
  // Libellé reconnu par la Base de facturation : conservé tel quel ; sinon feuille canonique du code, sinon libellé libre.
  let name = scenarioFor(label, table) !== null ? label : (known ?? (label || `MRR - ${scenario.code}`));
  name =
    name
      .replace(/[\\/*?:[\]]/g, " ")
      .trim()
      .slice(0, 31) || scenario.code;
  let candidate = name;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${name.slice(0, 28)} ${n++}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** Scénarios que la Base de facturation ne reconnaîtra pas à leur nom de feuille. */
export function exportWarnings(data: VersionData): string[] {
  const warnings: string[] = [];
  const taken = new Set<string>(["summary"]);
  const table = aliasTable();
  const seen = new Map<string, string>();
  for (const scenario of data.scenarios) {
    const sheet = scenarioSheetName(scenario, taken);
    const code = scenarioFor(sheet, table);
    if (code === null) {
      warnings.push(
        `Le scénario « ${scenario.label} » (feuille « ${sheet} ») n'est pas reconnu par la Base de facturation : ` +
          "renommez sa feuille (Board - Forecast, Sales - Funnel…) avant de l'y déposer.",
      );
    } else if (seen.has(code)) {
      warnings.push(
        `Les scénarios « ${seen.get(code)} » et « ${scenario.label} » visent tous deux ${code} dans la Base de facturation.`,
      );
    } else seen.set(code, scenario.label);
  }
  for (const row of data.ps) {
    if (!row.projectCode || !row.product) {
      warnings.push(
        "Des lignes Professional Services n'ont pas de code projet ou de produit : renseignez-les.",
      );
      break;
    }
  }
  return warnings;
}

export function exportFileName(data: VersionData): string {
  return `MRR_Cloture-du-${lastDay(data.closingMonth).replaceAll("-", "")}_v${data.version.number}.xlsx`;
}

type Period = { label: string; from: IsoMonth; to: IsoMonth; kind: "A" | "YTD" | "F" | "P" };

/** Périodes de synthèse : exercices clos « A », YTD et exercice de clôture « F », exercices suivants « P ». */
export function summaryPeriods(data: VersionData): Period[] {
  const closingYear = Number(data.closingMonth.slice(0, 4));
  const yy = (y: number) => String(y % 100).padStart(2, "0");
  const clamp = (from: IsoMonth, to: IsoMonth) => {
    const start = from < data.horizon.start ? data.horizon.start : from;
    const end = to > data.horizon.end ? data.horizon.end : to;
    return start <= end ? { from: start, to: end } : null;
  };
  const periods: Period[] = [];
  for (const year of fiscalYears(data.horizon)) {
    if (year < closingYear) {
      const range = clamp(`${year}-01`, `${year}-12`);
      if (range) periods.push({ label: `FY${yy(year)} A`, kind: "A", ...range });
    }
  }
  const ytd = clamp(`${closingYear}-01`, data.closingMonth);
  if (ytd) periods.push({ label: `FY${yy(closingYear)} YTD`, kind: "YTD", ...ytd });
  const full = clamp(`${closingYear}-01`, `${closingYear}-12`);
  if (full) periods.push({ label: `FY${yy(closingYear)} F`, kind: "F", ...full });
  for (const year of fiscalYears(data.horizon)) {
    if (year > closingYear) {
      const range = clamp(`${year}-01`, `${year}-12`);
      if (range) periods.push({ label: `FY${yy(year)} P`, kind: "P", ...range });
    }
  }
  return periods;
}

const baseFont = (extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({
  name: FONT,
  size: 10,
  ...extra,
});

function fill(argb: string): ExcelJS.Fill {
  return { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function formulaCell(sheet: ExcelJS.Worksheet, row: number, col: number, formula: string, result: number) {
  const cell = sheet.getCell(row, col);
  cell.value = { formula, result };
  return cell;
}

type LineMatrix = {
  line: MrrLine;
  /** Valeur par rôle et par indice de mois ; null = case vide (mois d'ouverture). */
  cells: Record<Role, (Dec | null)[]>;
};

function matrixOf(computation: ScenarioComputation, lines: MrrLine[]): LineMatrix[] {
  return lines.map((line) => {
    const rows = computation.lineRows.get(line.id) ?? [];
    const cells = {} as Record<Role, (Dec | null)[]>;
    for (const role of ROLES) cells[role] = [];
    rows.forEach((row, k) => {
      const first = k === 0;
      cells.Opening.push(first ? null : row.previousMrr);
      // Mouvements DAX (code projet × scénario), Reactivation repliée dans New (voir engine/codes.ts).
      const roles = billingRoles(row);
      cells.Churn.push(first ? null : roles.churn);
      cells.Downsell.push(first ? null : roles.downsell);
      cells.Upsell.push(first ? null : roles.upsell);
      cells.New.push(first ? null : roles.newMrr);
      cells.Closing.push(row.mrr);
    });
    return { line, cells };
  });
}

type PsLine = {
  client: string;
  projectCode: string | null;
  projectName: string | null;
  product: string | null;
  months: Dec[];
};

function psLines(ps: PsRow[], months: IsoMonth[]): PsLine[] {
  const index = new Map(months.map((m, i) => [m, i]));
  const map = new Map<string, PsLine>();
  for (const row of ps) {
    const key = [row.client, row.projectCode, row.product].map((v) => norm(v)).join("\u0000");
    let line = map.get(key);
    if (!line) {
      line = {
        client: row.client,
        projectCode: row.projectCode,
        projectName: row.projectName ?? null,
        product: row.product,
        months: months.map(() => ZERO),
      };
      map.set(key, line);
    }
    const i = index.get(row.month);
    if (i !== undefined) line.months[i] = line.months[i].plus(new D(row.amount));
  }
  return [...map.values()];
}

function sumDec(values: (Dec | null)[]): Dec {
  return values.reduce<Dec>((acc, v) => (v ? acc.plus(v) : acc), ZERO);
}

function writeScenarioSheet(
  book: Workbook,
  data: VersionData,
  scenario: Scenario,
  sheetName: string,
  tabColor?: string,
) {
  const months = monthRange(data.horizon.start, data.horizon.end);
  const lines = data.lines.filter((l) => l.scenarioId === scenario.id);
  const computation = computeScenario(lines, data.horizon, data.closingMonth, scenario.code);
  const matrix = matrixOf(computation, lines);
  const ps = psLines(
    data.ps.filter((p) => p.scenarioId === scenario.id),
    months,
  );
  const sheet = book.addWorksheet(sheetName, {
    properties: tabColor ? { tabColor: { argb: tabColor } } : undefined,
    views: [{ state: "frozen", xSplit: 8, ySplit: 1, zoomScale: 100, showGridLines: false }],
  });
  const col = (k: number) => FIRST_MONTH_COL + k;
  const lastMonthCol = col(months.length - 1);
  const periods = summaryPeriods(data);
  const fyCol = (p: number) => lastMonthCol + 2 + p;
  const monthIndex = new Map(months.map((m, i) => [m, i]));
  const n = lines.length;

  // En-têtes (ligne 1)
  sheet.getRow(1).height = 30.75;
  const headers: [number, string][] = [
    [4, "Project Code"],
    [5, "Project Name"],
    [6, "Revenue \nsub-category"],
    [7, "Billing frequency"],
    [8, "Start date"],
  ];
  for (let c = 1; c <= 8; c++) {
    const cell = sheet.getCell(1, c);
    cell.fill = fill(RED);
    cell.font = baseFont({ bold: true, color: { argb: WHITE } });
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  }
  for (const [c, text] of headers) sheet.getCell(1, c).value = text;
  months.forEach((month, k) => {
    const cell = sheet.getCell(1, col(k));
    const { year, month: m } = parts(`${month}-01`);
    cell.value = new Date(Date.UTC(year, m - 1, 1));
    cell.numFmt = "mmm-yy";
    cell.fill = fill(RED);
    cell.font = baseFont({ bold: true, color: { argb: WHITE } });
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });
  periods.forEach((period, p) => {
    const cell = sheet.getCell(1, fyCol(p));
    cell.value = period.label;
    cell.fill = fill(RED);
    cell.font = baseFont({ bold: true, color: { argb: WHITE } });
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });

  const section = (row: number, text: string) => {
    const cell = sheet.getCell(row, 1);
    cell.value = text;
    cell.font = baseFont({ bold: true, color: { argb: BLACK } });
  };
  const bar = (row: number, label: string, labelCol = 2) => {
    const last = periods.length ? fyCol(periods.length - 1) : lastMonthCol;
    for (let c = labelCol; c <= lastMonthCol; c++) {
      const cell = sheet.getCell(row, c);
      cell.fill = fill(BLACK);
      cell.font = baseFont({ bold: true, color: { argb: WHITE } });
    }
    for (let p = 0; p < periods.length; p++) {
      const cell = sheet.getCell(row, fyCol(p));
      cell.fill = fill(BLACK);
      cell.font = baseFont({ bold: true, color: { argb: WHITE } });
      cell.numFmt = MONEY;
    }
    void last;
    sheet.getCell(row, labelCol).value = label;
  };
  const moneyCell = (cell: ExcelJS.Cell, color = BLACK) => {
    cell.numFmt = MONEY;
    cell.fill = fill(GREEN);
    cell.font = baseFont({ color: { argb: color } });
    cell.border = BORDER;
  };
  const identityCells = (
    row: number,
    index: number,
    line: {
      client: string;
      projectCode: string | null;
      projectName: string | null | undefined;
      product: string | null;
      frequency?: string | null;
      startDate?: string | null;
    },
  ) => {
    const b = sheet.getCell(row, 2);
    b.value = index;
    b.font = baseFont({ color: { argb: BLACK } });
    b.border = BORDER;
    const c = sheet.getCell(row, 3);
    c.value = line.client;
    c.fill = fill(GREY);
    c.font = baseFont({ color: { argb: BLACK } });
    c.border = BORDER;
    const values: [number, string | Date | null][] = [
      [4, line.projectCode ? line.projectCode : null],
      [5, line.projectName ? line.projectName : null],
      [6, line.product ? line.product : null],
      [7, line.frequency ?? null],
      [
        8,
        line.startDate
          ? new Date(
              Date.UTC(
                Number(line.startDate.slice(0, 4)),
                Number(line.startDate.slice(5, 7)) - 1,
                Number(line.startDate.slice(8, 10)) || 1,
              ),
            )
          : null,
      ],
    ];
    for (const [cc, value] of values) {
      const cell = sheet.getCell(row, cc);
      cell.value = value;
      cell.fill = fill(YELLOW);
      cell.font = baseFont({ color: { argb: YELLOW_TEXT } });
      cell.border = BORDER;
      if (cc === 8) cell.numFmt = "dd/mm/yyyy";
    }
  };

  // Lignes de blocs
  section(3, "RECURRING REVENUE");
  const totalRow: Record<Role, number> = {
    Opening: 5,
    Churn: 6,
    Downsell: 7,
    Upsell: 8,
    New: 9,
    Closing: 10,
  };
  const header: Record<Role, number> = {} as Record<Role, number>;
  let cursor = 12;
  for (const role of ROLES) {
    header[role] = cursor;
    cursor += n + 2;
  }
  const detail = (role: Role, i: number) => header[role] + 1 + i;
  const range = (role: Role, c: number) =>
    `${colLetter(c)}${header[role] + 1}:${colLetter(c)}${header[role] + n}`;

  // Totaux de bloc (résultats calculés pour la lecture sans recalcul)
  const blockTotals = (role: Role) => months.map((_, k) => sumDec(matrix.map((m) => m.cells[role][k])));
  const totals = Object.fromEntries(ROLES.map((role) => [role, blockTotals(role)])) as Record<Role, Dec[]>;

  for (const role of ROLES) {
    const isClosing = role === "Closing";
    // Ligne de synthèse (5-10)
    bar(totalRow[role], ROLE_TITLES[role]);
    months.forEach((_, k) => {
      const c = col(k);
      let formula: string;
      let result: Dec;
      if (isClosing) {
        formula = `${colLetter(c)}5+${colLetter(c)}6+${colLetter(c)}7+${colLetter(c)}8+${colLetter(c)}9`;
        result = [...ROLES.slice(0, 5)].reduce<Dec>((acc, r) => acc.plus(totals[r][k]), ZERO);
        if (k === 0) result = totals.Closing[0];
      } else {
        formula = n ? `SUM(${range(role, c)})` : "0";
        result = totals[role][k];
      }
      const cell = formulaCell(sheet, totalRow[role], c, formula, num(result));
      cell.numFmt = MONEY;
    });
    // En-tête du bloc détaillé
    bar(header[role], ROLE_TITLES[role]);
    months.forEach((_, k) => {
      const c = col(k);
      const cell = formulaCell(
        sheet,
        header[role],
        c,
        n ? `SUM(${range(role, c)})` : "0",
        num(totals[role][k]),
      );
      cell.numFmt = MONEY;
    });
    // Lignes
    matrix.forEach((m, i) => {
      const row = detail(role, i);
      identityCells(row, i + 1, {
        client: m.line.client,
        projectCode: m.line.projectCode,
        projectName: m.line.projectName,
        product: m.line.product,
        frequency: m.line.frequency,
        startDate: m.line.startDate,
      });
      months.forEach((_, k) => {
        const c = col(k);
        const cell = sheet.getCell(row, c);
        const value = m.cells[role][k];
        if (role === "Opening") {
          if (k > 0) {
            cell.value = {
              formula: `${colLetter(c - 1)}${detail("Closing", i)}`,
              result: num(value ?? ZERO),
            };
          }
        } else if (role === "Closing") {
          if (k === 0) cell.value = num(value ?? ZERO);
          else {
            const parts = (["Opening", "Churn", "Downsell", "Upsell", "New"] as const).map(
              (r) => `${colLetter(c)}${detail(r, i)}`,
            );
            cell.value = { formula: parts.join("+"), result: num(value ?? ZERO) };
          }
        } else if (k > 0) {
          cell.value = num(value ?? ZERO);
        }
        moneyCell(cell, role === "Closing" || role === "Opening" ? BLACK : "FF0000FF");
      });
    });
  }

  // Colonnes FY des blocs
  const writeFy = (
    row: number,
    role: Role | "ps",
    values: Dec[],
    formulaRows?: { first: number; last: number },
  ) => {
    periods.forEach((period, p) => {
      const from = monthIndex.get(period.from);
      const to = monthIndex.get(period.to);
      if (from === undefined || to === undefined) return;
      const c = fyCol(p);
      let result: Dec;
      let formula: string;
      if (role === "Opening") {
        result = values[from];
        formula = `${colLetter(col(from))}${row}`;
      } else if (role === "Closing") {
        result = values[to];
        formula = `${colLetter(col(to))}${row}`;
      } else {
        result = values.slice(from, to + 1).reduce<Dec>((acc, v) => acc.plus(v), ZERO);
        formula = `SUM(${colLetter(col(from))}${row}:${colLetter(col(to))}${row})`;
      }
      void formulaRows;
      const cell = formulaCell(sheet, row, c, formula, num(result));
      cell.numFmt = MONEY;
    });
  };
  for (const role of ROLES) {
    writeFy(totalRow[role], role, role === "Closing" ? totals.Closing : totals[role].map((v) => v ?? ZERO));
    writeFy(header[role], role, totals[role]);
    matrix.forEach((m, i) => {
      const row = detail(role, i);
      writeFy(
        row,
        role,
        m.cells[role].map((v) => v ?? ZERO),
      );
      for (let p = 0; p < periods.length; p++) moneyCell(sheet.getCell(row, fyCol(p)));
    });
  }

  // NON RECURRING REVENUE
  const closingEnd = header.Closing + n;
  const nonRecurring = closingEnd + 2;
  section(nonRecurring, "NON RECURRING REVENUE");
  const psTotal = nonRecurring + 2;
  const psFirst = psTotal + 1;
  const psLast = psTotal + ps.length;
  bar(psTotal, "Total");
  const psTotals = months.map((_, k) => sumDec(ps.map((l) => l.months[k])));
  months.forEach((_, k) => {
    const c = col(k);
    const cell = formulaCell(
      sheet,
      psTotal,
      c,
      ps.length ? `SUM(${colLetter(c)}${psFirst}:${colLetter(c)}${psLast})` : "0",
      num(psTotals[k]),
    );
    cell.numFmt = MONEY;
  });
  writeFy(psTotal, "ps", psTotals);
  ps.forEach((line, i) => {
    const row = psFirst + i;
    identityCells(row, i + 1, {
      client: line.client,
      projectCode: line.projectCode,
      projectName: line.projectName,
      product: line.product,
    });
    months.forEach((_, k) => {
      const cell = sheet.getCell(row, col(k));
      cell.value = num(line.months[k]);
      moneyCell(cell, "FF0000FF");
    });
    writeFy(row, "ps", line.months);
    for (let p = 0; p < periods.length; p++) moneyCell(sheet.getCell(row, fyCol(p)));
  });

  // REVENUE BY CUSTOMER
  const customerKey = (name: string) => name.trim().toLowerCase();
  const customers = new Map<string, string>();
  for (const m of matrix) customers.set(customerKey(m.line.client), m.line.client);
  for (const l of ps) customers.set(customerKey(l.client), customers.get(customerKey(l.client)) ?? l.client);
  const names = [...customers.entries()].sort((a, b) => a[1].localeCompare(b[1], "fr"));
  const byCustomer = psLast + 3;
  section(byCustomer, "REVENUE BY CUSTOMER");
  const custTotal = byCustomer + 2;
  const custFirst = custTotal + 1;
  const custLast = custTotal + names.length;
  const licHeader = custLast + 2;
  const licFirst = licHeader + 1;
  const licLast = licHeader + names.length;
  const psHeader = licLast + 2;
  const psPartFirst = psHeader + 1;
  const psPartLast = psHeader + names.length;
  const licAmount = (key: string) =>
    months.map((_, k) =>
      sumDec(matrix.filter((m) => customerKey(m.line.client) === key).map((m) => m.cells.Closing[k])),
    );
  const psAmount = (key: string) =>
    months.map((_, k) => sumDec(ps.filter((l) => customerKey(l.client) === key).map((l) => l.months[k])));
  const lic = names.map(([key]) => licAmount(key));
  const psc = names.map(([key]) => psAmount(key));
  const sumColumn = (rows: Dec[][]) =>
    months.map((_, k) => rows.reduce<Dec>((acc, r) => acc.plus(r[k]), ZERO));
  const custAll = names.map((_, i) => months.map((__, k) => lic[i][k].plus(psc[i][k])));
  const totalLine = (
    row: number,
    label: string,
    labelCol: number,
    first: number,
    last: number,
    values: Dec[],
  ) => {
    bar(row, label, labelCol);
    months.forEach((_, k) => {
      const c = col(k);
      const cell = formulaCell(
        sheet,
        row,
        c,
        names.length ? `SUM(${colLetter(c)}${first}:${colLetter(c)}${last})` : "0",
        num(values[k]),
      );
      cell.numFmt = MONEY;
    });
    writeFy(row, "ps", values);
  };
  totalLine(custTotal, "Total", 2, custFirst, custLast, sumColumn(custAll));
  totalLine(licHeader, "Licensing", 3, licFirst, licLast, sumColumn(lic));
  totalLine(psHeader, "Professional services", 3, psPartFirst, psPartLast, sumColumn(psc));
  const closingRange = (c: number) => `${colLetter(c)}$${header.Closing + 1}:${colLetter(c)}$${closingEnd}`;
  const psRange = (c: number) => `${colLetter(c)}$${psFirst}:${colLetter(c)}$${psLast}`;
  names.forEach(([, display], i) => {
    const rowAll = custFirst + i;
    const rowLic = licFirst + i;
    const rowPs = psPartFirst + i;
    identityCells(rowAll, i + 1, { client: display, projectCode: null, projectName: null, product: null });
    for (const r of [rowAll]) for (let c = 4; c <= 8; c++) sheet.getCell(r, c).fill = fill(GREEN);
    for (const [row, values] of [
      [rowLic, lic[i]],
      [rowPs, psc[i]],
    ] as [number, Dec[]][]) {
      const label = sheet.getCell(row, 3);
      label.value = display;
      label.fill = fill(GREY);
      label.font = baseFont();
      label.border = BORDER;
      months.forEach((_, k) => {
        const c = col(k);
        const formula =
          row === rowLic
            ? n
              ? `SUMIF($C$${header.Closing + 1}:$C$${closingEnd},$C${row},${closingRange(c)})`
              : "0"
            : ps.length
              ? `SUMIF($C$${psFirst}:$C$${psLast},$C${row},${psRange(c)})`
              : "0";
        const cell = formulaCell(sheet, row, c, formula, num(values[k]));
        moneyCell(cell);
      });
      writeFy(row, "ps", values);
      for (let p = 0; p < periods.length; p++) moneyCell(sheet.getCell(row, fyCol(p)));
    }
    months.forEach((_, k) => {
      const c = col(k);
      const cell = formulaCell(
        sheet,
        rowAll,
        c,
        `${colLetter(c)}${rowLic}+${colLetter(c)}${rowPs}`,
        num(custAll[i][k]),
      );
      moneyCell(cell);
    });
    writeFy(rowAll, "ps", custAll[i]);
    for (let p = 0; p < periods.length; p++) moneyCell(sheet.getCell(rowAll, fyCol(p)));
  });

  // REVENUE BY SUB-CATEGORY
  const subs = new Map<string, string>();
  for (const m of matrix) subs.set(m.line.product.trim().toLowerCase(), m.line.product);
  for (const l of ps)
    if (l.product)
      subs.set(l.product.trim().toLowerCase(), subs.get(l.product.trim().toLowerCase()) ?? l.product);
  const subList = [...subs.entries()];
  const bySub = psPartLast + 3;
  section(bySub, "REVENUE BY SUB-CATEGORY");
  const subTotal = bySub + 2;
  const subFirst = subTotal + 1;
  const subLast = subTotal + subList.length;
  const subValues = subList.map(([key]) =>
    months.map((_, k) =>
      sumDec(
        matrix.filter((m) => m.line.product.trim().toLowerCase() === key).map((m) => m.cells.Closing[k]),
      ).plus(
        sumDec(ps.filter((l) => (l.product ?? "").trim().toLowerCase() === key).map((l) => l.months[k])),
      ),
    ),
  );
  bar(subTotal, "Total");
  const subSum = sumColumn(subValues);
  months.forEach((_, k) => {
    const c = col(k);
    const cell = formulaCell(
      sheet,
      subTotal,
      c,
      subList.length ? `SUM(${colLetter(c)}${subFirst}:${colLetter(c)}${subLast})` : "0",
      num(subSum[k]),
    );
    cell.numFmt = MONEY;
  });
  writeFy(subTotal, "ps", subSum);
  subList.forEach(([, display], i) => {
    const row = subFirst + i;
    identityCells(row, i + 1, { client: display, projectCode: null, projectName: null, product: null });
    for (let c = 4; c <= 8; c++) sheet.getCell(row, c).fill = fill(GREEN);
    // Le libellé de sous-catégorie est en colonne C, comme dans le classeur de référence.
    sheet.getCell(row, 3).value = display;
    months.forEach((_, k) => {
      const c = col(k);
      const licRange = n
        ? `SUMIF($F$${header.Closing + 1}:$F$${closingEnd},$C${row},${closingRange(c)})`
        : "0";
      const psPart = ps.length ? `+SUMIF($F$${psFirst}:$F$${psLast},$C${row},${psRange(c)})` : "";
      const cell = formulaCell(sheet, row, c, `${licRange}${psPart}`, num(subValues[i][k]));
      moneyCell(cell);
    });
    writeFy(row, "ps", subValues[i]);
    for (let p = 0; p < periods.length; p++) moneyCell(sheet.getCell(row, fyCol(p)));
  });

  // Largeurs (reprises du classeur de référence)
  const widths: Record<number, number> = { 1: 4.7, 2: 3.8, 3: 36.5, 4: 21, 5: 28.5, 6: 35, 7: 15.3, 8: 15 };
  for (const [c, w] of Object.entries(widths)) sheet.getColumn(Number(c)).width = w;
  for (let k = 0; k < months.length; k++) sheet.getColumn(col(k)).width = 14.7;
  sheet.getColumn(lastMonthCol + 1).width = 3.5;
  for (let p = 0; p < periods.length; p++) sheet.getColumn(fyCol(p)).width = 16;
  void totalRow;
  return computation;
}

/** Bloc Summary d'un scénario (valeurs en k€) : métriques par période. */
function writeSummary(book: Workbook, data: VersionData, sheetNames: Map<string, string>) {
  const sheet = book.addWorksheet("Summary", {
    views: [{ showGridLines: false, zoomScale: 100 }],
  });
  const periods = summaryPeriods(data);
  const meta = sheet.getCell(1, 2);
  meta.value = `MRR v${data.version.number} · clôture ${data.closingMonth}`;
  meta.font = baseFont({ italic: true, color: { argb: "FF7F7F7F" } });
  const KEUR = '#,##0\\k"€"';
  const valueCol = (p: number) => 4 + p * 2;
  data.scenarios.forEach((scenario, index) => {
    const lines = data.lines.filter((l) => l.scenarioId === scenario.id);
    const computation = computeScenario(lines, data.horizon, data.closingMonth, scenario.code);
    const billing = billingMonthly(computation);
    const psByMonth = new Map<IsoMonth, Dec>();
    for (const row of data.ps.filter((p) => p.scenarioId === scenario.id)) {
      psByMonth.set(row.month, (psByMonth.get(row.month) ?? ZERO).plus(new D(row.amount)));
    }
    const t = 2 + index * 18;
    const title = scenarioTitle(scenario, sheetNames.get(scenario.id) ?? scenario.label);
    for (let c = 2; c <= valueCol(Math.max(periods.length - 1, 0)) + 1; c++) {
      const cell = sheet.getCell(t, c);
      cell.fill = fill(RED);
      cell.font = baseFont({ bold: true, color: { argb: WHITE } });
    }
    const titleCell = sheet.getCell(t, 2);
    titleCell.value = title;
    titleCell.alignment = { horizontal: "left" };
    const k = (value: Dec) => Number(value.div(1000).toFixed(6));
    const metrics: {
      row: number;
      label: string;
      col: 2 | 3;
      bold: boolean;
      pick: (m: typeof computation.monthly) => Dec;
    }[] = [
      { row: t + 2, label: "Net MRR", col: 2, bold: true, pick: (m) => m[m.length - 1].closing },
      { row: t + 3, label: "Carry-over", col: 3, bold: false, pick: (m) => m[0].opening },
      {
        row: t + 4,
        label: "Churn",
        col: 3,
        bold: false,
        pick: (m) => m.reduce((a, b) => a.plus(billing.get(b.month)?.churn ?? ZERO), ZERO),
      },
      {
        row: t + 5,
        label: "Downsell",
        col: 3,
        bold: false,
        pick: (m) => m.reduce((a, b) => a.plus(billing.get(b.month)?.downsell ?? ZERO), ZERO),
      },
      {
        row: t + 6,
        label: "Upsell",
        col: 3,
        bold: false,
        pick: (m) => m.reduce((a, b) => a.plus(billing.get(b.month)?.upsell ?? ZERO), ZERO),
      },
      {
        row: t + 7,
        label: "New",
        col: 3,
        bold: false,
        pick: (m) => m.reduce((a, b) => a.plus(billing.get(b.month)?.newMrr ?? ZERO), ZERO),
      },
      {
        row: t + 9,
        label: "Revenue",
        col: 2,
        bold: true,
        pick: (m) => m.reduce((a, b) => a.plus(b.closing).plus(psByMonth.get(b.month) ?? ZERO), ZERO),
      },
      {
        row: t + 10,
        label: "Licensing",
        col: 3,
        bold: false,
        pick: (m) => m.reduce((a, b) => a.plus(b.closing), ZERO),
      },
      {
        row: t + 11,
        label: "Professional services",
        col: 3,
        bold: false,
        pick: (m) => m.reduce((a, b) => a.plus(psByMonth.get(b.month) ?? ZERO), ZERO),
      },
    ];
    periods.forEach((period, p) => {
      const head = sheet.getCell(t, valueCol(p));
      head.value = period.label;
      head.alignment = { horizontal: "center" };
      const months = computation.monthly.filter((m) => m.month >= period.from && m.month <= period.to);
      if (!months.length) return;
      for (const metric of metrics) {
        const value = k(metric.pick(months));
        const cell = sheet.getCell(metric.row, valueCol(p));
        cell.value = value;
        cell.numFmt = KEUR;
        cell.font = baseFont({ bold: metric.bold });
        cell.fill = fill(GREY);
        if (p > 0) {
          const prev = sheet.getCell(metric.row, valueCol(p - 1)).value;
          const growth = sheet.getCell(metric.row, valueCol(p) - 1);
          growth.value =
            typeof prev === "number" && prev !== 0 ? Number((value / prev - 1).toFixed(6)) : "NA";
          growth.numFmt = "0.0%";
          growth.font = baseFont({ bold: metric.bold, italic: true });
          growth.fill = fill(GREY);
        }
      }
    });
    for (const metric of metrics) {
      const cell = sheet.getCell(metric.row, metric.col);
      cell.value = metric.label;
      cell.font = baseFont({ bold: metric.bold });
      cell.fill = fill(GREY);
      if (metric.col === 2) sheet.getCell(metric.row, 3).fill = fill(GREY);
    }
  });
  sheet.getColumn(1).width = 12.5;
  sheet.getColumn(2).width = 4.2;
  sheet.getColumn(3).width = 38.8;
  for (let p = 0; p < periods.length; p++) {
    sheet.getColumn(valueCol(p)).width = 14;
    sheet.getColumn(valueCol(p) - 1).width = 8;
  }
}

/** Titre de bloc du Summary relu par la Base de facturation (« BOARD CASE: Forecast »). */
function scenarioTitle(scenario: Scenario, sheetName: string): string {
  const code = scenarioFor(sheetName);
  if (code === "BC" && normalizeScenarioLabel(sheetName) === "board forecast") return "BOARD CASE: Forecast";
  if (code === "MC" && normalizeScenarioLabel(sheetName) === "sales funnel")
    return "SALES CASE: Sales funnel";
  return sheetName || scenario.label;
}

/** Classeur au format « MRR final » de la Base de facturation (relu à l'identique par ses lecteurs). */
export async function exportMrr(data: VersionData): Promise<Workbook> {
  const book = await newWorkbook();
  book.title = `MRR v${data.version.number} — clôture ${data.closingMonth}`;
  book.description = `Opencell Finance · module MRR · version ${data.version.number} (${data.version.status})`;
  book.calcProperties.fullCalcOnLoad = true;
  const taken = new Set<string>(["summary"]);
  const sheetNames = new Map<string, string>();
  for (const scenario of data.scenarios) sheetNames.set(scenario.id, scenarioSheetName(scenario, taken));
  writeSummary(book, data, sheetNames);
  data.scenarios.forEach((scenario, index) => {
    writeScenarioSheet(
      book,
      data,
      scenario,
      sheetNames.get(scenario.id) as string,
      index === 0 ? "FF00B050" : undefined,
    );
  });
  return book;
}
