import type {
  BillingSource,
  MrrSourceRecord,
  Recap,
  SourceBlock,
  SourceIssue,
} from "@/lib/contracts/billing-source";
import { addMonths, type IsoDate, type IsoMonth, monthOf, parts } from "@/lib/core/dates";
import { D, type Dec, dec, ZERO } from "@/lib/core/money";
import { readWorkbook } from "@/lib/excel/workbook";
import { DEFAULT_LABELS, orderedScenarios, type ScenarioAlias } from "../scenarios";
import { clean, groupIssues, issue, missing, type ReaderIssue, readDate, readNumber } from "./common";
import {
  customerRevenue,
  missingStartDates,
  probableDuplicates,
  rollforward,
  servicesTotal,
  summaryClosing,
  temporaryTransfers,
} from "./controls";
import { gridFromWorkbook, type SheetGrid, type WorkbookGrid } from "./grid";
import {
  closingMonthFromSheets,
  detectScenarios,
  duplicates,
  readV2Sheet,
  type SheetDetails,
  validateAlignment,
  validateDates,
  validateRequiredValues,
  validateStructure,
} from "./read-v2";
import { isScenarioSheet, readV6Sheet, scenarioSheets, v6RequiredValues } from "./read-v6";
import { closingMonthFromName, closingMonthFromSummary, readRecap } from "./recap";
import { BLOCK_ROLES, MOVEMENTS, type Observation, type RawRow, type SheetControls } from "./types";

/**
 * Lecture d'un MRR (port de `mrr_reader.load_mrr`) : format détecté par les
 * en-têtes (v6 « MRR final » ou ancien v2), contrôles, récapitulatif et mois de
 * clôture. Les formules sont lues via leurs résultats en cache (aucun recalcul).
 */

export type MrrReadResult = {
  source: BillingSource;
  /** Observations mensuelles, y compris invalides (période ou montant absent). */
  observations: Observation[];
  rawRows: RawRow[];
  controls: Record<string, SheetControls>;
  sheetDetails: Record<string, SheetDetails>;
  sheets: string[];
};

export type ReadOptions = {
  sourceName: string;
  sha256: string;
  /** Mois de clôture forcé (YYYY-MM ou YYYY-MM-DD). */
  closing?: string | null;
  aliases?: readonly ScenarioAlias[];
};

const SOURCE_BLOCKS = new Set<string>([...BLOCK_ROLES, "Professional Services"]);

/**
 * Montants mensuels contrôlés et signes inhabituels, sans reclassement. Une cellule vide vaut 0
 * (`amount` est alors renseigné ici, avec une alerte) ; un texte ou une erreur Excel reste bloquant.
 */
export function validateNumericFields(observations: Observation[]): ReaderIssue[] {
  const issues: ReaderIssue[] = [];
  for (const o of observations) {
    const context = { sheet: o.sourceSheet, row: o.sourceRow, field: "amount", cell: o.sourceCell };
    const number = readNumber(o.amountRaw);
    if (number === null) {
      if (missing(o.amountRaw)) {
        o.amount = "0";
        issues.push(
          issue("MISSING_AMOUNT", "Montant mensuel vide ; compté comme zéro.", {
            severity: "WARNING",
            ...context,
          }),
        );
      } else {
        issues.push(
          issue(
            "INVALID_AMOUNT",
            "Montant mensuel invalide (ni nombre ni cellule vide) ; non converti.",
            context,
          ),
        );
      }
      continue;
    }
    const value = new D(number);
    if (
      ((o.sourceBlock === "Churn" || o.sourceBlock === "Downsell") && value.gt(0)) ||
      ((o.sourceBlock === "Upsell" || o.sourceBlock === "New") && value.lt(0))
    ) {
      issues.push(
        issue("UNUSUAL_SIGN", "RULE_TO_VALIDATE : signe opposé au mouvement indiqué ; valeur conservée.", {
          severity: "WARNING",
          ...context,
        }),
      );
    } else if (o.sourceBlock === "Closing" && value.lt(0)) {
      issues.push(
        issue("NEGATIVE_CLOSING", "RULE_TO_VALIDATE : Closing négatif ; valeur conservée.", {
          severity: "WARNING",
          ...context,
        }),
      );
    }
  }
  return issues;
}

function fmtMonth(month: IsoMonth): string {
  return `${month.slice(5, 7)}/${month.slice(0, 4)}`;
}

/** Clôture du format de référence : Summary (Net MRR YTD = Closing MRR total), sinon nom du fichier. */
function closingMonthV6(
  recap: Recap,
  controls: Record<string, SheetControls>,
  observations: Observation[],
  sourceName: string,
  issues: ReaderIssue[],
): { month: IsoDate | null; source: string | null } {
  const totals: Record<string, Record<IsoDate, string>> = {};
  const movements: Record<string, Record<IsoDate, Record<string, string>>> = {};
  const licensing = observations.filter(
    (o) => o.revenueCategory === "Licensing" && o.period !== null && o.amount !== null,
  );
  for (const [code, sheet] of Object.entries(controls)) {
    if (sheet.summaryClosing) {
      totals[code] = Object.fromEntries(
        Object.entries(sheet.summaryClosing).map(([p, v]) => [`${monthOf(p)}-01`, v]),
      );
    } else if (observations.length) {
      const sums = new Map<IsoDate, Dec>();
      for (const o of licensing) {
        if (o.scenario !== code || o.sourceBlock !== "Closing") continue;
        sums.set(o.period as IsoDate, (sums.get(o.period as IsoDate) ?? ZERO).plus(dec(o.amount)));
      }
      totals[code] = Object.fromEntries([...sums].map(([p, v]) => [p, v.toString()]));
    }
    if (observations.length) {
      movements[code] = {};
      for (const role of MOVEMENTS) {
        const byMonth = new Map<IsoDate, Dec>();
        for (const o of licensing) {
          if (o.scenario !== code || o.sourceBlock !== role) continue;
          byMonth.set(o.period as IsoDate, (byMonth.get(o.period as IsoDate) ?? ZERO).plus(dec(o.amount)));
        }
        const running = new Map<number, Dec>();
        for (const period of [...byMonth.keys()].sort()) {
          const year = parts(period).year;
          running.set(year, (running.get(year) ?? ZERO).plus(byMonth.get(period) as Dec));
          const key = `${monthOf(period)}-01`;
          movements[code][key] ??= {};
          movements[code][key][role] = (running.get(year) as Dec).toString();
        }
      }
    }
  }
  const { candidates, issues: summaryIssues } = closingMonthFromSummary(recap, totals, movements);
  issues.push(...summaryIssues);
  const fromName = closingMonthFromName(sourceName);
  if (candidates.length) {
    const month = fromName && candidates.includes(fromName) ? fromName : candidates[candidates.length - 1];
    if (candidates.length > 1 && !(fromName && candidates.includes(fromName))) {
      issues.push(
        issue(
          "CLOSING_AMBIGUOUS",
          `Le Summary ne distingue pas les mois ${candidates.map((c) => fmtMonth(monthOf(c))).join(", ")} ` +
            `(Closing MRR et mouvements YTD identiques) : le dernier, ${fmtMonth(monthOf(month))}, est retenu. ` +
            "À corriger dans « Mois de clôture » si besoin.",
          { severity: "WARNING" },
        ),
      );
    }
    if (fromName !== null && fromName !== month) {
      issues.push(
        issue(
          "CLOSING_SOURCE_CONFLICT",
          `Le nom du fichier indique ${fmtMonth(monthOf(fromName))} mais le Summary (Net MRR YTD = Closing MRR ` +
            `total) indique ${fmtMonth(monthOf(month))} : ${fmtMonth(monthOf(month))} retenu.`,
          { severity: "WARNING" },
        ),
      );
    }
    return { month, source: "Summary" };
  }
  if (fromName !== null) {
    issues.push(
      issue(
        "CLOSING_FROM_FILENAME",
        `Mois de clôture ${fmtMonth(monthOf(fromName))} lu dans le nom du fichier : le Summary n'a pas permis ` +
          "de le confirmer. À vérifier.",
        { severity: "WARNING" },
      ),
    );
    return { month: fromName, source: "nom du fichier" };
  }
  return { month: null, source: null };
}

/** Contrôles de cohérence de la v6, en avertissement. */
function v6Controls(observations: Observation[], controls: Record<string, SheetControls>): ReaderIssue[] {
  const issues: ReaderIssue[] = [];
  for (const [scenario, sheet] of Object.entries(controls)) {
    const start = addMonths(monthOf(sheet.firstMonth), 1);
    const label = fmtMonth(start);
    const checks: [string, string, unknown[]][] = [
      [
        "ROLLFORWARD",
        `Opening + mouvements ≠ Closing (dès ${label})`,
        rollforward(observations, scenario, start),
      ],
      [
        "SUMMARY_CLOSING",
        `Somme des Closing détaillés ≠ synthèse Closing MRR (dès ${label})`,
        summaryClosing(observations, controls, scenario, start),
      ],
      [
        "SERVICES_TOTAL",
        "Lignes de services ≠ Total NON RECURRING REVENUE",
        servicesTotal(observations, controls, scenario),
      ],
      [
        "CUSTOMER_REVENUE",
        "REVENUE BY CUSTOMER ≠ licences + services",
        customerRevenue(observations, controls, scenario),
      ],
    ];
    for (const [code, text, gaps] of checks) {
      if (gaps.length) {
        issues.push(issue(code, `${scenario} : ${text} — ${gaps.length} écart(s).`, { severity: "WARNING" }));
      }
    }
  }
  // Un même constat de saisie n'est listé qu'une fois, avec les scénarios concernés.
  const found = new Map<
    string,
    { code: string; message: string; places: [string, string, number | null][] }
  >();
  for (const scenario of Object.keys(controls)) {
    const findings = [
      ...missingStartDates(observations, scenario).map((f) => ["MISSING_START_DATE", f] as const),
      ...probableDuplicates(observations, scenario).map((f) => ["PROBABLE_DUPLICATE", f] as const),
      ...temporaryTransfers(observations, scenario).map((f) => ["TEMPORARY_TRANSFER", f] as const),
    ];
    for (const [code, finding] of findings) {
      const key = JSON.stringify([code, finding.message]);
      const entry = found.get(key) ?? { code, message: finding.message, places: [] };
      entry.places.push([scenario, finding.sheet, finding.row]);
      found.set(key, entry);
    }
  }
  for (const { code, message, places } of found.values()) {
    const [, sheet, row] = places[0];
    issues.push(
      issue(code, `${message} [scénarios : ${places.map(([s]) => s).join(", ")}]`, {
        severity: "WARNING",
        sheet,
        row,
      }),
    );
  }
  return issues;
}

function text(value: unknown): string | null {
  return missing(value) ? null : typeof value === "string" ? value : String(value);
}

function toRecords(observations: Observation[]): MrrSourceRecord[] {
  const records: MrrSourceRecord[] = [];
  for (const o of observations) {
    if (o.period === null || o.amount === null || !SOURCE_BLOCKS.has(o.sourceBlock)) continue;
    records.push({
      scenario: o.scenario,
      endCustomer: text(o.dims.endCustomer) ?? "",
      projectCode: text(o.dims.projectCode),
      projectName: text(o.dims.projectName),
      revenueSubcategory: text(o.dims.revenueSubcategory),
      revenueCategory: o.revenueCategory,
      dealStatus: text(o.dims.dealStatus),
      billingMode: text(o.dims.billingMode),
      mrrVatPercent: null,
      annualRenewalDate: readDate(o.dims.annualRenewalDate),
      billingStartDate: readDate(o.dims.billingStartDate),
      startDate: readDate(o.startDate),
      period: o.period,
      sourceBlock: o.sourceBlock as SourceBlock,
      amount: o.amount,
      sourceSheet: o.sourceSheet,
      sourceRow: o.sourceRow,
      sourceId: o.sourceId,
      sourceCell: o.sourceCell,
      sourceColumn: o.sourceColumn,
      lineNumber: o.lineNumber ?? 0,
      rowKey: o.rowKey ?? `${o.sourceSheet}:${o.sourceRow}`,
    });
  }
  return records;
}

function normalizeClosing(value: string): IsoMonth {
  const match = /^(\d{4})-(\d{2})/.exec(value.trim());
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw new Error(`Mois de clôture illisible : ${value}.`);
  }
  return `${match[1]}-${match[2]}`;
}

/** Lit un classeur déjà chargé (grille) et renvoie la source de facturation et ses diagnostics. */
export function readMrrWorkbook(workbook: WorkbookGrid, options: ReadOptions): MrrReadResult {
  const issues: ReaderIssue[] = [];
  let observations: Observation[] = [];
  const rawRows: RawRow[] = [];
  const controls: Record<string, SheetControls> = {};
  const sheetDetails: Record<string, SheetDetails> = {};
  let recap: Recap = { available: false, scenarios: {}, sheet: null };
  const sheets = workbook.sheetNames.map((name) => workbook.sheet(name));
  const format: "v6" | "v2" = sheets.some(isScenarioSheet) ? "v6" : "v2";
  let closingMonth: IsoDate | null = null;
  let closingSource: string | null = null;
  if (options.closing) {
    closingMonth = `${normalizeClosing(options.closing)}-01`;
    closingSource = "forcé";
  }
  let labels: Record<string, string> = {};
  const fingerprint = options.sha256;

  if (format === "v6") {
    const { found, issues: scenarioIssues } = scenarioSheets(sheets, options.aliases);
    issues.push(...scenarioIssues);
    for (const [sheetName, scenario] of found) {
      const read = readV6Sheet(workbook.sheet(sheetName), scenario, fingerprint);
      observations.push(...read.records);
      rawRows.push(...read.rawRows);
      issues.push(...read.issues);
      if (read.details) sheetDetails[sheetName] = read.details;
      if (read.controls) controls[scenario] = read.controls;
      labels[scenario] = clean(sheetName);
    }
    const scenarioNames = sheets.filter(isScenarioSheet).map((sheet: SheetGrid) => sheet.name);
    recap = readRecap(workbook, { exclude: scenarioNames, aliases: options.aliases });
    for (const name of workbook.sheetNames) {
      if (!scenarioNames.includes(name) && name !== recap.sheet) {
        issues.push(
          issue("IGNORED_SHEET", "Feuille non reconnue comme scénario MRR ni comme Summary, non importée.", {
            severity: "WARNING",
            sheet: name,
          }),
        );
      }
    }
  } else {
    const scenarios = detectScenarios(workbook.sheetNames);
    issues.push(...validateStructure(workbook.sheetNames));
    if (closingMonth === null) {
      const fromSheets = closingMonthFromSheets(workbook.sheetNames);
      closingMonth = fromSheets.month;
      closingSource = fromSheets.month ? "feuilles" : null;
      issues.push(...fromSheets.issues);
    }
    for (const [sheetName, scenario] of scenarios) {
      const read = readV2Sheet(workbook.sheet(sheetName), scenario, fingerprint);
      observations.push(...read.records);
      rawRows.push(...read.rawRows);
      issues.push(...read.issues);
      sheetDetails[sheetName] = read.details;
    }
    labels = Object.fromEntries([...new Set(scenarios.values())].map((code) => [code, DEFAULT_LABELS[code]]));
    recap = readRecap(workbook, { exclude: scenarios.keys() });
  }

  if (format === "v2") {
    issues.push(...validateRequiredValues(rawRows));
    issues.push(...validateDates(rawRows));
    issues.push(...duplicates(rawRows));
    issues.push(...validateAlignment(rawRows));
  } else {
    issues.push(...v6RequiredValues(rawRows));
  }
  issues.push(...validateNumericFields(observations));

  if (format === "v6" && closingMonth === null) {
    const result = closingMonthV6(recap, controls, observations, options.sourceName, issues);
    closingMonth = result.month;
    closingSource = result.source;
  } else if (closingMonth === null) {
    closingMonth = closingMonthFromName(options.sourceName);
    closingSource = closingMonth ? "nom du fichier" : null;
  }
  if (closingMonth === null) {
    issues.push(
      issue(
        "CLOSING_UNKNOWN",
        "Mois de clôture introuvable (ni Summary, ni feuilles AAMM, ni date AAAAMMJJ dans le nom du fichier) : " +
          "le préciser avant la génération.",
        { severity: "WARNING" },
      ),
    );
  }
  if (observations.length) {
    if (format === "v6" && !issues.some((i) => i.severity === "ERROR"))
      issues.push(...v6Controls(observations, controls));
    observations = [...observations].sort((a, b) => {
      if (a.scenario !== b.scenario) return a.scenario < b.scenario ? -1 : 1;
      if (a.sourceRow !== b.sourceRow) return a.sourceRow - b.sourceRow;
      if (a.period !== b.period) {
        if (a.period === null) return 1;
        if (b.period === null) return -1;
        return a.period < b.period ? -1 : 1;
      }
      return a.sourceColumn < b.sourceColumn ? -1 : a.sourceColumn > b.sourceColumn ? 1 : 0;
    });
  }
  if (!rawRows.length) issues.push(issue("NO_DATA", "Aucune ligne de détail MRR exploitable trouvée."));

  const grouped = groupIssues(issues);
  const errors: SourceIssue[] = grouped.filter((i) => i.severity === "ERROR");
  const warnings: SourceIssue[] = grouped.filter((i) => i.severity === "WARNING");
  const scenarios = orderedScenarios(observations.map((o) => o.scenario));
  const lineCounts: Record<string, number> = {};
  for (const row of rawRows) {
    if (row.sourceBlock === "Closing") lineCounts[row.scenario] = (lineCounts[row.scenario] ?? 0) + 1;
  }
  const records = toRecords(observations);
  return {
    source: {
      records,
      errors,
      warnings,
      metadata: {
        format,
        valid: errors.length === 0,
        sourceName: options.sourceName,
        sourceSha256: options.sha256,
        sourceVersionId: null,
        scenarios,
        scenarioLabels: Object.fromEntries(
          orderedScenarios(Object.keys(labels)).map((code) => [code, labels[code]]),
        ),
        closingMonth: closingMonth ? monthOf(closingMonth) : null,
        closingSource,
        lineCounts,
      },
      recap,
    },
    observations,
    rawRows,
    controls,
    sheetDetails,
    sheets: workbook.sheetNames,
  };
}

/** Empreinte SHA-256 hexadécimale (navigateur et Node). */
export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function failed(name: string, sha: string, code: string, message: string): MrrReadResult {
  const errors = [issue(code, message)];
  return {
    source: {
      records: [],
      errors,
      warnings: [],
      metadata: {
        format: "v2",
        valid: false,
        sourceName: name,
        sourceSha256: sha,
        sourceVersionId: null,
        scenarios: [],
        scenarioLabels: {},
        closingMonth: null,
        closingSource: null,
        lineCounts: {},
      },
      recap: { available: false, scenarios: {}, sheet: null },
    },
    observations: [],
    rawRows: [],
    controls: {},
    sheetDetails: {},
    sheets: [],
  };
}

export const MAX_MRR_BYTES = 30 * 1024 * 1024;

/**
 * Lit un fichier MRR .xlsx / .xlsm (navigateur ou Node). Les anomalies de format
 * deviennent des erreurs bloquantes, jamais des exceptions non expliquées.
 */
export async function readMrrFile(
  buffer: ArrayBuffer,
  sourceName: string,
  options: Omit<ReadOptions, "sourceName" | "sha256"> = {},
): Promise<MrrReadResult> {
  const lower = sourceName.toLowerCase();
  if (!lower.endsWith(".xlsx") && !lower.endsWith(".xlsm")) {
    return failed(
      sourceName,
      "",
      "INVALID_EXTENSION",
      "Format non pris en charge : un fichier .xlsx est attendu.",
    );
  }
  if (!buffer.byteLength || buffer.byteLength > MAX_MRR_BYTES) {
    return failed(sourceName, "", "FILE_UNREADABLE", "Le fichier est vide ou dépasse la limite de 30 Mo.");
  }
  const sha = await sha256Hex(buffer);
  let workbook: Awaited<ReturnType<typeof readWorkbook>>;
  try {
    workbook = await readWorkbook(buffer);
  } catch {
    return failed(sourceName, sha, "INVALID_WORKBOOK", "Classeur XLSX illisible, endommagé ou chiffré.");
  }
  return readMrrWorkbook(gridFromWorkbook(workbook), { ...options, sourceName, sha256: sha });
}
