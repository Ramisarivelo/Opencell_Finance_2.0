import "server-only";
import { and, asc, desc, eq, inArray, lte, max } from "drizzle-orm";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { type IsoDate, isIsoDate, monthOf, todayParis } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import { getDb } from "@/lib/db";
import { billingRevenueActive, factRevenueSnapshot } from "@/lib/db/schema";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { PredictionSourceError } from "./errors";
import { databaseSourceCoverage, dedupeDatabaseForecast, dedupeDatabaseHistory } from "./source-mapper";
import { type ExtractedSources, type RawRow, sourceScope } from "./source-rows";

/**
 * Sources lues dans la base de l'application, jamais dans Power BI ni dans un fichier :
 * - historique : dernier instantané Fact_Revenue (lignes Pennylane et Legacy, une par ligne de facture) ;
 * - prévisionnel : publication billing active du mois de clôture (ou du dernier mois publié avant),
 *   tous scénarios confondus.
 */
export type DatabaseSources = ExtractedSources & {
  datasetId: string;
  startedAt: string;
  finishedAt: string;
  refreshStamp: string;
  consistency: "DATABASE_SNAPSHOT";
};

/** Identité des données utilisées pour un arrêté : change dès qu'on actualise Fact_Revenue ou republie billing. */
export type SourceStamp = {
  factRevenueSnapshotId: string;
  forecastMonth: string;
  forecastRunIds: string[];
};

const REAL_SOURCES = new Set(["pennylane", "legacy"]);

function missing(code: string, text: string, solution: string): never {
  throw new PredictionSourceError(code, text, solution);
}

export async function predictionSourceStamp(db: Db, closingDate: IsoDate): Promise<SourceStamp> {
  const [snapshot] = await db
    .select({ id: factRevenueSnapshot.id })
    .from(factRevenueSnapshot)
    .orderBy(desc(factRevenueSnapshot.fetchedAt))
    .limit(1);
  if (!snapshot)
    missing(
      "FACT_REVENUE_MISSING",
      "Aucun instantané Fact_Revenue en base.",
      "Actualiser les factures depuis la page Données.",
    );
  const [{ month }] = await db
    .select({ month: max(billingRevenueActive.closingMonth) })
    .from(billingRevenueActive)
    .where(lte(billingRevenueActive.closingMonth, monthOf(closingDate)));
  if (!month)
    missing(
      "FORECAST_NOT_PUBLISHED",
      "Aucune facturation prévisionnelle publiée à cet arrêté.",
      "Publier la base de facturation du mois depuis la page Facturation.",
    );
  const runs = await db
    .selectDistinct({ id: billingRevenueActive.runId })
    .from(billingRevenueActive)
    .where(eq(billingRevenueActive.closingMonth, month));
  return {
    factRevenueSnapshotId: snapshot.id,
    forecastMonth: month,
    forecastRunIds: runs.map((r) => r.id).sort(),
  };
}

export function factRevenueRow(line: FactRevenueLine): RawRow {
  return {
    "Invoice ID": line.invoiceId || null,
    "Invoice Line ID": line.invoiceLineId || null,
    Key: null,
    "End customer": line.endCustomer,
    "Billable customer": line.billableCustomer,
    "Invoice date": line.invoiceDate,
    "Date paid": line.datePaid,
    "Due date": line.dueDate,
    "Payment status": line.paymentStatus,
    "Payment terms": line.paymentTerms,
    "Period start date": line.periodStartDate,
    "Period end date": line.periodEndDate,
    Project: line.project,
    "Long code": line.longCode,
    "Short code": line.shortCode,
    "Revenue category": line.revenueCategory,
    "Revenue sub-category": line.revenueSubCategory,
    Scenario: line.scenario,
    Source: line.source,
    TransType: line.transType ?? null,
    Period: line.period,
    Currency: line.currency,
    "Base Amount Ex VAT": line.baseAmountExVat,
    "Date payment expected": null,
  };
}

type ForecastLine = typeof billingRevenueActive.$inferSelect;

export function billingForecastRow(line: ForecastLine): RawRow {
  return {
    "Invoice ID": line.invoiceId,
    "Invoice Line ID": line.invoiceLineId,
    Key: null,
    "End customer": line.endCustomer,
    "Billable customer": line.billableCustomer,
    "Invoice date": line.invoiceDate,
    "Date paid": line.datePaid,
    "Due date": line.dueDate,
    "Payment status": line.paymentStatus,
    "Payment terms": line.paymentTerms,
    "Period start date": line.periodStartDate,
    "Period end date": line.periodEndDate,
    Project: line.project,
    "Long code": line.longCode,
    "Short code": line.shortCode,
    "Revenue category": line.revenueCategory,
    "Revenue sub-category": line.revenueSubCategory,
    Scenario: line.scenario,
    Source: line.source,
    TransType: line.transType,
    // La base de facturation n'a pas de colonne Period.
    Period: null,
    Currency: line.currency,
    "Base Amount Ex VAT": line.baseAmountExVat,
    "Date payment expected": line.datePaymentExpected,
  };
}

/**
 * Date d'arrêté automatique : le dernier événement réel connu (facture émise ou paiement reçu, source
 * Pennylane ou Legacy), plafonné à aujourd'hui. Chaque actualisation de Fact_Revenue la fait avancer :
 * l'historique s'enrichit de la dernière facture et le modèle suit sans réglage.
 */
export function latestActivityDate(
  lines: readonly Pick<FactRevenueLine, "invoiceDate" | "datePaid" | "source">[],
  today: IsoDate = todayParis(),
): IsoDate | null {
  let latest: IsoDate | null = null;
  for (const line of lines) {
    if (!REAL_SOURCES.has((line.source ?? "").trim().toLowerCase())) continue;
    for (const date of [line.invoiceDate, line.datePaid]) {
      if (!date || !isIsoDate(date) || date > today) continue;
      if (!latest || date > latest) latest = date;
    }
  }
  return latest;
}

/** `closingDate` à `null` : l'arrêté est la dernière activité réelle de l'instantané (voir `latestActivityDate`). */
export async function loadDatabaseSources(
  db: Db,
  closingDate: IsoDate | null,
): Promise<DatabaseSources & { /** Arrêté effectivement utilisé. */ closingDate: IsoDate }> {
  const startedAt = new Date().toISOString();
  let facts: Awaited<ReturnType<typeof loadFactRevenue>> | null = null;
  if (closingDate === null) {
    facts = await loadFactRevenue(db);
    closingDate = latestActivityDate(facts.lines);
    if (!closingDate)
      missing(
        "FACT_REVENUE_MISSING",
        "Aucune facture ni aucun paiement réel dans Fact_Revenue.",
        "Actualiser les factures depuis la page Données.",
      );
  }
  const stamp = await predictionSourceStamp(db, closingDate);
  facts ??= await loadFactRevenue(db);
  // Une actualisation concurrente changerait l'historique lu : on préfère échouer et relancer.
  if (facts.snapshot?.id !== stamp.factRevenueSnapshotId)
    missing(
      "SOURCE_CHANGED",
      "Fact_Revenue a été actualisé pendant la lecture.",
      "Relancer le traitement de l'arrêté.",
    );
  const history = facts.lines
    .filter((line) => REAL_SOURCES.has((line.source ?? "").trim().toLowerCase()))
    .map(factRevenueRow);
  const forecastLines = await db
    .select()
    .from(billingRevenueActive)
    .where(
      and(
        eq(billingRevenueActive.closingMonth, stamp.forecastMonth),
        inArray(billingRevenueActive.runId, stamp.forecastRunIds),
      ),
    )
    .orderBy(asc(billingRevenueActive.scenario), asc(billingRevenueActive.lineNo));
  return {
    closingDate,
    history: sourceScope(history),
    forecast: sourceScope(forecastLines.map(billingForecastRow)),
    datasetId: stamp.factRevenueSnapshotId,
    startedAt,
    finishedAt: new Date().toISOString(),
    refreshStamp: JSON.stringify(stamp),
    consistency: "DATABASE_SNAPSHOT",
  };
}

/** Adapter for the calculation route: canonical database snapshot -> calculation contract. */
export async function readPredictionDatabaseSource(closingDate?: string) {
  const source = await loadDatabaseSources(await getDb(), (closingDate as IsoDate | undefined) ?? null);
  const historyRows = source.history.rows as RawRow[];
  const forecastRows = source.forecast.rows as RawRow[];
  const history = dedupeDatabaseHistory(historyRows);
  const forecast = dedupeDatabaseForecast(forecastRows);
  return {
    closingDate: source.closingDate,
    historicalInvoices: history.rows,
    forecastEvents: forecast.rows,
    coverage: databaseSourceCoverage(historyRows, forecastRows),
    publicationAuthorized: false as const,
  };
}
