import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getCurrentUser, requireUser } from "@/lib/server/session";
import { predictionArchivesFromEnvironment } from "./private-archives";
import { PredictionRepository } from "./repository";
import { databaseSourceCoverage, dedupeDatabaseForecast, dedupeDatabaseHistory } from "./source-mapper";
/** Lazy server wiring: neither scope nor identity nor encryption key comes from HTTP input. */
export async function configuredPredictionRepository() {
  await requireUser();
  const scope = z.string().trim().min(1).max(256).safeParse(process.env.PAYMENT_PREDICTION_SCOPE_ID);
  if (!scope.success) throw new Error("PREDICTION_SCOPE_NOT_CONFIGURED");
  const archives = predictionArchivesFromEnvironment();
  return new PredictionRepository(await getDb(), scope.data, getCurrentUser, archives);
}

/** T03 : lecture PostgreSQL au grain facture, sans annuaire client. */
export async function readPredictionDatabaseSource(closingDate: string) {
  const db = await getDb();
  const historyResult = await db.execute(sql`
    select l.source, l.invoice_id, l.end_customer, l.billable_customer, l.invoice_date,
           l.date_paid, l.payment_status
    from fact_revenue_line l
    join fact_revenue_snapshot s on s.id = l.snapshot_id
    where l.source in ('Legacy', 'Pennylane')
      and l.invoice_date is not null and l.invoice_date <= ${closingDate}::date
  `);
  const forecastResult = await db.execute(sql`
    select invoice_id, end_customer, billable_customer, short_code, long_code, project,
           scenario, invoice_date, period_start_date, period_end_date, due_date,
           payment_terms, revenue_category, source, payment_status
    from billing_revenue_active
    where source = 'Forecast' and invoice_date is not null and invoice_date > ${closingDate}::date
      and lower(coalesce(payment_status, 'unpaid')) in ('unpaid', 'false', '0')
  `);
  const historyRows = ((historyResult as { rows?: unknown[] }).rows ?? []) as Record<string, unknown>[];
  const forecastRows = ((forecastResult as { rows?: unknown[] }).rows ?? []) as Record<string, unknown>[];
  const history = dedupeDatabaseHistory(historyRows);
  const forecast = dedupeDatabaseForecast(forecastRows);
  return {
    closingDate,
    historicalInvoices: history.rows,
    forecastEvents: forecast.rows,
    coverage: databaseSourceCoverage(historyRows, forecastRows),
    publicationAuthorized: false as const,
  };
}
