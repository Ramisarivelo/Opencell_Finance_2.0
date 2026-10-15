import "server-only";
import { desc, eq, ne } from "drizzle-orm";
import type { FactRevenueData, FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { type IsoDate, toIsoDate } from "@/lib/core/dates";
import { toDecimal } from "@/lib/core/money";
import { cleanText } from "@/lib/core/text";
import type { Db } from "@/lib/db";
import { factRevenueLine, factRevenueSnapshot } from "@/lib/db/schema";
import type { PowerBiConfig } from "@/lib/server/env";
import { EXECUTE_QUERIES_MAX_VALUES, executeDax, resolveDatasetId } from "./client";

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
} as const satisfies Record<string, keyof FactRevenueLine>;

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
 * Données RÉELLES = lignes dont la source est Pennylane ou Legacy (pas de filtre sur TransType :
 * les autres sources de Fact_Revenue sont du prévisionnel ou des accruals).
 */
const REAL_SOURCE = `LOWER(TRIM('${TABLE}'[Source])) IN { "pennylane", "legacy" }`;

function selectColumns(): string {
  return Object.keys(COLUMNS)
    .map((column) => `"${column}", '${TABLE}'[${column}]`)
    .join(",\n    ");
}

function rangeQuery(from: IsoDate, to: IsoDate): string {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return `EVALUATE
SELECTCOLUMNS(
  FILTER('${TABLE}',
    ${REAL_SOURCE} &&
    '${TABLE}'[Invoice date] >= DATE(${fy}, ${fm}, ${fd}) &&
    '${TABLE}'[Invoice date] < DATE(${ty}, ${tm}, ${td})),
    ${selectColumns()}
)`;
}

const BOUNDS_QUERY = `EVALUATE ROW(
  "first", CALCULATE(MIN('${TABLE}'[Invoice date]), FILTER('${TABLE}', ${REAL_SOURCE})),
  "last", CALCULATE(MAX('${TABLE}'[Invoice date]), FILTER('${TABLE}', ${REAL_SOURCE})))`;

function toLine(row: Record<string, unknown>): FactRevenueLine {
  const line = {} as Record<keyof FactRevenueLine, string | null>;
  for (const [column, field] of Object.entries(COLUMNS)) {
    const raw = row[column];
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
  if (!line.invoiceId) throw new Error("Ligne Fact_Revenue sans Invoice ID.");
  line.invoiceLineId ??= "";
  return line as FactRevenueLine;
}

function addMonthsIso(date: IsoDate, months: number): IsoDate {
  const [y, m] = date.split("-").map(Number);
  const index = y * 12 + (m - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

/** Extrait une plage, en la découpant si Power BI refuse ou approche la limite de valeurs. */
async function fetchRange(
  config: PowerBiConfig,
  datasetId: string,
  from: IsoDate,
  to: IsoDate,
  months: number,
): Promise<Record<string, unknown>[]> {
  const columns = Object.keys(COLUMNS).length;
  try {
    const rows = await executeDax(config, rangeQuery(from, to), datasetId);
    if (rows.length * columns < EXECUTE_QUERIES_MAX_VALUES * 0.95 || months <= 1) return rows;
  } catch (error) {
    if (months <= 1) throw error;
  }
  const half = Math.max(1, Math.floor(months / 2));
  const middle = addMonthsIso(from, half);
  return [
    ...(await fetchRange(config, datasetId, from, middle, half)),
    ...(await fetchRange(config, datasetId, middle, to, months - half)),
  ];
}

/**
 * Lignes de factures réelles de Fact_Revenue.
 *
 * Comme l'ancien pipeline d'analyse : si le modèle porte plusieurs scénarios,
 * seul « Base case » est conservé (les factures y sont dupliquées par scénario),
 * et une ligne répétée à l'identique (facture, ligne, montant) n'est gardée qu'une fois.
 */
export async function fetchFactRevenueInvoices(
  config: PowerBiConfig,
): Promise<{ datasetId: string; lines: FactRevenueLine[] }> {
  const datasetId = await resolveDatasetId(config);
  const [bounds] = await executeDax(config, BOUNDS_QUERY, datasetId);
  const first = toIsoDate(bounds?.first);
  const last = toIsoDate(bounds?.last);
  if (!first || !last) return { datasetId, lines: [] };

  const rows: Record<string, unknown>[] = [];
  const firstYear = Number(first.slice(0, 4));
  const lastYear = Number(last.slice(0, 4));
  for (let year = firstYear; year <= lastYear; year++) {
    rows.push(...(await fetchRange(config, datasetId, `${year}-01-01`, `${year + 1}-01-01`, 12)));
  }

  let lines = rows.map(toLine);
  const scenarios = new Set(lines.map((line) => line.scenario).filter(Boolean));
  if (scenarios.has("Base case")) lines = lines.filter((line) => line.scenario === "Base case");

  const seen = new Set<string>();
  lines = lines.filter((line) => {
    const key = `${line.invoiceId}\u0000${line.invoiceLineId}\u0000${line.baseAmountExVat}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { datasetId, lines };
}

/** Enregistre une nouvelle extraction et supprime les précédentes. */
export async function storeFactRevenueSnapshot(
  db: Db,
  input: { datasetId: string; lines: FactRevenueLine[]; actor: string },
) {
  const latest = input.lines.reduce<IsoDate | null>(
    (max, line) => (line.invoiceDate && (!max || line.invoiceDate > max) ? line.invoiceDate : max),
    null,
  );
  return db.transaction(async (tx) => {
    const [snapshot] = await tx
      .insert(factRevenueSnapshot)
      .values({
        fetchedBy: input.actor,
        datasetId: input.datasetId,
        rowCount: input.lines.length,
        latestInvoiceDate: latest,
      })
      .returning();
    const seq = new Map<string, number>();
    const values = input.lines.map((line) => {
      const key = `${line.invoiceId}\u0000${line.invoiceLineId}`;
      const n = seq.get(key) ?? 0;
      seq.set(key, n + 1);
      return { ...line, snapshotId: snapshot.id, seq: n };
    });
    for (let i = 0; i < values.length; i += 1000) {
      await tx.insert(factRevenueLine).values(values.slice(i, i + 1000));
    }
    await tx.delete(factRevenueSnapshot).where(ne(factRevenueSnapshot.id, snapshot.id));
    return snapshot;
  });
}

/** Dernière extraction stockée (vide si aucune). */
export async function loadFactRevenue(db: Db): Promise<FactRevenueData> {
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
    },
    lines,
  };
}
