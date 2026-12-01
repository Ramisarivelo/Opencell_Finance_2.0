import "server-only";
import { desc, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { factForecastLine, factForecastSnapshot } from "@/lib/db/schema";
import type { PowerBiConfig } from "@/lib/server/env";
import {
  type DaxRow,
  daxString,
  EXECUTE_QUERIES_MAX_ROWS,
  EXECUTE_QUERIES_MAX_VALUES,
  executeDax,
  POWERBI_RETRY_BUDGET_MS,
  resolveDatasetId,
  retryDeadline,
  shouldSplitAfter,
} from "./client";
import { type FactForecastLine, FORECAST_COLUMNS, toForecastLine } from "./fact-forecast-parse";

/**
 * Lignes PRÉVISIONNELLES de `Fact_Revenue` : toutes les lignes dont la Source n'est ni Pennylane ni
 * Legacy (les lignes réelles sont extraites à part par `fact-revenue.ts`). Extraction en deux temps :
 *
 * 1. découverte : valeurs distinctes de Source / TransType / Scenario avec leurs effectifs (sur toute
 *    la table), pour que l'utilisateur vérifie les vraies valeurs du modèle ;
 * 2. lignes prévisionnelles, une requête par Scenario, découpée par préfixe de Long code si Power BI
 *    approche ses limites (100 000 lignes / 1 000 000 de valeurs).
 */

const TABLE = "Fact_Revenue";
export const NOT_REAL = `NOT(LOWER(TRIM('${TABLE}'[Source])) IN { "pennylane", "legacy" })`;

export type DiscoveryRow = {
  source: string | null;
  transType: string | null;
  scenario: string | null;
  rows: number;
  /** Ligne réelle (Pennylane / Legacy) ou prévisionnelle. */
  real: boolean;
};

export type ForecastExtraction = {
  datasetId: string;
  lines: FactForecastLine[];
  hasMrrColumn: boolean;
  hasRevenueMtdColumn: boolean;
  discovery: DiscoveryRow[];
  warnings: string[];
};

export type Execute = (query: string) => Promise<DaxRow[]>;

const columnKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export const isRealSource = (source: string | null | undefined) =>
  ["pennylane", "legacy"].includes((source ?? "").trim().toLowerCase());

/** Requête de découverte (valeurs distinctes + effectifs). */
export function discoveryQuery(hasTransType: boolean): string {
  const cols = [
    `'${TABLE}'[Source]`,
    ...(hasTransType ? [`'${TABLE}'[TransType]`] : []),
    `'${TABLE}'[Scenario]`,
  ];
  return `EVALUATE SUMMARIZECOLUMNS(${cols.join(", ")}, "Rows", COUNTROWS('${TABLE}'))`;
}

export type Scope = {
  /** Filtre de base (par défaut : lignes non réelles). */
  base?: string;
  scenario: { value: string | null } | null;
  code: { kind: "all" } | { kind: "prefix"; value: string } | { kind: "exact"; value: string };
};

function scopeFilter(scope: Scope): string {
  const parts = [scope.base ?? NOT_REAL];
  if (scope.scenario) {
    parts.push(
      scope.scenario.value === null
        ? `ISBLANK('${TABLE}'[Scenario])`
        : `'${TABLE}'[Scenario] = ${daxString(scope.scenario.value)}`,
    );
  }
  if (scope.code.kind === "prefix") {
    parts.push(`LEFT('${TABLE}'[Long code], ${scope.code.value.length}) = ${daxString(scope.code.value)}`);
  } else if (scope.code.kind === "exact") {
    parts.push(`'${TABLE}'[Long code] = ${daxString(scope.code.value)}`);
  }
  return parts.join(" && ");
}

function rowsQuery(scope: Scope, columns: { alias: string; actual: string }[]): string {
  const select = columns.map((c) => `${daxString(c.alias)}, '${TABLE}'[${c.actual}]`).join(",\n  ");
  return `EVALUATE
SELECTCOLUMNS(
  FILTER('${TABLE}', ${scopeFilter(scope)}),
  ${select}
)`;
}

function prefixQuery(scope: Scope, length: number): string {
  return `EVALUATE DISTINCT(SELECTCOLUMNS(FILTER('${TABLE}', ${scopeFilter(scope)}), "p", LEFT('${TABLE}'[Long code], ${length})))`;
}

const MAX_DEPTH = 8;

/** Extrait un périmètre, en le découpant par préfixe de Long code si les limites Power BI sont proches. */
export async function fetchScope(
  run: Execute,
  scope: Scope,
  columns: { alias: string; actual: string }[],
  depth = 0,
): Promise<DaxRow[]> {
  let failure: unknown = null;
  try {
    const rows = await run(rowsQuery(scope, columns));
    // La taille brute de la réponse (limite de 15 Mo) est contrôlée par `executeDax`.
    if (
      rows.length < EXECUTE_QUERIES_MAX_ROWS * 0.95 &&
      rows.length * columns.length < EXECUTE_QUERIES_MAX_VALUES * 0.95
    ) {
      return rows;
    }
  } catch (error) {
    // Droits, jeu introuvable, limite de débit : l'erreur claire remonte telle quelle, sans découpage.
    if (!shouldSplitAfter(error)) throw error;
    failure = error;
  }
  if (scope.code.kind === "exact" || depth >= MAX_DEPTH) {
    throw failure ?? new Error("Un périmètre Fact_Revenue dépasse les limites Power BI même découpé.");
  }
  const length = scope.code.kind === "prefix" ? scope.code.value.length + 1 : 1;
  const prefixes = (await run(prefixQuery(scope, length))).map((row) => String(row.p ?? ""));
  const unique = [...new Set(prefixes)];
  const out: DaxRow[] = [];
  for (const p of unique) {
    // Un préfixe plus court que demandé est le code entier : requête exacte (jamais redécoupée).
    const code: Scope["code"] =
      p.length < length ? { kind: "exact", value: p } : { kind: "prefix", value: p };
    out.push(...(await fetchScope(run, { ...scope, code }, columns, depth + 1)));
  }
  return out;
}

/** Colonnes de Fact_Revenue présentes dans le modèle, associées à nos champs. */
export function resolveColumns(sample: DaxRow | undefined): { alias: string; actual: string }[] {
  const present = new Map<string, string>();
  for (const name of Object.keys(sample ?? {})) present.set(columnKey(name), name);
  const out: { alias: string; actual: string }[] = [];
  for (const key of Object.keys(FORECAST_COLUMNS)) {
    const actual = present.get(key);
    if (actual) out.push({ alias: actual, actual });
  }
  return out;
}

export async function extractFactForecast(run: Execute, datasetId: string): Promise<ForecastExtraction> {
  const warnings: string[] = [];
  const [sample] = await run(`EVALUATE TOPN(1, '${TABLE}')`);
  if (!sample) {
    return {
      datasetId,
      lines: [],
      hasMrrColumn: false,
      hasRevenueMtdColumn: false,
      discovery: [],
      warnings: ["Fact_Revenue est vide."],
    };
  }
  const columns = resolveColumns(sample);
  const has = (key: string) => columns.some((c) => columnKey(c.actual) === key);
  for (const required of ["source", "scenario", "longcode"]) {
    if (!has(required)) throw new Error(`Colonne « ${required} » introuvable dans Fact_Revenue.`);
  }
  for (const optional of [
    "mrr",
    "revenuemtd",
    "endcustomer",
    "revenuesubcategory",
    "revenuecategory",
    "period",
  ]) {
    if (!has(optional)) warnings.push(`Colonne facultative absente de Fact_Revenue : ${optional}.`);
  }
  const hasMrrColumn = has("mrr");
  const hasRevenueMtdColumn = has("revenuemtd");

  const raw = await run(discoveryQuery(has("transtype")));
  const discovery: DiscoveryRow[] = raw
    .map((row) => ({
      source: row.Source === null || row.Source === undefined ? null : String(row.Source),
      transType: row.TransType === null || row.TransType === undefined ? null : String(row.TransType),
      scenario: row.Scenario === null || row.Scenario === undefined ? null : String(row.Scenario),
      rows: Number(row.Rows ?? 0),
      real: isRealSource(row.Source as string | null),
    }))
    .sort((a, b) => b.rows - a.rows);
  const scenarios = [...new Set(discovery.filter((d) => !d.real).map((d) => d.scenario))];

  const rawRows: DaxRow[] = [];
  for (const scenario of scenarios) {
    rawRows.push(
      ...(await fetchScope(run, { scenario: { value: scenario }, code: { kind: "all" } }, columns)),
    );
  }
  let unreadablePeriods = 0;
  let unreadableMrr = 0;
  const examples = new Set<string>();
  const lines: FactForecastLine[] = [];
  for (const row of rawRows) {
    const { line, periodError, mrrError } = toForecastLine(row);
    if (isRealSource(line.source)) continue;
    if (periodError) {
      unreadablePeriods++;
      if (examples.size < 3) examples.add(periodError);
    }
    if (mrrError) unreadableMrr++;
    lines.push(line);
  }
  if (unreadablePeriods) {
    warnings.push(
      `${unreadablePeriods} ligne(s) avec une période illisible (ex. ${[...examples].join(" ; ")}) : elles utilisent les dates de période de service si elles existent, sinon sont ignorées.`,
    );
  }
  if (unreadableMrr) warnings.push(`${unreadableMrr} valeur(s) MRR illisible(s), traitées comme absentes.`);
  return { datasetId, lines, hasMrrColumn, hasRevenueMtdColumn, discovery, warnings };
}

/** Extraction réelle depuis Power BI. */
export async function fetchFactForecast(config: PowerBiConfig): Promise<ForecastExtraction> {
  const datasetId = await resolveDatasetId(config);
  // Reprises sur limite de débit bornées pour l'ensemble de l'extraction (route à 300 s).
  const deadline = retryDeadline(POWERBI_RETRY_BUDGET_MS);
  return extractFactForecast((query) => executeDax(config, query, datasetId, { deadline }), datasetId);
}

export type FactForecastData = {
  snapshot: {
    id: string;
    fetchedAt: string;
    fetchedBy: string;
    rowCount: number;
    hasMrrColumn: boolean;
    hasRevenueMtdColumn: boolean;
    discovery: DiscoveryRow[];
    warnings: string[];
  } | null;
  lines: FactForecastLine[];
};

/** Enregistre une nouvelle extraction prévisionnelle et supprime la précédente. */
export async function storeFactForecastSnapshot(
  db: Db,
  input: Omit<ForecastExtraction, "hasRevenueMtdColumn"> & { hasRevenueMtdColumn?: boolean; actor: string },
) {
  const hasRevenueMtdColumn =
    input.hasRevenueMtdColumn ??
    input.lines.some((line) => line.revenueMtd !== null && line.revenueMtd !== undefined);
  return db.transaction(async (tx) => {
    const [snapshot] = await tx
      .insert(factForecastSnapshot)
      .values({
        fetchedBy: input.actor,
        datasetId: input.datasetId,
        rowCount: input.lines.length,
        hasMrrColumn: input.hasMrrColumn,
        hasRevenueMtdColumn,
        discovery: input.discovery,
        warnings: input.warnings,
      })
      .returning();
    const values = input.lines.map((line, seq) => ({ ...line, snapshotId: snapshot.id, seq }));
    for (let i = 0; i < values.length; i += 1000) {
      await tx.insert(factForecastLine).values(values.slice(i, i + 1000));
    }
    await tx.delete(factForecastSnapshot).where(ne(factForecastSnapshot.id, snapshot.id));
    return snapshot;
  });
}

/** Dernière extraction prévisionnelle stockée (vide si aucune). */
export async function loadFactForecast(db: Db): Promise<FactForecastData> {
  const [snapshot] = await db
    .select()
    .from(factForecastSnapshot)
    .orderBy(desc(factForecastSnapshot.fetchedAt))
    .limit(1);
  if (!snapshot) return { snapshot: null, lines: [] };
  const rows = await db.select().from(factForecastLine).where(eq(factForecastLine.snapshotId, snapshot.id));
  const lines: FactForecastLine[] = rows
    .sort((a, b) => a.seq - b.seq)
    .map(({ snapshotId: _s, seq: _q, periodMonth, ...line }) => ({
      ...line,
      periodMonth: periodMonth as FactForecastLine["periodMonth"],
    }));
  return {
    snapshot: {
      id: snapshot.id,
      fetchedAt: snapshot.fetchedAt.toISOString(),
      fetchedBy: snapshot.fetchedBy,
      rowCount: snapshot.rowCount,
      hasMrrColumn: snapshot.hasMrrColumn,
      hasRevenueMtdColumn: snapshot.hasRevenueMtdColumn,
      discovery: (snapshot.discovery ?? []) as DiscoveryRow[],
      warnings: (snapshot.warnings ?? []) as string[],
    },
    lines,
  };
}
