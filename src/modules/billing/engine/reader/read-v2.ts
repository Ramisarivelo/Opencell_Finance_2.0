import { type IsoDate, makeDate, parts } from "@/lib/core/dates";
import {
  clean,
  comparable,
  dimension,
  issue,
  label,
  missing,
  type ReaderIssue,
  readDate,
  readNumber,
  repr,
} from "./common";
import { address, columnLetter, type GridValue, type SheetGrid } from "./grid";
import {
  BLOCK_ROLES,
  BLOCKS,
  DIMENSION_FIELD,
  DIMENSIONS,
  type Dimension,
  MODE_VALUES,
  MODES,
  type MonthColumn,
  type Observation,
  type RawRow,
} from "./types";

/**
 * Lecture de l'ancien format v2 (feuilles BaseCase / MidCase / WorstCase, six
 * blocs alignés par position) — port de `mrr_reader._read_sheet` et de ses contrôles.
 */

const ALIASES: Record<string, Dimension> = {
  "end customer": "endCustomer",
  client: "endCustomer",
  "deal status": "dealStatus",
  "project code": "projectCode",
  "project name": "projectName",
  "revenue sub category": "revenueSubcategory",
  "revenue subcategory": "revenueSubcategory",
  "billing mode": "billingMode",
  "annual renewal date": "annualRenewalDate",
  "billing start date": "billingStartDate",
  "date debut facturation": "billingStartDate",
  "date début facturation": "billingStartDate",
  "date de debut de facturation": "billingStartDate",
  "date de début de facturation": "billingStartDate",
};

const V2_SCENARIOS: Record<string, string> = { basecase: "BC", midcase: "MC", worstcase: "WC" };

/** Noms de feuilles exacts avec préfixe numérique facultatif (« 2608_BaseCase »). */
export function detectScenarios(sheetNames: Iterable<string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const name of sheetNames) {
    const compact = clean(name)
      .toLowerCase()
      .replace(/[\s_-]+/g, "");
    const match = /^(?:\d+)?(basecase|midcase|worstcase)$/.exec(compact);
    if (match) result.set(name, V2_SCENARIOS[match[1]]);
  }
  return result;
}

export function validateStructure(sheetNames: string[]): ReaderIssue[] {
  const scenarios = detectScenarios(sheetNames);
  const issues: ReaderIssue[] = [];
  for (const code of ["BC", "MC", "WC"]) {
    const sheets = [...scenarios].filter(([, value]) => value === code);
    if (!sheets.length) {
      issues.push(
        issue("MISSING_SCENARIO", `Feuille du scénario ${code} absente.`, {
          severity: code === "WC" ? "WARNING" : "ERROR",
        }),
      );
    } else if (sheets.length > 1) {
      issues.push(issue("DUPLICATE_SCENARIO", `Plusieurs feuilles correspondent au scénario ${code}.`));
    }
  }
  if (!sheetNames.some((name) => label(name) === "recap")) {
    issues.push(
      issue("MISSING_RECAP", "Feuille Recap absente ; les détails restent lisibles.", {
        severity: "WARNING",
      }),
    );
  }
  for (const name of sheetNames) {
    if (!scenarios.has(name) && label(name) !== "recap") {
      issues.push(
        issue("IGNORED_SHEET", "Feuille non reconnue comme scénario MRR, non importée.", {
          severity: "WARNING",
          sheet: name,
        }),
      );
    }
  }
  return issues;
}

/** Mois de clôture lu dans le préfixe AAMM des feuilles scénario (2608_BaseCase → 2026-08). */
export function closingMonthFromSheets(sheetNames: string[]): {
  month: IsoDate | null;
  issues: ReaderIssue[];
} {
  const months = new Set<IsoDate>();
  for (const name of detectScenarios(sheetNames).keys()) {
    const match = /^\s*(\d{2})(\d{2})[\s_-]/.exec(name);
    if (match && Number(match[2]) >= 1 && Number(match[2]) <= 12) {
      months.add(makeDate(2000 + Number(match[1]), Number(match[2]), 1));
    }
  }
  if (months.size === 1) return { month: [...months][0], issues: [] };
  if (months.size > 1) {
    return {
      month: null,
      issues: [
        issue(
          "CLOSING_MONTH_CONFLICT",
          "Les préfixes AAMM des feuilles scénario diffèrent : mois de clôture à préciser.",
          { severity: "WARNING" },
        ),
      ],
    };
  }
  return { month: null, issues: [] };
}

export type ColumnMappingEntry = {
  column: string;
  original: GridValue;
  normalized: string | null;
  role?: "empty" | "aggregate" | "month";
};

function headers(sheet: SheetGrid) {
  const dims = new Map<Dimension, number>();
  const months: MonthColumn[] = [];
  const mapping: ColumnMappingEntry[] = [];
  const issues: ReaderIssue[] = [];
  for (let col = 2; col <= sheet.maxCol; col++) {
    const { value } = sheet.cell(1, col);
    const key = label(value);
    const canonical: Dimension | null = col === 3 && missing(value) ? "endCustomer" : (ALIASES[key] ?? null);
    const entry: ColumnMappingEntry = {
      column: columnLetter(col),
      original: value,
      normalized: canonical ? DIMENSION_FIELD[canonical] : null,
    };
    if (canonical) {
      if (dims.has(canonical)) {
        issues.push(
          issue("DUPLICATE_COLUMN", `Colonne ambiguë : "${DIMENSION_FIELD[canonical]}".`, {
            sheet: sheet.name,
            cell: address(1, col),
          }),
        );
      } else dims.set(canonical, col);
    } else if (missing(value)) {
      entry.role = "empty";
    } else if (key.startsWith("fy")) {
      entry.role = "aggregate";
    } else {
      let period = readDate(value);
      if (period === null || parts(period).day !== 1) {
        issues.push(
          issue(
            "INVALID_PERIOD_HEADER",
            "En-tête non reconnu ou mois invalide : date au premier jour du mois attendue.",
            { sheet: sheet.name, cell: address(1, col) },
          ),
        );
        period = null;
      }
      months.push({ col, period, header: value });
      entry.normalized = "period";
      entry.role = "month";
    }
    mapping.push(entry);
  }
  for (const name of [
    "endCustomer",
    "projectCode",
    "revenueSubcategory",
    "billingMode",
    "annualRenewalDate",
  ] as const) {
    if (!dims.has(name)) {
      issues.push(
        issue("MISSING_COLUMN", `Colonne obligatoire absente : "${DIMENSION_FIELD[name]}".`, {
          sheet: sheet.name,
          field: DIMENSION_FIELD[name],
        }),
      );
    }
  }
  for (const name of ["dealStatus", "projectName"] as const) {
    if (!dims.has(name)) {
      issues.push(
        issue("MISSING_OPTIONAL_COLUMN", `Colonne descriptive absente : "${DIMENSION_FIELD[name]}".`, {
          severity: "WARNING",
          sheet: sheet.name,
          field: DIMENSION_FIELD[name],
        }),
      );
    }
  }
  const valid = months.map((m) => m.period).filter((p): p is IsoDate => p !== null);
  if (!valid.length) {
    issues.push(issue("NO_PERIODS", "Aucune colonne mensuelle valide trouvée.", { sheet: sheet.name }));
  }
  if (new Set(valid).size !== valid.length) {
    issues.push(
      issue("DUPLICATE_PERIOD", "Plusieurs colonnes représentent le même mois ; colonnes conservées.", {
        sheet: sheet.name,
      }),
    );
  }
  if (valid.some((p, i) => i > 0 && p < valid[i - 1])) {
    issues.push(
      issue("UNSORTED_PERIODS", "Colonnes mensuelles désordonnées ; observations triées en mémoire.", {
        severity: "WARNING",
        sheet: sheet.name,
      }),
    );
  }
  return { dims, months, mapping, issues };
}

export type SheetDetails = {
  format: "v2" | "v6";
  columnMapping?: ColumnMappingEntry[];
  detailRows?: Record<string, number>;
  lines?: number;
  services?: number;
};

/** Lit une feuille scénario v2 en conservant les lignes mal formées et la provenance des formules. */
export function readV2Sheet(sheet: SheetGrid, scenario: string, fingerprint: string) {
  const { dims, months, mapping, issues } = headers(sheet);
  const records: Observation[] = [];
  const rawRows: RawRow[] = [];
  const observed = new Map<string, number>();
  let current: string | null = null;
  let category: string | null = null;
  let formulaCount = 0;
  // Position de la ligne dans son bloc : clé d'alignement des six blocs (comme l'ancien moteur).
  const positionInBlock = new Map<string, number>();

  const titleScenario = detectScenarios([clean(sheet.cell(1, 1).value ?? "None")]);
  const titleCode = [...titleScenario.values()][0];
  if (titleCode && titleCode !== scenario) {
    issues.push(
      issue("SCENARIO_CONFLICT", "Le scénario du titre A1 diffère du nom de feuille.", {
        sheet: sheet.name,
        cell: "A1",
      }),
    );
  }

  for (let r = 2; r <= sheet.maxRow; r++) {
    let empty = true;
    for (let c = 1; c <= sheet.maxCol; c++) {
      const cell = sheet.cell(r, c);
      if (!missing(cell.value) || cell.error !== null || cell.formula !== null) {
        empty = false;
        break;
      }
    }
    if (empty) continue;
    const a = label(sheet.cell(r, 1).value);
    const b = label(sheet.cell(r, 2).value);
    if (a === "licensing" || a === "revenue") {
      category = a === "licensing" ? "Licensing" : null;
      current = null;
      continue;
    }
    if (b) {
      current = BLOCKS[b] ?? null;
      if (current) category = "Licensing";
      else if (b === "professional services") {
        current = "Professional Services";
        category = "Professional Services";
      } else if (b === "total" || b === "licensing") {
        current = null;
        category = null;
      } else {
        current = clean(sheet.cell(r, 2).value);
        issues.push(
          issue("UNKNOWN_BLOCK", "Titre de bloc/mouvement non reconnu ; détails conservés.", {
            sheet: sheet.name,
            row: r,
            cell: `B${r}`,
          }),
        );
      }
      continue;
    }
    // Les lignes de synthèse (Revenue, Total) ne sont jamais facturées deux fois.
    if (current === null) continue;

    const values = {} as Record<Dimension, GridValue>;
    for (const name of DIMENSIONS) {
      const col = dims.get(name);
      values[name] = col === undefined ? null : dimension(sheet.cell(r, col).value);
    }
    const mode = values.billingMode;
    if (!missing(mode)) values.billingMode = MODES[label(mode)] ?? mode;
    const position = (positionInBlock.get(current) ?? 0) + 1;
    positionInBlock.set(current, position);
    const base = {
      sourceId: `${fingerprint}:${sheet.name}:${r}`,
      sourceSheet: sheet.name,
      sourceRow: r,
      scenario,
      revenueCategory: category,
      sourceBlock: current,
      dims: values,
      startDate: null,
      lineNumber: position,
      rowKey: category === "Licensing" ? String(position) : `${sheet.name}:${r}`,
    };
    rawRows.push(base);
    for (const entry of mapping) {
      if (entry.role !== "empty") continue;
      const col = columnIndex(entry.column);
      if (!missing(sheet.cell(r, col).value)) {
        issues.push(
          issue(
            "UNMAPPED_COLUMN_DATA",
            "Valeur présente sous un en-tête vide ; conservée dans raw_data, non interprétée.",
            { sheet: sheet.name, row: r, cell: address(r, col) },
          ),
        );
      }
    }
    observed.set(current, (observed.get(current) ?? 0) + 1);
    for (const { col, period, header } of months) {
      const cell = sheet.cell(r, col);
      if (cell.formula) {
        formulaCount += 1;
        if (cell.value === null && cell.error === null) {
          issues.push(
            issue(
              "MISSING_FORMULA_CACHE",
              "Résultat Excel absent : recalculer et enregistrer le classeur dans Excel avant import.",
              { sheet: sheet.name, row: r, cell: address(r, col) },
            ),
          );
        }
      }
      if (cell.error !== null) {
        issues.push(
          issue("EXCEL_ERROR", "La cellule contient une erreur Excel.", {
            sheet: sheet.name,
            row: r,
            cell: address(r, col),
          }),
        );
      }
      const amountRaw = cell.error ?? cell.value;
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
  }
  for (const name of [...BLOCK_ROLES, "Professional Services"]) {
    if (!observed.get(name)) {
      issues.push(
        issue("EMPTY_OR_MISSING_BLOCK", `Bloc de détail absent ou vide : "${name}".`, { sheet: sheet.name }),
      );
    }
  }
  if (formulaCount) {
    issues.push(
      issue(
        "CACHED_FORMULAS",
        "Les formules sont lues via leurs résultats Excel enregistrés ; fraîcheur non certifiée et aucun recalcul effectué.",
        { severity: "WARNING", sheet: sheet.name },
      ),
    );
  }
  const details: SheetDetails = {
    format: "v2",
    columnMapping: mapping,
    detailRows: Object.fromEntries(observed),
  };
  return { records, rawRows, details, issues };
}

function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

const DEAL_STATUSES = new Set(["Backlog", "Closed", "Open"]);

/** Identifiants et valeurs énumérées, sans supprimer de ligne. */
export function validateRequiredValues(rows: RawRow[]): ReaderIssue[] {
  const issues: ReaderIssue[] = [];
  for (const row of rows) {
    const context = { sheet: row.sourceSheet, row: row.sourceRow };
    const licensing = row.revenueCategory === "Licensing";
    const required: Dimension[] = [
      "endCustomer",
      ...(licensing ? (["projectCode", "revenueSubcategory", "billingMode"] as const) : []),
    ];
    for (const field of required) {
      const value = row.dims[field];
      const name = DIMENSION_FIELD[field];
      if (missing(value)) {
        issues.push(
          issue("MISSING_VALUE", `Valeur obligatoire absente : "${name}".`, { field: name, ...context }),
        );
      } else if (
        field !== "billingMode" &&
        (typeof value !== "string" || ["-", "n/a", "na"].includes(clean(value).toLowerCase()))
      ) {
        issues.push(
          issue("INVALID_IDENTIFIER", `Identifiant ou libellé invalide : "${name}".`, {
            field: name,
            ...context,
          }),
        );
      }
    }
    if (licensing && !missing(row.dims.billingMode) && !MODE_VALUES.has(String(row.dims.billingMode))) {
      issues.push(
        issue("UNKNOWN_BILLING_MODE", "Périodicité inconnue ; valeur conservée.", {
          field: "billing_mode",
          ...context,
        }),
      );
    }
    if (![...BLOCK_ROLES, "Professional Services"].includes(row.sourceBlock)) {
      issues.push(issue("UNKNOWN_BLOCK", "Bloc/mouvement MRR inconnu ; ligne conservée.", context));
    }
    if (licensing && !DEAL_STATUSES.has(String(row.dims.dealStatus ?? ""))) {
      issues.push(
        issue("DEAL_STATUS", "Statut commercial absent ou non reconnu ; aucune exclusion appliquée.", {
          severity: "WARNING",
          field: "deal_status",
          ...context,
        }),
      );
    }
    if (licensing && missing(row.dims.projectName)) {
      issues.push(
        issue("MISSING_PROJECT_NAME", "Nom du projet absent ; code projet conservé.", {
          severity: "WARNING",
          field: "project_name",
          ...context,
        }),
      );
    }
  }
  return issues;
}

/** Dates de renouvellement et de début de facturation. */
export function validateDates(
  rows: { dims: Partial<Record<Dimension, GridValue>>; sourceSheet?: string; sourceRow?: number }[],
): ReaderIssue[] {
  const issues: ReaderIssue[] = [];
  for (const row of rows) {
    for (const field of ["annualRenewalDate", "billingStartDate"] as const) {
      const value = row.dims[field];
      if (!missing(value) && readDate(value) === null) {
        const name = field === "annualRenewalDate" ? "Date de renouvellement" : "Billing start date";
        issues.push(
          issue(
            "INVALID_DATE",
            `${name} invalide (formats acceptés : date Excel, AAAA-MM-JJ ou JJ/MM/AAAA).`,
            { sheet: row.sourceSheet ?? null, row: row.sourceRow ?? null, field: DIMENSION_FIELD[field] },
          ),
        );
      }
    }
    if (
      row.dims.billingMode === "Annual" &&
      missing(row.dims.annualRenewalDate) &&
      missing(row.dims.billingStartDate)
    ) {
      issues.push(
        issue("MISSING_RENEWAL_DATE", "Date de renouvellement absente pour une ligne Annual.", {
          sheet: row.sourceSheet ?? null,
          row: row.sourceRow ?? null,
          field: "annual_renewal_date",
        }),
      );
    }
  }
  return issues;
}

/** Clés répétées : lignes conservées, jamais fusionnées sans validation du contrat. */
export function duplicates(rows: RawRow[]): ReaderIssue[] {
  const issues: ReaderIssue[] = [];
  const checks: [(row: RawRow) => unknown[], string, "ERROR" | "WARNING"][] = [
    [
      (row) => [row.sourceSheet, row.sourceBlock, ...DIMENSIONS.map((d) => comparable(row.dims[d]))],
      "DUPLICATE_DIMENSIONS",
      "ERROR",
    ],
    [
      (row) => [
        row.sourceSheet,
        row.sourceBlock,
        comparable(row.dims.endCustomer),
        comparable(row.dims.projectCode),
        comparable(row.dims.revenueSubcategory),
      ],
      "AMBIGUOUS_BUSINESS_KEY",
      "WARNING",
    ],
  ];
  for (const [keyOf, code, severity] of checks) {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const key = JSON.stringify(keyOf(row));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const row of rows) {
      if ((counts.get(JSON.stringify(keyOf(row))) ?? 0) > 1) {
        issues.push(
          issue(code, "Clé répétée ; lignes conservées. Ne pas fusionner sans validation du contrat.", {
            severity,
            sheet: row.sourceSheet,
            row: row.sourceRow,
          }),
        );
      }
    }
  }
  return issues;
}

/** Contrôle la disposition auditée : un détail Opening ↔ un détail de chaque bloc, dans le même ordre. */
export function validateAlignment(rows: RawRow[]): ReaderIssue[] {
  const issues: ReaderIssue[] = [];
  const sheets = new Map<string, RawRow[]>();
  for (const row of rows) {
    const list = sheets.get(row.sourceSheet) ?? [];
    list.push(row);
    sheets.set(row.sourceSheet, list);
  }
  for (const [sheet, frame] of sheets) {
    const opening = frame.filter((row) => row.sourceBlock === "Opening");
    for (const block of BLOCK_ROLES.slice(1)) {
      const subset = frame.filter((row) => row.sourceBlock === block);
      if (subset.length !== opening.length) {
        issues.push(
          issue(
            "BLOCK_SIZE_MISMATCH",
            `Le bloc ${block} ne contient pas le même nombre de lignes que Opening.`,
            {
              sheet,
            },
          ),
        );
        continue;
      }
      for (let index = 0; index < opening.length; index++) {
        for (const field of DIMENSIONS) {
          const expected = opening[index].dims[field];
          const actual = subset[index].dims[field];
          const same =
            (missing(expected) && missing(actual)) ||
            (!missing(expected) && !missing(actual) && comparable(expected) === comparable(actual));
          if (same) continue;
          const sourceRow = subset[index].sourceRow;
          const openingRow = opening[index].sourceRow;
          issues.push(
            issue(
              "BLOCK_ALIGNMENT_MISMATCH",
              `Bloc ${block}, ligne ${sourceRow} : ${DIMENSION_FIELD[field]} = ${repr(actual)} ; ` +
                `Opening, ligne ${openingRow} : ${repr(expected)}. ` +
                "Action : vérifier le contrat et harmoniser ce champ dans les blocs correspondants, puis réimporter le MRR.",
              { sheet, row: sourceRow, field: DIMENSION_FIELD[field] },
            ),
          );
        }
      }
    }
  }
  return issues;
}
