import { type IsoDate, parts } from "@/lib/core/dates";
import { aliasTable, type ScenarioAlias, scenarioFor } from "../scenarios";
import { clean, dimension, issue, label, missing, type ReaderIssue, readDate, readNumber } from "./common";
import { address, columnLetter, type GridValue, type SheetGrid } from "./grid";
import type { SheetDetails } from "./read-v2";
import {
  BLOCK_ROLES,
  type Dimension,
  MODE_VALUES,
  MODES,
  type MonthColumn,
  type Observation,
  type RawRow,
  type SheetControls,
} from "./types";

/**
 * Lecture du MRR au format de référence : v6 et MRR final du directeur
 * (port de `mrr_reader_v6.py`).
 *
 * Toute feuille dont la ligne 1 porte « Billing frequency » et « Start date » est
 * une feuille de scénario ; son code vient de la table des scénarios. Colonnes
 * repérées par leurs en-têtes ; six blocs détaillés rapprochés par n° de ligne ;
 * services par ligne ; la première colonne mensuelle est une colonne d'ouverture
 * (Opening et mouvements vides valent 0).
 */

const V6_HEADERS: Record<
  string,
  "projectCode" | "projectName" | "revenueSubcategory" | "billingMode" | "startDate"
> = {
  "project code": "projectCode",
  "project name": "projectName",
  "revenue sub category": "revenueSubcategory",
  "revenue subcategory": "revenueSubcategory",
  "billing frequency": "billingMode",
  "start date": "startDate",
};
const BLOCK_LABELS: Record<string, string> = {
  "opening mrr": "Opening",
  churn: "Churn",
  downsell: "Downsell",
  upsell: "Upsell",
  new: "New",
  "closing mrr": "Closing",
};
const SECTIONS: Record<string, string> = {
  "recurring revenue": "recurring",
  "non recurring revenue": "non_recurring",
  "revenue by customer": "by_customer",
  "revenue by sub category": "by_subcategory",
};
const MOVEMENT_ROLES = new Set(["Opening", "Churn", "Downsell", "Upsell", "New"]);

function isNumber(value: GridValue): value is number {
  return typeof value === "number";
}

/** Feuille de scénario du format de référence : « Billing frequency » et « Start date » en ligne 1. */
export function isScenarioSheet(sheet: SheetGrid): boolean {
  const labels = new Set<string>();
  for (let col = 1; col <= sheet.maxCol; col++) {
    const { value } = sheet.cell(1, col);
    if (value !== null) labels.add(label(value));
  }
  return labels.has("billing frequency") && labels.has("start date");
}

/** {feuille: code} des feuilles de scénario, plus les blocages (feuille inconnue, scénario en double). */
export function scenarioSheets(
  sheets: SheetGrid[],
  aliases?: readonly ScenarioAlias[],
): { found: Map<string, string>; issues: ReaderIssue[] } {
  let table: Map<string, string>;
  try {
    table = aliasTable(aliases);
  } catch (error) {
    return { found: new Map(), issues: [issue("SCENARIO_TABLE", (error as Error).message)] };
  }
  const found = new Map<string, string>();
  const issues: ReaderIssue[] = [];
  const owners = new Map<string, string>();
  for (const sheet of sheets) {
    if (!isScenarioSheet(sheet)) continue;
    const code = scenarioFor(sheet.name, table);
    if (code === null) {
      issues.push(
        issue(
          "UNKNOWN_SCENARIO_SHEET",
          `La feuille « ${sheet.name.trim()} » a la structure d'une feuille de scénario mais son nom n'est pas ` +
            "dans la table des scénarios : aucun scénario n'est affecté automatiquement. Renommer la feuille " +
            "ou compléter la table.",
          { sheet: sheet.name },
        ),
      );
    } else if (owners.has(code)) {
      issues.push(
        issue(
          "DUPLICATE_SCENARIO",
          `Les feuilles « ${owners.get(code)?.trim()} » et « ${sheet.name.trim()} » correspondent toutes deux ` +
            `au scénario ${code}.`,
          { sheet: sheet.name },
        ),
      );
    } else {
      owners.set(code, sheet.name);
      found.set(sheet.name, code);
    }
  }
  if (!found.size && !issues.length) {
    issues.push(issue("MISSING_SCENARIO", "Aucune feuille de scénario trouvée dans le MRR."));
  }
  return { found, issues };
}

type Columns = Partial<
  Record<"projectCode" | "projectName" | "revenueSubcategory" | "billingMode" | "startDate", number>
> & { endCustomer?: number; lineNumber?: number };

function headers(sheet: SheetGrid) {
  const columns: Columns = {};
  const months: MonthColumn[] = [];
  const issues: ReaderIssue[] = [];
  for (let col = 1; col <= sheet.maxCol; col++) {
    const { value } = sheet.cell(1, col);
    const key = label(value);
    if (key in V6_HEADERS) columns[V6_HEADERS[key]] = col;
    else if (value !== null && !key.startsWith("fy")) {
      const period = readDate(value);
      if (period !== null && parts(period).day === 1) months.push({ col, period, header: value });
    }
  }
  const names: Record<string, string> = {
    projectCode: "project_code",
    revenueSubcategory: "revenue_subcategory",
    billingMode: "billing_mode",
    startDate: "start_date",
  };
  for (const name of ["projectCode", "revenueSubcategory", "billingMode", "startDate"] as const) {
    if (columns[name] === undefined) {
      issues.push(
        issue("MISSING_COLUMN", `Colonne obligatoire absente : « ${names[name]} ».`, { sheet: sheet.name }),
      );
    }
  }
  if (columns.projectCode !== undefined) {
    columns.endCustomer = columns.projectCode - 1;
    columns.lineNumber = columns.projectCode - 2;
  }
  if (!months.length)
    issues.push(issue("NO_PERIODS", "Aucune colonne mensuelle trouvée.", { sheet: sheet.name }));
  return { columns, months, issues };
}

type Layout = {
  summary: Map<string, number>;
  blocks: Map<string, { header: number; rows: number[] }>;
  services: number[];
  servicesTotal: number | null;
  customers: Map<string, number>;
  customerParts: Map<string, Map<string, number>>;
};

/** Repère sections, synthèse, blocs détaillés, services et totaux par client. */
function layout(sheet: SheetGrid, columns: Required<Pick<Columns, "lineNumber" | "endCustomer">>): Layout {
  const numberCol = columns.lineNumber;
  const customerCol = columns.endCustomer;
  const result: Layout = {
    summary: new Map(),
    blocks: new Map(),
    services: [],
    servicesTotal: null,
    customers: new Map(),
    customerParts: new Map(),
  };
  let section: string | null = null;
  let part: string | null = null;
  for (let r = 2; r <= sheet.maxRow; r++) {
    const a = label(sheet.cell(r, 1).value);
    if (a in SECTIONS) {
      section = SECTIONS[a];
      part = null;
      continue;
    }
    const bValue = sheet.cell(r, numberCol).value;
    const b = typeof bValue === "string" ? label(bValue) : "";
    const customer = sheet.cell(r, customerCol).value;
    if (section === "recurring" && b in BLOCK_LABELS) {
      if (isNumber(sheet.cell(r + 1, numberCol).value)) {
        const detail: number[] = [];
        for (let rr = r + 1; rr <= sheet.maxRow; rr++) {
          if (!isNumber(sheet.cell(rr, numberCol).value)) break;
          detail.push(rr);
        }
        result.blocks.set(BLOCK_LABELS[b], { header: r, rows: detail });
      } else if (!result.summary.has(BLOCK_LABELS[b])) {
        result.summary.set(BLOCK_LABELS[b], r);
      }
    } else if (section === "non_recurring") {
      if (b === "total") result.servicesTotal = r;
      else if (!missing(customer)) result.services.push(r);
    } else if (section === "by_customer") {
      if (b === "total") {
        if (!result.customers.has("__total__")) result.customers.set("__total__", r);
      } else if (isNumber(bValue) && !missing(customer)) {
        result.customers.set(clean(customer), r);
      } else if (
        typeof customer === "string" &&
        ["licensing", "professional services"].includes(label(customer))
      ) {
        part = label(customer) === "licensing" ? "licensing" : "services";
      } else if (part && !missing(customer)) {
        const map = result.customerParts.get(part) ?? new Map<string, number>();
        map.set(clean(customer), r);
        result.customerParts.set(part, map);
      }
    }
  }
  return result;
}

/** Libellé retenu par sous-catégorie sans casse : le plus fréquent (« Saas » / « SaaS Hosting »). */
function canonicalSubcategories(sheet: SheetGrid, col: number, rows: number[]): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const value = sheet.cell(r, col).value;
    if (missing(value)) continue;
    const text = clean(value);
    const key = text.toLowerCase();
    const counter = counts.get(key) ?? new Map<string, number>();
    counter.set(text, (counter.get(text) ?? 0) + 1);
    counts.set(key, counter);
  }
  const result = new Map<string, string>();
  for (const [key, counter] of counts) {
    let best: string | null = null;
    let bestCount = -1;
    for (const [text, count] of counter) {
      if (count > bestCount) {
        best = text;
        bestCount = count;
      }
    }
    if (best !== null) result.set(key, best);
  }
  return result;
}

export function readV6Sheet(sheet: SheetGrid, scenario: string, fingerprint: string) {
  const { columns, months, issues } = headers(sheet);
  const empty = {
    records: [] as Observation[],
    rawRows: [] as RawRow[],
    details: null as SheetDetails | null,
    issues,
    controls: null as SheetControls | null,
  };
  if (issues.length) return empty;
  const cols = columns as Required<Columns>;
  const plan = layout(sheet, cols);
  const missingBlocks = BLOCK_ROLES.filter((role) => !plan.blocks.has(role));
  for (const role of missingBlocks) {
    issues.push(
      issue("EMPTY_OR_MISSING_BLOCK", `Bloc détaillé « ${role} » introuvable.`, { sheet: sheet.name }),
    );
  }
  if (missingBlocks.length) return empty;

  const allRows = [...[...plan.blocks.values()].flatMap((block) => block.rows), ...plan.services];
  const canonical = canonicalSubcategories(sheet, cols.revenueSubcategory, allRows);
  const firstMonth = months.reduce<IsoDate>(
    (min, m) => (m.period !== null && m.period < min ? m.period : min),
    months[0].period as IsoDate,
  );
  const records: Observation[] = [];
  const rawRows: RawRow[] = [];

  const value = (r: number, col: number): GridValue => dimension(sheet.cell(r, col).value);
  const identity = (r: number): [GridValue, GridValue, GridValue] => {
    const sub = value(r, cols.revenueSubcategory);
    return [
      value(r, cols.endCustomer),
      value(r, cols.projectCode),
      missing(sub) ? null : (canonical.get(String(sub).toLowerCase()) ?? sub),
    ];
  };
  const identityText = (id: [GridValue, GridValue, GridValue]) =>
    `(${id.map((v) => (v === null ? "None" : typeof v === "string" ? `'${v}'` : String(v))).join(", ")})`;

  // Rapprochement des six blocs par n° de ligne. Un n° attribué à plusieurs lignes ne bloque
  // pas : la clé devient « 54 », « 54#2 »… dans l'ordre du bloc, et l'identité reste contrôlée.
  const byNumber = new Map<string, Map<string, number>>();
  const duplicated = new Map<number, number[]>();
  for (const role of BLOCK_ROLES) byNumber.set(role, new Map());
  for (const [role, block] of plan.blocks) {
    const seen = new Map<number, number>();
    const lines = byNumber.get(role) ?? new Map<string, number>();
    byNumber.set(role, lines);
    for (const r of block.rows) {
      const number = Math.trunc(Number(sheet.cell(r, cols.lineNumber).value));
      const count = (seen.get(number) ?? 0) + 1;
      seen.set(number, count);
      lines.set(count === 1 ? String(number) : `${number}#${count}`, r);
      if (role === "Closing" && count > 1) {
        if (!duplicated.has(number)) {
          const first = block.rows.find(
            (x) => Math.trunc(Number(sheet.cell(x, cols.lineNumber).value)) === number,
          );
          duplicated.set(number, first === undefined ? [] : [first]);
        }
        duplicated.get(number)?.push(r);
      }
    }
  }
  for (const [number, rowsWithNumber] of duplicated) {
    const labels = rowsWithNumber
      .map(
        (r) =>
          `ligne ${r} (${value(r, cols.endCustomer)} / ${value(r, cols.projectCode)} / ${value(r, cols.revenueSubcategory)})`,
      )
      .join("; ");
    issues.push(
      issue(
        "DUPLICATE_LINE_NUMBER",
        `N° de ligne ${number} attribué à ${rowsWithNumber.length} lignes du MRR : ${labels}. Lignes rapprochées ` +
          "par ordre dans chaque bloc (identité contrôlée) ; corriger la numérotation dans le MRR.",
        { severity: "WARNING", sheet: sheet.name, row: rowsWithNumber[0] },
      ),
    );
  }
  const reference = byNumber.get("Closing") ?? new Map<string, number>();
  const referenceKeys = [...reference.keys()].sort().join("|");
  for (const [role, lines] of byNumber) {
    if ([...lines.keys()].sort().join("|") !== referenceKeys) {
      issues.push(
        issue("BLOCK_SIZE_MISMATCH", `Le bloc ${role} n'a pas les mêmes n° de ligne que Closing.`, {
          sheet: sheet.name,
        }),
      );
    }
    for (const [number, r] of lines) {
      const ref = reference.get(number);
      if (ref === undefined) continue;
      const mine = identity(r);
      const theirs = identity(ref);
      if (mine.some((v, i) => v !== theirs[i])) {
        issues.push(
          issue(
            "BLOCK_ALIGNMENT_MISMATCH",
            `Ligne n°${number} : le bloc ${role} (ligne ${r}) porte ${identityText(mine)}, le bloc Closing ` +
              `(ligne ${ref}) porte ${identityText(theirs)}. Action : harmoniser client, code et sous-catégorie ` +
              "entre les blocs, puis réimporter le MRR.",
            { sheet: sheet.name, row: r },
          ),
        );
      }
    }
  }
  const keys = new Map<string, number>();
  for (const r of reference.values()) {
    const [customer, code, sub] = identity(r);
    const key = JSON.stringify([
      String(customer).toLowerCase(),
      code,
      String(sub).toLowerCase(),
      value(r, cols.billingMode),
    ]);
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  for (const [key, count] of keys) {
    if (count > 1) {
      issues.push(
        issue(
          "DUPLICATE_DIMENSIONS",
          `Clé (client, code, sous-catégorie, fréquence) répétée : ${JSON.parse(key).join(" / ")}.`,
          { sheet: sheet.name },
        ),
      );
    }
  }

  const emit = (r: number, role: string, category: string, lineNumber: number | null, rowKey: string) => {
    const [customer, code, sub] = identity(r);
    const mode = value(r, cols.billingMode);
    const dims = {
      endCustomer: customer,
      dealStatus: null,
      projectCode: code,
      projectName: value(r, cols.projectName ?? 0),
      revenueSubcategory: sub,
      billingMode: missing(mode) ? null : (MODES[label(mode)] ?? mode),
      annualRenewalDate: null,
      billingStartDate: null,
    } satisfies Record<Dimension, GridValue>;
    const base = {
      sourceId: `${fingerprint}:${sheet.name}:${r}`,
      sourceSheet: sheet.name,
      sourceRow: r,
      scenario,
      revenueCategory: category,
      sourceBlock: role,
      dims,
      startDate: sheet.cell(r, cols.startDate).value,
      lineNumber,
      rowKey,
    };
    rawRows.push(base);
    for (const { col, period, header } of months) {
      const cell = sheet.cell(r, col);
      let amountRaw: GridValue = cell.error ?? cell.value;
      if (cell.formula && cell.value === null && cell.error === null) {
        issues.push(
          issue(
            "MISSING_FORMULA_CACHE",
            "Résultat Excel absent : recalculer et enregistrer le classeur dans Excel avant import.",
            { sheet: sheet.name, row: r, cell: address(r, col) },
          ),
        );
      }
      // Colonne d'ouverture : Opening et mouvements vides valent 0.
      if (amountRaw === null && period === firstMonth && MOVEMENT_ROLES.has(role)) amountRaw = 0;
      records.push({
        ...base,
        sourceCell: address(r, col),
        sourceColumn: columnLetter(col),
        sourceFormula: cell.formula,
        period,
        periodRaw: header,
        amountRaw,
        amount: readNumber(amountRaw),
      });
    }
  };

  for (const role of BLOCK_ROLES) {
    for (const [key, r] of byNumber.get(role) ?? []) {
      if (!plan.blocks.has(role)) continue;
      emit(r, role, "Licensing", Number(key.split("#")[0]), key);
    }
  }
  for (const r of plan.services)
    emit(r, "Professional Services", "Professional Services", null, `${sheet.name}:${r}`);

  const series = (r: number): Record<IsoDate, string> => {
    const out: Record<IsoDate, string> = {};
    for (const { col, period } of months) {
      if (period !== null) out[period] = readNumber(sheet.cell(r, col).value) ?? "0";
    }
    return out;
  };
  const summaryClosing = plan.summary.get("Closing");
  const customers: Record<string, Record<IsoDate, string>> = {};
  for (const [name, r] of plan.customers) if (name !== "__total__") customers[name] = series(r);
  const partSeries = (key: string) =>
    Object.fromEntries(
      [...(plan.customerParts.get(key) ?? new Map<string, number>())].map(([n, r]) => [n, series(r)]),
    );
  const controls: SheetControls = {
    summaryClosing: summaryClosing !== undefined ? series(summaryClosing) : null,
    servicesTotal: plan.servicesTotal !== null ? series(plan.servicesTotal) : null,
    customers,
    customerLicensing: partSeries("licensing"),
    customerServices: partSeries("services"),
    firstMonth,
  };
  const details: SheetDetails = { format: "v6", lines: reference.size, services: plan.services.length };
  return { records, rawRows, details, issues, controls };
}

/** Client, code, sous-catégorie et fréquence obligatoires ; dates de début lisibles. */
export function v6RequiredValues(rows: RawRow[]): ReaderIssue[] {
  const issues: ReaderIssue[] = [];
  const names: Record<string, string> = {
    endCustomer: "end_customer",
    projectCode: "project_code",
    revenueSubcategory: "revenue_subcategory",
    billingMode: "billing_mode",
  };
  for (const row of rows) {
    const context = { sheet: row.sourceSheet, row: row.sourceRow };
    const licensing = row.revenueCategory === "Licensing";
    const fields: Dimension[] = [
      "endCustomer",
      "projectCode",
      "revenueSubcategory",
      ...(licensing ? (["billingMode"] as const) : []),
    ];
    for (const field of fields) {
      if (missing(row.dims[field])) {
        issues.push(
          issue("MISSING_VALUE", `Valeur obligatoire absente : "${names[field]}".`, {
            field: names[field],
            ...context,
          }),
        );
      }
    }
    if (licensing && !missing(row.dims.billingMode) && !MODE_VALUES.has(String(row.dims.billingMode))) {
      issues.push(
        issue("UNKNOWN_BILLING_MODE", "Fréquence de facturation inconnue ; valeur conservée.", {
          field: "billing_mode",
          ...context,
        }),
      );
    }
    if (!missing(row.startDate) && readDate(row.startDate) === null) {
      issues.push(
        issue(
          "INVALID_DATE",
          "Start date invalide (formats acceptés : date Excel, AAAA-MM-JJ ou JJ/MM/AAAA).",
          {
            field: "start_date",
            ...context,
          },
        ),
      );
    }
  }
  return issues;
}
