import "server-only";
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

/**
 * Export brut de tables du modèle Power BI (Fact_Revenue, Fact_Revenue_Monthly) : toutes les colonnes,
 * toutes les lignes. Liste blanche de tables : le nom DAX ne vient jamais de l'appelant.
 *
 * Execute Queries plafonne à 100 000 lignes / 1 000 000 de valeurs / 15 Mo par requête : une table trop
 * grosse est découpée par préfixe d'une colonne texte (Long code si elle existe). Le comptage ne suffit
 * pas à prévoir les 15 Mo (textes longs) : la colonne de découpage est donc toujours fournie, et toute
 * partition en erreur ou proche de 15 Mo est redécoupée. Le client pilote le découpage
 * (`plan` puis une requête `rows` par partition) pour rester sous `maxDuration`.
 */

export const EXPORT_TABLES = {
  fact_revenue: "Fact_Revenue",
  fact_revenue_monthly: "Fact_Revenue_Monthly",
} as const;

export type ExportTableKey = keyof typeof EXPORT_TABLES;

export const isExportTable = (value: unknown): value is ExportTableKey =>
  typeof value === "string" && Object.hasOwn(EXPORT_TABLES, value);

export type Execute = (query: string) => Promise<DaxRow[]>;

/** Périmètre d'une requête : toute la table, ou les lignes dont la colonne de partition commence par `value`. */
export type Partition =
  | { kind: "all" }
  | { kind: "prefix"; value: string }
  | { kind: "exact"; value: string };

export type ExportPlan = {
  columns: string[];
  rowCount: number;
  partitionColumn: string | null;
  partitions: Partition[];
};

const MAX_DEPTH = 8;
const PREFERRED_PARTITION_COLUMN = "long code";

const tableRef = (table: string) => `'${table}'`;
const columnRef = (table: string, column: string) => `${tableRef(table)}[${column.replaceAll("]", "]]")}]`;

function scopeQuery(table: string, column: string | null, partition: Partition): string {
  if (partition.kind === "all" || !column) return `EVALUATE ${tableRef(table)}`;
  const target = columnRef(table, column);
  return `EVALUATE FILTER(${tableRef(table)}, ${condition(target, partition)})`;
}

/** Condition d'une partition ; la valeur vide couvre aussi les cellules BLANK (jamais perdues). */
function condition(target: string, partition: Exclude<Partition, { kind: "all" }>): string {
  if (partition.kind === "prefix") {
    return `LEFT(${target}, ${partition.value.length}) = ${daxString(partition.value)}`;
  }
  return partition.value === ""
    ? `(ISBLANK(${target}) || ${target} = "")`
    : `${target} = ${daxString(partition.value)}`;
}

function prefixQuery(table: string, column: string, parent: Partition, length: number): string {
  const target = columnRef(table, column);
  const source =
    parent.kind === "prefix" ? `FILTER(${tableRef(table)}, ${condition(target, parent)})` : tableRef(table);
  return `EVALUATE DISTINCT(SELECTCOLUMNS(${source}, "p", LEFT(${target}, ${length})))`;
}

/** Colonne de partition : « Long code » si présente, sinon la première colonne texte. */
export function choosePartitionColumn(sample: DaxRow): string | null {
  const names = Object.keys(sample);
  const preferred = names.find((name) => name.toLowerCase() === PREFERRED_PARTITION_COLUMN);
  if (preferred) return preferred;
  return names.find((name) => typeof sample[name] === "string") ?? null;
}

const fits = (rows: number, columns: number) =>
  rows < EXECUTE_QUERIES_MAX_ROWS * 0.95 && rows * columns < EXECUTE_QUERIES_MAX_VALUES * 0.95;

async function distinctPrefixes(
  run: Execute,
  table: string,
  column: string,
  parent: Partition,
  length: number,
): Promise<Partition[]> {
  const rows = await run(prefixQuery(table, column, parent, length));
  const unique = [...new Set(rows.map((row) => String(row.p ?? "")))];
  // Un préfixe plus court que demandé est la valeur entière : requête exacte (jamais redécoupée).
  return unique.map((value) =>
    value.length < length ? { kind: "exact", value } : { kind: "prefix", value },
  );
}

/** Colonnes, effectif et partitions de la table. */
export async function planTableExport(run: Execute, key: ExportTableKey): Promise<ExportPlan> {
  const table = EXPORT_TABLES[key];
  const [sample] = await run(`EVALUATE TOPN(1, ${tableRef(table)})`);
  if (!sample) return { columns: [], rowCount: 0, partitionColumn: null, partitions: [] };
  const columns = Object.keys(sample);
  const [count] = await run(`EVALUATE ROW("n", COUNTROWS(${tableRef(table)}))`);
  const rowCount = Number(count?.n ?? 0);
  // Colonne fournie même pour une seule partition : sert au redécoupage si la réponse dépasse 15 Mo.
  const partitionColumn = choosePartitionColumn(sample);
  if (fits(rowCount, columns.length)) {
    return { columns, rowCount, partitionColumn, partitions: [{ kind: "all" }] };
  }
  if (!partitionColumn) {
    throw new Error(`${table} dépasse les limites Power BI et n'a aucune colonne texte pour la découper.`);
  }
  const partitions = await distinctPrefixes(run, table, partitionColumn, { kind: "all" }, 1);
  return { columns, rowCount, partitionColumn, partitions };
}

/** Lignes d'une partition, redécoupée par préfixe plus long si elle approche les limites Power BI. */
export async function fetchPartitionRows(
  run: Execute,
  key: ExportTableKey,
  columns: string[],
  partitionColumn: string | null,
  partition: Partition,
  depth = 0,
): Promise<DaxRow[]> {
  const table = EXPORT_TABLES[key];
  let failure: unknown = null;
  try {
    const rows = await run(scopeQuery(table, partitionColumn, partition));
    if (fits(rows.length, columns.length)) return rows;
  } catch (error) {
    // Droits, jeu introuvable, limite de débit : l'erreur claire remonte telle quelle, sans découpage.
    if (!shouldSplitAfter(error)) throw error;
    failure = error;
  }
  if (!partitionColumn || partition.kind === "exact" || depth >= MAX_DEPTH) {
    throw failure ?? new Error(`Une partition de ${table} dépasse les limites Power BI même découpée.`);
  }
  const length = partition.kind === "prefix" ? partition.value.length + 1 : 1;
  const children = await distinctPrefixes(run, table, partitionColumn, partition, length);
  const out: DaxRow[] = [];
  for (const child of children) {
    out.push(...(await fetchPartitionRows(run, key, columns, partitionColumn, child, depth + 1)));
  }
  return out;
}

/** Exécuteur DAX sur le jeu de données configuré ; reprises bornées pour toute la requête HTTP (300 s). */
export async function powerBiExecutor(config: PowerBiConfig): Promise<Execute> {
  const datasetId = await resolveDatasetId(config);
  const deadline = retryDeadline(POWERBI_RETRY_BUDGET_MS);
  return (query) => executeDax(config, query, datasetId, { deadline });
}
