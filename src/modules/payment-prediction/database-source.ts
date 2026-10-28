import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { databaseSourceCoverage, dedupeDatabaseForecast, dedupeDatabaseHistory } from "./source-mapper";

/** Canonical PR25 PostgreSQL reader, aliased to the prediction source contract. */
export async function readPredictionDatabaseSource(closingDate: string) {
  const db = await getDb();
  const historyResult = await db.execute(sql`
    select l.source, l.invoice_id as "Invoice ID", l.end_customer as "End customer",
           l.billable_customer as "Billable customer", l.invoice_date as "Invoice date",
           l.date_paid as "Date paid", l.payment_status as "Payment status",
           l.invoice_line_id as "Invoice Line ID", l.long_code as "Long code",
           l.revenue_category as "Revenue category", l.payment_terms as "Payment terms"
    from fact_revenue_line l
    join fact_revenue_snapshot s on s.id = l.snapshot_id
    where l.source in ('Legacy', 'Pennylane')
      and l.invoice_date is not null and l.invoice_date <= ${closingDate}::date
  `);
  const forecastResult = await db.execute(sql`
    select invoice_id as "Invoice ID", end_customer as "End customer",
           billable_customer as "Billable customer", short_code as "Short code",
           long_code as "Long code", project as "Project", scenario as "Scenario",
           invoice_date as "Invoice date", period_start_date as "Period start date",
           period_end_date as "Period end date", due_date as "Due date",
           payment_terms as "Payment terms", revenue_category as "Revenue category",
           revenue_sub_category as "Revenue sub-category", source as "Source",
           payment_status as "Payment status", trans_type as "TransType"
    from billing_revenue_active
    where source = 'Forecast' and invoice_date is not null
      and invoice_date > ${closingDate}::date
      and lower(coalesce(payment_status, 'unpaid')) in ('unpaid', 'false', '0')
  `);
  const historyRows = ((historyResult as { rows?: unknown[] }).rows ?? []) as Record<string, unknown>[];
  const forecastRows = ((forecastResult as { rows?: unknown[] }).rows ?? []) as Record<string, unknown>[];
  const history = dedupeDatabaseHistory(historyRows);
  const forecast = dedupeDatabaseForecast(forecastRows);
  return { closingDate, historicalInvoices: history.rows, forecastEvents: forecast.rows,
    coverage: databaseSourceCoverage(historyRows, forecastRows), publicationAuthorized: false as const };
}