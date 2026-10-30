/** INT07 read-only, scoped SQL pagination. No extraction, prediction, edits or publication. */
import "server-only";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { hasRole } from "@/lib/core/roles";
import type { Db } from "@/lib/db";
import {
  predictionEvent as e,
  predictionRun,
  predictionResult as r,
  predictionEventScenario as s,
} from "@/lib/db/schema";
import { PredictionResponseSchema, ResponseShape } from "./contracts";
import { PredictionJobError } from "./errors";
import { PredictionJobRepository } from "./job-repository";
import {
  type ResultFilters,
  ResultFiltersSchema,
  ResultsPageSchema,
  resultScenarioGroup,
} from "./results-contracts";
import type { PredictionPrincipal } from "./service";

const inconsistent = () =>
  new PredictionJobError(
    "PREDICTION_RESULTS_INCONSISTENT",
    "Les résultats gelés sont incohérents ; aucune correction automatique.",
    409,
  );
export async function readPredictionResults(
  db: Db,
  scopeId: string,
  actor: PredictionPrincipal,
  jobId: string,
  input: ResultFilters,
) {
  if (!hasRole(actor.role, "viewer"))
    throw new PredictionJobError("PREDICTION_ACCESS_DENIED", "Accès refusé.", 403);
  const filters = ResultFiltersSchema.parse(input);
  const job = await new PredictionJobRepository(db, scopeId).get(jobId);
  if (job.state !== "COMPLETED")
    throw new PredictionJobError("PREDICTION_RESULTS_NOT_READY", "Le traitement n'est pas terminé.", 409);
  const runId = job.preparedRunId ?? job.id;
  return db.transaction(
    async (tx) => {
      const [run] = await tx
        .select()
        .from(predictionRun)
        .where(and(eq(predictionRun.id, runId), eq(predictionRun.scopeId, scopeId)));
      if (
        !run ||
        run.contractVersion !== job.contractVersion ||
        run.identityVersion !== job.identityVersion ||
        run.modelVersion !== job.modelVersion ||
        run.rulesVersion !== job.rulesVersion ||
        run.featureVersion !== job.featureVersion ||
        run.closingDate !== job.closingDate ||
        run.publicationAuthorized
      )
        throw inconsistent();
      const [sizes] = await tx
        .select({
          n: sql<number>`count(*)::int`,
          invalid: sql<number>`count(*) filter (where ${r.modelVersion} <> ${job.modelVersion} or ${r.rulesVersion} <> ${job.rulesVersion})::int`,
        })
        .from(r)
        .where(eq(r.runId, runId));
      const [expected] = await tx.select({ n: sql<number>`count(*)::int` }).from(s).where(eq(s.runId, runId));
      if (sizes.n !== expected.n || sizes.invalid) throw inconsistent();
      const conflicts = await tx
        .select({ eventId: r.eventId })
        .from(r)
        .where(eq(r.runId, runId))
        .groupBy(r.eventId)
        .having(
          sql`count(distinct jsonb_build_array(${r.predictedDatePaymentExpected},${r.predictedDelayDays},${r.method},${r.status})) > 1`,
        )
        .limit(1);
      if (conflicts.length) throw inconsistent(); // check ALL scenarios, even when BC/SF hides a row
      const scenarioValues = (
        await tx
          .selectDistinct({ value: s.scenario })
          .from(s)
          .where(eq(s.runId, runId))
          .orderBy(asc(s.scenario))
      ).map((v) => v.value);
      const terms: SQL[] = [eq(r.runId, runId)];
      if (filters.scenario !== "ALL") {
        const matched = scenarioValues.filter((value) => resultScenarioGroup(value) === filters.scenario);
        terms.push(matched.length ? inArray(r.scenario, matched) : sql`false`);
      }
      if (filters.status !== "ALL") terms.push(eq(r.status, filters.status));
      if (filters.method !== "ALL") terms.push(eq(r.method, filters.method));
      // Explicit searchable/displayed attributes only. Neither archives nor Date paid enter this query.
      if (filters.q)
        terms.push(
          sql`strpos(lower(concat_ws(' ',${e.clientId},${e.eventId},${e.attributes}->>'billableCustomer',${e.attributes}->>'project',${e.attributes}->>'shortCode',${e.attributes}->>'longCode',${e.attributes}->>'revenueCategory',${e.attributes}->>'revenueSubCategory',${e.attributes}->>'dueDate',${e.attributes}->>'periodStartDate',${e.attributes}->>'periodEndDate',${e.attributes}->>'paymentTerms',${r.confidence}->>'kind',${r.confidence}->>'value',${r.interval}->>'lower',${r.interval}->>'upper',${s.invoiceId},${s.scenario},${s.currency},${s.baseAmountExVat}::text,replace(${s.baseAmountExVat}::text,'.',','),${e.invoiceDate}::text,to_char(${e.invoiceDate},'DD/MM/YYYY'),${r.predictedDatePaymentExpected}::text,to_char(${r.predictedDatePaymentExpected},'DD/MM/YYYY'),${s.sourceExpectedPaymentDate}::text,to_char(${s.sourceExpectedPaymentDate},'DD/MM/YYYY'),${r.method},${r.status},${r.reasonCodes}::text,${r.historyInvoiceCount}::text)),lower(${filters.q}))>0`,
        );
      const where = and(...terms);
      const eventJoin = and(eq(r.runId, e.runId), eq(r.eventId, e.eventId));
      const scenarioJoin = and(eq(r.runId, s.runId), eq(r.eventId, s.eventId), eq(r.scenario, s.scenario));
      const [counts] = await tx
        .select({
          rows: sql<number>`count(*)::int`,
          events: sql<number>`count(distinct ${r.eventId})::int`,
          estimated: sql<number>`count(distinct ${r.eventId}) filter (where ${r.status}='ESTIMATED')::int`,
          review: sql<number>`count(distinct ${r.eventId}) filter (where ${r.status}='REVIEW')::int`,
          unavailable: sql<number>`count(distinct ${r.eventId}) filter (where ${r.status}='UNAVAILABLE')::int`,
          outOfScope: sql<number>`count(distinct ${r.eventId}) filter (where ${r.status}='OUT_OF_SCOPE')::int`,
        })
        .from(r)
        .innerJoin(e, eventJoin)
        .innerJoin(s, scenarioJoin)
        .where(where);
      const [kpis] = await tx
        .select({
          clientsCovered: sql<number>`count(distinct ${e.clientId}) filter (where ${r.status}='ESTIMATED')::int`,
          globalMedianDelayDays: sql<
            number | null
          >`percentile_cont(0.5) within group (order by ${r.predictedDelayDays}) filter (where ${r.status}='ESTIMATED' and ${r.predictedDelayDays} is not null)`,
        })
        .from(r)
        .innerJoin(e, eventJoin)
        .innerJoin(s, scenarioJoin)
        .where(where);
      const methodDistribution = await tx
        .select({
          method: r.method,
          events: sql<number>`count(distinct ${r.eventId})::int`,
        })
        .from(r)
        .innerJoin(e, eventJoin)
        .innerJoin(s, scenarioJoin)
        .where(and(where, eq(r.status, "ESTIMATED")))
        .groupBy(r.method)
        .orderBy(asc(r.method));
      const monthlyReceipts = await tx
        .select({
          month: sql<string>`to_char(${r.predictedDatePaymentExpected}, 'YYYY-MM')`,
          scenario: s.scenario,
          currency: s.currency,
          rows: sql<number>`count(*)::int`,
          amountExVat: sql<string | null>`sum(${s.baseAmountExVat})::text`,
        })
        .from(r)
        .innerJoin(e, eventJoin)
        .innerJoin(s, scenarioJoin)
        .where(and(where, eq(r.status, "ESTIMATED"), sql`${r.predictedDatePaymentExpected} is not null`))
        .groupBy(sql`to_char(${r.predictedDatePaymentExpected}, 'YYYY-MM')`, s.scenario, s.currency)
        .orderBy(
          asc(sql`to_char(${r.predictedDatePaymentExpected}, 'YYYY-MM')`),
          asc(s.scenario),
          asc(s.currency),
        );
      const amounts = await tx
        .select({
          scenario: s.scenario,
          currency: s.currency,
          knownRows: sql<number>`count(${s.baseAmountExVat})::int`,
          missingRows: sql<number>`count(*) filter (where ${s.baseAmountExVat} is null)::int`,
          amountExVat: sql<string | null>`sum(${s.baseAmountExVat})::text`,
        })
        .from(r)
        .innerJoin(e, eventJoin)
        .innerJoin(s, scenarioJoin)
        .where(where)
        .groupBy(s.scenario, s.currency)
        .orderBy(asc(s.scenario), asc(s.currency));
      const totalPages = Math.ceil(counts.rows / filters.pageSize);
      const page = Math.min(filters.page, Math.max(1, totalPages));
      const stored = await tx
        .select({ prediction: r, event: e, scenario: s })
        .from(r)
        .innerJoin(e, eventJoin)
        .innerJoin(s, scenarioJoin)
        .where(where)
        .orderBy(asc(r.eventId), asc(r.scenario))
        .limit(filters.pageSize)
        .offset((page - 1) * filters.pageSize);
      const rows = stored.map(({ prediction: p, event, scenario }) => {
        const attributes = event.attributes as Record<string, unknown>;
        const attr = (key: string) =>
          typeof attributes?.[key] === "string" ? (attributes[key] as string) : null;
        if (p.sourceExpectedPaymentDate !== scenario.sourceExpectedPaymentDate) throw inconsistent();
        return {
          eventId: p.eventId,
          scenario: p.scenario,
          scenarioGroup: resultScenarioGroup(p.scenario),
          clientId: event.clientId,
          invoiceId: scenario.invoiceId,
          invoiceLineId: scenario.invoiceLineId,
          customer: attr("billableCustomer"),
          project: attr("project"),
          shortCode: attr("shortCode"),
          longCode: attr("longCode"),
          revenueCategory: attr("revenueCategory"),
          revenueSubCategory: attr("revenueSubCategory"),
          sourceKey: attr("sourceKey"),
          invoiceDate: event.invoiceDate,
          dueDate: attr("dueDate"),
          paymentTerms: attr("paymentTerms"),
          periodStartDate: attr("periodStartDate"),
          periodEndDate: attr("periodEndDate"),
          currency: scenario.currency,
          baseAmountExVat: scenario.baseAmountExVat,
          sourceExpectedPaymentDate: p.sourceExpectedPaymentDate,
          predictedDatePaymentExpected: p.predictedDatePaymentExpected,
          predictedDelayDays: p.predictedDelayDays,
          method: p.method,
          status: p.status,
          reasonCodes: p.reasonCodes,
          historyInvoiceCount: p.historyInvoiceCount,
          confidence: p.confidence,
          interval: p.interval,
        };
      });
      try {
        const data = ResultsPageSchema.parse({
          viewVersion: "payment-prediction-results/1",
          jobId,
          runId,
          closingDate: job.closingDate,
          modelVersion: job.modelVersion,
          rulesVersion: job.rulesVersion,
          featureVersion: job.featureVersion,
          publicationAuthorized: false,
          filters,
          pagination: { page, pageSize: filters.pageSize, totalRows: counts.rows, totalPages },
          summary: {
            totalRows: sizes.n,
            events: counts.events,
            estimated: counts.estimated,
            review: counts.review,
            unavailable: counts.unavailable,
            outOfScope: counts.outOfScope,
            clientsCovered: kpis?.clientsCovered ?? 0,
            methodDistribution,
            globalMedianDelayDays: kpis?.globalMedianDelayDays ?? null,
            monthlyReceipts,
            amounts,
          },
          scenarios: scenarioValues,
          rows,
        });
        PredictionResponseSchema.parse({
          contractVersion: job.contractVersion,
          runId,
          closingDate: job.closingDate,
          modelVersion: job.modelVersion,
          rulesVersion: job.rulesVersion,
          featureVersion: job.featureVersion,
          publicationAuthorized: false,
          rows: data.rows.map((row) =>
            ResponseShape.shape.rows.element
              .strip()
              .parse({ ...row, runId, modelVersion: job.modelVersion, rulesVersion: job.rulesVersion }),
          ),
        });
        if (
          data.rows.some(
            (row) =>
              row.invoiceDate <= job.closingDate ||
              (row.predictedDatePaymentExpected !== null &&
                row.predictedDatePaymentExpected < row.invoiceDate),
          )
        )
          throw inconsistent();
        return data;
      } catch {
        throw inconsistent();
      }
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
