import "server-only";
import { desc, eq, ne } from "drizzle-orm";
import {
  type FactRevenueData,
  type FactRevenueLine,
  type FactRevenueStats,
  invoiceLevelLines,
} from "@/lib/contracts/fact-revenue";
import { type IsoDate, toIsoDate } from "@/lib/core/dates";
import { toDecimal, ZERO } from "@/lib/core/money";
import { cleanText } from "@/lib/core/text";
import type { Db } from "@/lib/db";
import { factRevenueLine, factRevenueSnapshot } from "@/lib/db/schema";
import type { PowerBiConfig } from "@/lib/server/env";
import {
  type DaxRow,
  daxString,
  executeDax,
  POWERBI_RETRY_BUDGET_MS,
  resolveDatasetId,
  retryDeadline,
} from "./client";
import { fetchScope } from "./fact-forecast";
import { parseLooseNumber, parsePeriodMonth } from "./fact-forecast-parse";

const TABLE = "Fact_Revenue";

/** Colonne Power BI → champ de `FactRevenueLine`. */
const COLUMNS = {
  "Invoice ID": "invoiceId",
  "Invoice Line ID": "invoiceLineId",
  "End customer": "endCustomer",
  "Billable customer": "billableCustomer",
  "Short code": "shortCode",
  "Long code": "longCode",
  Project: "project",
  "Revenue category": "revenueCategory",
  "Revenue sub-category": "revenueSubCategory",
  "VAT rate": "vatRate",
  "Invoice date": "invoiceDate",
  "Accrual date": "accrualDate",
  "Period start date": "periodStartDate",
  "Period end date": "periodEndDate",
  "Due date": "dueDate",
  "Date paid": "datePaid",
  "Payment terms": "paymentTerms",
  "Payment status": "paymentStatus",
  "Base Amount Ex VAT": "baseAmountExVat",
  "Amount VAT": "amountVat",
  "Amount Inc VAT": "amountIncVat",
  Currency: "currency",
  "Deal status": "dealStatus",
  "Sales status": "salesStatus",
  Scenario: "scenario",
  Source: "source",
  Period: "period",
  TransType: "transType",
  MRR: "mrr",
  "Revenue MTD": "revenueMtd",
} as const satisfies Record<string, keyof FactRevenueLine>;

/** Colonnes sans lesquelles l'extraction n'a pas de sens. */
const REQUIRED = ["Source", "Long code"];

const DATE_FIELDS = new Set<keyof FactRevenueLine>([
  "invoiceDate",
  "accrualDate",
  "periodStartDate",
  "periodEndDate",
  "dueDate",
  "datePaid",
]);
const MONEY_FIELDS = new Set<keyof FactRevenueLine>(["baseAmountExVat", "amountVat", "amountIncVat"]);

/**
 * Données RÉELLES = lignes dont la source est Pennylane ou Legacy (pas de filtre sur TransType ni sur
 * Scenario : les autres sources de Fact_Revenue sont du prévisionnel ou des accruals).
 */
export const REAL_SOURCE = `LOWER(TRIM('${TABLE}'[Source])) IN { "pennylane", "legacy" }`;

const columnKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

type ResolvedColumn = { alias: string; actual: string };

/** Colonnes de COLUMNS réellement présentes dans le modèle (noms comparés sans casse ni ponctuation). */
export function resolveRealColumns(sample: DaxRow): { columns: ResolvedColumn[]; missing: string[] } {
  const present = new Map<string, string>();
  for (const name of Object.keys(sample)) present.set(columnKey(name), name);
  const columns: ResolvedColumn[] = [];
  const missing: string[] = [];
  for (const canonical of Object.keys(COLUMNS)) {
    const actual = present.get(columnKey(canonical));
    if (actual) columns.push({ alias: canonical, actual });
    else missing.push(canonical);
  }
  return { columns, missing };
}

export type PeriodKind = "date" | "number" | "text";

/** Type de la colonne Period, d'après une valeur renvoyée par Power BI (les dates arrivent en ISO). */
export function periodKindOf(sample: unknown): PeriodKind {
  if (typeof sample === "number") return "number";
  if (typeof sample === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(sample)) return "date";
  return "text";
}

function addMonthIso(year: number, month: number): [number, number] {
  return month === 12 ? [year + 1, 1] : [year, month + 1];
}

/** Filtre DAX sur un groupe de valeurs brutes de Period (`null` = Period vide). */
export function periodFilter(kind: PeriodKind, values: unknown[]): string {
  const col = `'${TABLE}'[Period]`;
  const parts: string[] = [];
  const concrete = values.filter(
    (v) => v !== null && v !== undefined && !(typeof v === "string" && v === ""),
  );
  const hasBlank = concrete.length !== values.length;
  if (concrete.length) {
    if (kind === "date") {
      const months = new Set<string>();
      for (const v of concrete) {
        const m = parsePeriodMonth(v).month;
        if (m) months.add(m);
      }
      for (const m of [...months].sort()) {
        const [y, mo] = m.split("-").map(Number);
        const [ny, nm] = addMonthIso(y, mo);
        parts.push(`(${col} >= DATE(${y}, ${mo}, 1) && ${col} < DATE(${ny}, ${nm}, 1))`);
      }
    } else if (kind === "number") {
      parts.push(`${col} IN { ${concrete.map((v) => Number(v)).join(", ")} }`);
    } else {
      parts.push(`${col} IN { ${concrete.map((v) => daxString(String(v))).join(", ")} }`);
    }
  }
  if (hasBlank) parts.push(kind === "text" ? `(ISBLANK(${col}) || ${col} = "")` : `ISBLANK(${col})`);
  return parts.length ? `(${parts.join(" || ")})` : "FALSE()";
}

/** Regroupe les valeurs distinctes de Period par année (illisibles et vides : groupes à part). */
export function groupPeriods(distinct: unknown[]): { label: string; values: unknown[] }[] {
  const groups = new Map<string, unknown[]>();
  for (const v of distinct) {
    const blank = v === null || v === undefined || v === "";
    const label = blank ? "sans période" : (parsePeriodMonth(v).month?.slice(0, 4) ?? "période illisible");
    groups.set(label, [...(groups.get(label) ?? []), v]);
  }
  return [...groups.entries()]
    .map(([label, values]) => ({ label, values }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export type ExtractionProgress = { done: number; total: number; label: string; rows: number };

export type RealExtraction = {
  datasetId: string;
  lines: FactRevenueLine[];
  hasMrrColumn: boolean;
  hasRevenueMtdColumn: boolean;
  warnings: string[];
  stats: FactRevenueStats;
};

/** Lignes et Σ MRR par Source × TransType × Scenario × mois (avant dédoublonnage). */
export function rawCellStats(lines: FactRevenueLine[]): FactRevenueStats["rawCells"] {
  const cells = new Map<
    string,
    FactRevenueStats["rawCells"][number] & { sum: ReturnType<typeof toDecimal> }
  >();
  for (const line of lines) {
    const key = [line.source, line.transType, line.scenario, line.periodMonth].join("\u0000");
    const cell = cells.get(key) ?? {
      source: line.source,
      transType: line.transType ?? null,
      scenario: line.scenario,
      month: line.periodMonth ?? null,
      rows: 0,
      mrr: "0.00",
      sum: ZERO,
    };
    cell.rows++;
    cell.sum = (cell.sum ?? ZERO).plus(toDecimal(line.mrr) ?? ZERO);
    cells.set(key, cell);
  }
  return [...cells.values()].map(({ sum, ...cell }) => ({ ...cell, mrr: (sum ?? ZERO).toFixed(2) }));
}

function toLine(row: DaxRow): FactRevenueLine & { periodError?: string; mrrError?: boolean } {
  const line = {} as Record<keyof FactRevenueLine, string | null>;
  for (const [column, field] of Object.entries(COLUMNS)) {
    const raw = row[column];
    if (field === "period" || field === "mrr" || field === "revenueMtd") continue;
    if (DATE_FIELDS.has(field)) {
      line[field] = toIsoDate(raw);
    } else if (MONEY_FIELDS.has(field)) {
      const value = toDecimal(raw);
      line[field] = value === null ? null : value.toFixed(2);
    } else if (field === "vatRate") {
      const value = toDecimal(raw);
      line[field] = value === null ? null : value.toDecimalPlaces(6).toString();
    } else {
      line[field] = cleanText(raw);
    }
  }
  const rawPeriod = row.Period;
  const period = parsePeriodMonth(rawPeriod);
  line.period = rawPeriod === null || rawPeriod === undefined ? null : String(rawPeriod);
  line.periodMonth = period.month;
  const mrr = parseLooseNumber(row.MRR);
  line.mrr = mrr === null ? null : mrr.toFixed(2);
  const revenueMtd = parseLooseNumber(row["Revenue MTD"]);
  line.revenueMtd = revenueMtd === null ? null : revenueMtd.toFixed(2);
  const mrrError = row.MRR !== null && row.MRR !== undefined && String(row.MRR).trim() !== "" && mrr === null;
  // Une ligne sans identifiant de facture (ex. Legacy) reste exploitable : le MRR ne dépend pas de l'ID.
  line.invoiceId ??= "";
  line.invoiceLineId ??= "";
  return { ...(line as unknown as FactRevenueLine), periodError: period.error, mrrError };
}

/**
 * Clé de doublon d'une ligne RÉELLE : la même ligne de facture, pour le même mois, avec le même MRR et
 * le même montant, n'est comptée qu'une fois quel que soit son `Scenario` (le modèle peut dupliquer les
 * lignes réelles par scénario). Deux périodes différentes d'une même ligne de facture ne sont JAMAIS des
 * doublons : une ligne annuelle est répétée sur douze `Period`, chacune avec son MRR mensuel.
 */
export function realRowKey(line: FactRevenueLine): string {
  return [
    line.invoiceId,
    line.invoiceLineId,
    line.periodMonth ?? line.period ?? "",
    line.longCode ?? "",
    line.revenueSubCategory ?? "",
    line.endCustomer ?? "",
    line.mrr ?? "",
    line.revenueMtd ?? "",
    line.baseAmountExVat ?? "",
  ].join("\u0000");
}

export function dedupeRealRows(lines: FactRevenueLine[]): { lines: FactRevenueLine[]; collapsed: number } {
  const seen = new Set<string>();
  const out: FactRevenueLine[] = [];
  for (const line of lines) {
    const key = realRowKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return { lines: out, collapsed: lines.length - out.length };
}

type Execute = (query: string) => Promise<DaxRow[]>;

/**
 * Extrait TOUTES les lignes réelles de Fact_Revenue, une par facture × ligne × `Period`.
 *
 * Le filtre porte sur `Period` (pas sur la date de facture) : une facture datée de l'année N dont les
 * périodes tombent en N+1 doit être complète, et des lignes sans date de facture ne doivent pas
 * disparaître. Les valeurs distinctes de Period sont regroupées par année ; chaque groupe est une requête,
 * redécoupée par préfixe de Long code si Power BI approche ses limites (100 000 lignes / 1 000 000 de
 * valeurs). Les groupes sont lus 3 par 3 ; `onProgress` est appelé à chaque groupe terminé.
 */
export async function extractRealFactRevenue(
  run: Execute,
  datasetId: string,
  onProgress?: (progress: ExtractionProgress) => void,
): Promise<RealExtraction> {
  const warnings: string[] = [];
  const [sample] = await run(`EVALUATE TOPN(1, '${TABLE}')`);
  if (!sample) {
    return {
      datasetId,
      lines: [],
      hasMrrColumn: false,
      hasRevenueMtdColumn: false,
      warnings: ["Fact_Revenue est vide."],
      stats: { rawCells: [], emptyMrr: 0, unreadableMrr: 0, unreadablePeriod: 0, collapsed: 0 },
    };
  }
  const { columns, missing } = resolveRealColumns(sample);
  const has = (name: string) => columns.some((c) => c.alias === name);
  for (const required of REQUIRED) {
    if (!has(required)) throw new Error(`Colonne « ${required} » introuvable dans Fact_Revenue.`);
  }
  const hasMrrColumn = has("MRR");
  if (!hasMrrColumn) {
    warnings.push(
      "La colonne MRR est absente de Fact_Revenue : aucun MRR réel ne peut être calculé (le MRR n'est jamais déduit des montants).",
    );
  }
  const hasRevenueMtdColumn = has("Revenue MTD");
  if (!hasRevenueMtdColumn) {
    warnings.push(
      "La colonne Revenue MTD est absente de Fact_Revenue : les Professional Services ne peuvent pas être calculés (jamais déduits de Base Amount Ex VAT).",
    );
  }
  if (!has("Period")) {
    warnings.push(
      "La colonne Period est absente de Fact_Revenue : le MRR ne peut pas être rattaché à un mois.",
    );
  }
  const absent = missing.filter(
    (c) => !REQUIRED.includes(c) && c !== "MRR" && c !== "Revenue MTD" && c !== "Period",
  );
  if (absent.length) warnings.push(`Colonnes facultatives absentes de Fact_Revenue : ${absent.join(", ")}.`);

  const actualPeriod = columns.find((c) => c.alias === "Period")?.actual;
  const base = `(${REAL_SOURCE})`;
  type Chunk = { label: string; filter: string };
  let chunks: Chunk[];
  if (actualPeriod) {
    const distinct = await run(
      `EVALUATE DISTINCT(SELECTCOLUMNS(FILTER('${TABLE}', ${REAL_SOURCE}), "p", '${TABLE}'[${actualPeriod}]))`,
    );
    const kind = periodKindOf(
      distinct.map((row) => row.p).find((v) => v !== null && v !== undefined && v !== ""),
    );
    const groups = groupPeriods(distinct.map((row) => row.p));
    chunks = groups.map((g) => ({ label: g.label, filter: `${base} && ${periodFilter(kind, g.values)}` }));
    // Garde-fou : lignes dont Period n'est pas dans la liste (apparues entre-temps).
    if (distinct.length === 0) chunks = [{ label: "toutes", filter: base }];
  } else {
    chunks = [{ label: "toutes", filter: base }];
  }

  const raw: DaxRow[][] = [];
  let done = 0;
  let rowsSoFar = 0;
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      const rows = await fetchScope(
        run,
        { base: chunk.filter, scenario: null, code: { kind: "all" } },
        columns,
      );
      raw.push(rows);
      done++;
      rowsSoFar += rows.length;
      onProgress?.({ done, total: chunks.length, label: chunk.label, rows: rowsSoFar });
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, worker));

  let unreadablePeriods = 0;
  let unreadableMrr = 0;
  let withoutMrr = 0;
  const examples = new Set<string>();
  const parsed: FactRevenueLine[] = [];
  for (const row of raw.flat()) {
    const { periodError, mrrError, ...line } = toLine(row);
    if (periodError) {
      unreadablePeriods++;
      if (examples.size < 3) examples.add(periodError);
    }
    if (mrrError) unreadableMrr++;
    if (line.mrr === null) withoutMrr++;
    parsed.push(line);
  }
  const rawCells = rawCellStats(parsed);
  const { lines, collapsed } = dedupeRealRows(parsed);
  if (collapsed) {
    warnings.push(
      `${collapsed} ligne(s) réelle(s) en double écartée(s) (même facture, ligne, période, code, MRR et montant, par exemple répétées par scénario).`,
    );
  }
  if (unreadablePeriods) {
    warnings.push(
      `${unreadablePeriods} ligne(s) avec une période illisible (ex. ${[...examples].join(" ; ")}) : elles n'entrent dans aucun mois de MRR.`,
    );
  }
  if (unreadableMrr) warnings.push(`${unreadableMrr} valeur(s) MRR illisible(s), traitées comme absentes.`);
  if (hasMrrColumn && withoutMrr > 0) {
    warnings.push(`${withoutMrr} ligne(s) sans valeur MRR (vide ou illisible) : comptées pour 0.`);
  }
  return {
    datasetId,
    lines,
    hasMrrColumn,
    hasRevenueMtdColumn,
    warnings,
    stats: { rawCells, emptyMrr: withoutMrr, unreadableMrr, unreadablePeriod: unreadablePeriods, collapsed },
  };
}

/** Extraction réelle depuis Power BI. */
export async function fetchFactRevenueInvoices(
  config: PowerBiConfig,
  onProgress?: (progress: ExtractionProgress) => void,
): Promise<RealExtraction> {
  const datasetId = await resolveDatasetId(config);
  // Reprises sur limite de débit bornées pour l'ensemble de l'extraction (route à 300 s).
  const deadline = retryDeadline(POWERBI_RETRY_BUDGET_MS);
  return extractRealFactRevenue(
    (query) => executeDax(config, query, datasetId, { deadline }),
    datasetId,
    onProgress,
  );
}

/** Enregistre une nouvelle extraction et supprime les précédentes. */
export async function storeFactRevenueSnapshot(
  db: Db,
  input: {
    datasetId: string;
    lines: FactRevenueLine[];
    actor: string;
    hasMrrColumn?: boolean;
    hasRevenueMtdColumn?: boolean;
    warnings?: string[];
    stats?: FactRevenueStats;
  },
) {
  const latest = input.lines.reduce<IsoDate | null>(
    (max, line) => (line.invoiceDate && (!max || line.invoiceDate > max) ? line.invoiceDate : max),
    null,
  );
  const hasMrrColumn =
    input.hasMrrColumn ?? input.lines.some((line) => line.mrr !== null && line.mrr !== undefined);
  const hasRevenueMtdColumn =
    input.hasRevenueMtdColumn ??
    input.lines.some((line) => line.revenueMtd !== null && line.revenueMtd !== undefined);
  return db.transaction(async (tx) => {
    const [snapshot] = await tx
      .insert(factRevenueSnapshot)
      .values({
        fetchedBy: input.actor,
        datasetId: input.datasetId,
        rowCount: input.lines.length,
        latestInvoiceDate: latest,
        hasMrrColumn,
        hasRevenueMtdColumn,
        warnings: input.warnings ?? [],
        stats: input.stats ?? null,
      })
      .returning();
    const seq = new Map<string, number>();
    const values = input.lines.map((line) => {
      const key = `${line.invoiceId}\u0000${line.invoiceLineId}`;
      const n = seq.get(key) ?? 0;
      seq.set(key, n + 1);
      return { ...line, snapshotId: snapshot.id, seq: n };
    });
    // 500 lignes × 33 colonnes : sous la limite de 32 767 paramètres d'une requête (PGlite local).
    for (let i = 0; i < values.length; i += 500) {
      await tx.insert(factRevenueLine).values(values.slice(i, i + 500));
    }
    await tx.delete(factRevenueSnapshot).where(ne(factRevenueSnapshot.id, snapshot.id));
    return snapshot;
  });
}

async function loadAllRows(db: Db): Promise<FactRevenueData> {
  const [snapshot] = await db
    .select()
    .from(factRevenueSnapshot)
    .orderBy(desc(factRevenueSnapshot.fetchedAt))
    .limit(1);
  if (!snapshot) return { snapshot: null, lines: [] };
  const rows = await db.select().from(factRevenueLine).where(eq(factRevenueLine.snapshotId, snapshot.id));
  const lines: FactRevenueLine[] = rows.map(({ snapshotId: _s, seq: _q, ...line }) => line);
  return {
    snapshot: {
      id: snapshot.id,
      fetchedAt: snapshot.fetchedAt.toISOString(),
      fetchedBy: snapshot.fetchedBy,
      datasetId: snapshot.datasetId,
      rowCount: snapshot.rowCount,
      latestInvoiceDate: snapshot.latestInvoiceDate,
      hasMrrColumn: snapshot.hasMrrColumn,
      hasRevenueMtdColumn: snapshot.hasRevenueMtdColumn,
      warnings: (snapshot.warnings ?? []) as string[],
      stats: (snapshot.stats ?? undefined) as FactRevenueStats | undefined,
    },
    lines,
  };
}

/** Métadonnées de la dernière extraction (sans les lignes) : date d'actualisation, auteur, volume. */
export async function loadFactRevenueSnapshotInfo(db: Db): Promise<{
  fetchedAt: string;
  fetchedBy: string;
  rowCount: number;
  latestInvoiceDate: string | null;
} | null> {
  const [snapshot] = await db
    .select({
      fetchedAt: factRevenueSnapshot.fetchedAt,
      fetchedBy: factRevenueSnapshot.fetchedBy,
      rowCount: factRevenueSnapshot.rowCount,
      latestInvoiceDate: factRevenueSnapshot.latestInvoiceDate,
    })
    .from(factRevenueSnapshot)
    .orderBy(desc(factRevenueSnapshot.fetchedAt))
    .limit(1);
  return snapshot ? { ...snapshot, fetchedAt: snapshot.fetchedAt.toISOString() } : null;
}

/**
 * Dernière extraction stockée, une ligne par FACTURE (facturation, FAE, retards) : les répétitions par
 * période sont repliées à la lecture (`invoiceLevelLines`). Vide si aucune extraction.
 */
export async function loadFactRevenue(db: Db): Promise<FactRevenueData> {
  const data = await loadAllRows(db);
  return { snapshot: data.snapshot, lines: invoiceLevelLines(data.lines) };
}

/**
 * Dernière extraction stockée, TOUTES les lignes (une par facture × ligne × période) : source du MRR
 * réel du module MRR (colonne `MRR` par `Period`).
 */
export async function loadFactRevenueRows(db: Db): Promise<FactRevenueData> {
  return loadAllRows(db);
}
