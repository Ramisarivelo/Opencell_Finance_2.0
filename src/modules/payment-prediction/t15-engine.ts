/** Deterministic INT09 reconciliation. Only actual archived invoices supply observed dates. */
import type { PredictionRequest } from "./contracts";
import type { CollectedReport } from "./review";
import {
  type ObservationRow,
  ObservationRowSchema,
  type ReconcileInput,
  type T15Protocol,
  T15SummarySchema,
} from "./t15-contracts";

const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const elapsed = (end: string, start: string) => Math.floor((day(end) - day(start)) / 86_400_000);
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const key = (source: string, invoiceId: string) => JSON.stringify([source, invoiceId]);
export function reconcileT15(
  report: CollectedReport,
  history: PredictionRequest["historicalInvoices"],
  asOfDate: string,
  frozenAt: string,
  protocol: T15Protocol,
  links: ReconcileInput["links"],
) {
  const events = [...new Map(report.rows.map((r) => [r.eventId, r])).values()];
  const eventMap = new Map(events.map((e) => [e.eventId, e]));
  const referencesByEvent = new Map<string, Set<string>>();
  for (const r of report.rows)
    if (r.invoiceId) {
      const values = referencesByEvent.get(r.eventId) ?? new Set<string>();
      values.add(r.invoiceId);
      referencesByEvent.set(r.eventId, values);
    }
  const known = new Set(events.map((e) => e.eventId));
  if (links.some((l) => !known.has(l.eventId))) throw new Error("T15_UNKNOWN_EVENT");
  const explicit = new Map(links.map((l) => [l.eventId, l]));
  const historyIds = new Map<string, typeof history>();
  for (const h of history) {
    const list = historyIds.get(h.invoiceId) ?? [];
    list.push(h);
    historyIds.set(h.invoiceId, list);
  }
  const rows: ObservationRow[] = events.map((e) => {
    const link = explicit.get(e.eventId);
    const references = [...(referencesByEvent.get(e.eventId) ?? [])];
    const directCandidates = link
      ? history.filter((h) => h.source === link.source && h.invoiceId === link.invoiceId)
      : references.flatMap((id) => historyIds.get(id) ?? []);
    let matchMethod: "EXACT_ID" | "HUMAN_ID_LINK" | "FORECAST_TO_INVOICE" | null = link
      ? "HUMAN_ID_LINK"
      : directCandidates.length
        ? "EXACT_ID"
        : null;
    let candidates = directCandidates;
    if (!link && !candidates.length) {
      const sourceKey = typeof e.sourceKey === "string" ? e.sourceKey.trim() : "";
      if (sourceKey) {
        candidates = history.filter((h) => h.clientId === e.clientId && h.sourceKey === sourceKey);
        if (candidates.length) matchMethod = "FORECAST_TO_INVOICE";
      }
    }
    const unique = [...new Map(candidates.map((h) => [key(h.source, h.invoiceId), h])).values()];
    const row: ObservationRow = {
      eventId: e.eventId,
      clientId: e.clientId,
      forecastInvoiceDate: e.invoiceDate,
      predictedDatePaymentExpected: e.predictedDatePaymentExpected,
      status: "FORECAST_NOT_OBSERVED",
      matchedInvoiceId: null,
      source: null,
      observedInvoiceDate: null,
      observedPaidDate: null,
      observedPaymentStatus: null,
      matchMethod: null,
      reasonCodes: [],
      linkReason: link?.reason ?? null,
      metricEligible: false,
      signedErrorDays: null,
      absoluteErrorDays: null,
      censoredDays: null,
    };
    if (!unique.length) {
      row.reasonCodes = [link ? "LINK_INVOICE_NOT_FOUND" : "NO_STABLE_INVOICE_REFERENCE"];
      if (link) row.status = "MATCH_REVIEW";
      return row;
    }
    if (unique.length !== 1) {
      row.status = "MATCH_REVIEW";
      row.reasonCodes = ["MULTIPLE_REAL_INVOICES_OR_SOURCES"];
      return row;
    }
    const h = unique[0];
    if (h.clientId !== e.clientId) {
      row.status = "MATCH_REVIEW";
      row.reasonCodes = ["CLIENT_ID_MISMATCH"];
      return row;
    }
    row.matchedInvoiceId = h.invoiceId;
    row.source = h.source;
    row.observedInvoiceDate = h.invoiceDate;
    row.observedPaidDate = h.datePaid;
    row.observedPaymentStatus = h.paymentStatus;
    row.matchMethod = matchMethod;
    const translated = matchMethod === "FORECAST_TO_INVOICE";
    const changed =
      (!translated && h.invoiceDate !== e.invoiceDate) ||
      (translated && h.invoiceDate < e.invoiceDate) ||
      (["longCode", "periodStartDate", "periodEndDate"] as const).some(
        (k) => e[k] !== null && h[k] !== null && e[k] !== h[k],
      );
    if (changed) {
      row.status = "FORECAST_MODIFIED";
      row.reasonCodes = ["FORECAST_ATTRIBUTES_CHANGED"];
      return row;
    }
    if (
      h.invoiceDate <= frozenAt.slice(0, 10) ||
      (h.datePaid !== null && h.datePaid <= frozenAt.slice(0, 10))
    ) {
      row.status = "PAYMENT_BEFORE_FREEZE";
      row.reasonCodes = ["OUTCOME_NOT_PROSPECTIVE"];
      return row;
    }
    if (h.paymentStatus === "Paid" && h.datePaid !== null) {
      row.status = "MATCHED_PAID";
      row.reasonCodes = [
        translated ? "FORECAST_TRANSLATED_TO_INVOICE" : "OBSERVED_PAYMENT_FROM_ARCHIVED_HISTORY",
      ];
      row.metricEligible = e.status === "ESTIMATED" && e.predictedDatePaymentExpected !== null;
      if (row.metricEligible) {
        row.signedErrorDays = elapsed(e.predictedDatePaymentExpected as string, h.datePaid);
        row.absoluteErrorDays = Math.abs(row.signedErrorDays);
      }
    } else {
      row.status = "MATCHED_OPEN";
      row.reasonCodes = ["REAL_INVOICE_STILL_OPEN"];
      row.censoredDays = elapsed(asOfDate, h.invoiceDate);
    }
    return row;
  });
  const assignments = new Map<string, ObservationRow[]>();
  for (const r of rows)
    if (r.matchedInvoiceId && r.source) {
      const k = key(r.source, r.matchedInvoiceId);
      assignments.set(k, [...(assignments.get(k) ?? []), r]);
    }
  for (const assigned of assignments.values())
    if (assigned.length > 1)
      for (const r of assigned) {
        r.status = "MATCH_REVIEW";
        r.reasonCodes = ["REAL_INVOICE_ASSIGNED_TO_MULTIPLE_EVENTS"];
        r.metricEligible = false;
        r.signedErrorDays = null;
        r.absoluteErrorDays = null;
        r.censoredDays = null;
      }
  const mature = rows.filter((r) => elapsed(asOfDate, r.forecastInvoiceDate) >= protocol.maturityDays);
  const qualified = mature.filter((r) => r.metricEligible),
    reviews = (rs: ObservationRow[]) =>
      rs.filter((r) => ["MATCH_REVIEW", "FORECAST_MODIFIED", "PAYMENT_BEFORE_FREEZE"].includes(r.status))
        .length;
  const errors = qualified.map((r) => r.signedErrorDays as number);
  const intervalRows = qualified.flatMap((r) => {
    const e = eventMap.get(r.eventId);
    return e?.interval && r.observedPaidDate
      ? [{ hit: r.observedPaidDate >= e.interval.lower && r.observedPaidDate <= e.interval.upper }]
      : [];
  });
  const coverage = events.length
    ? events.filter((e) => e.status === "ESTIMATED").length / events.length
    : null;
  const matureFraction = events.length ? mature.length / events.length : null,
    mae = mean(errors.map(Math.abs)),
    bias = mean(errors),
    clients = new Set(qualified.map((r) => r.clientId)).size;
  const blockers: string[] = [];
  if (!events.length) blockers.push("T15_EMPTY_REGISTER");
  if (coverage === null || coverage < protocol.minPredictionCoverage)
    blockers.push("T15_PREDICTION_COVERAGE_INSUFFICIENT");
  if (matureFraction === null || matureFraction < protocol.minMatureFraction)
    blockers.push("T15_EVENTS_IMMATURE");
  if (qualified.length < protocol.minObservedPayments || clients < protocol.minObservedClients)
    blockers.push("T15_OBSERVED_SUPPORT_INSUFFICIENT");
  if (
    !mature.length ||
    (reviews(mature) + mature.filter((r) => r.status === "FORECAST_NOT_OBSERVED").length) / mature.length >
      protocol.maxReviewFraction
  )
    blockers.push("T15_UNRESOLVED_MATCHES");
  if (protocol.maxMaeDays === null || protocol.maxAbsoluteBiasDays === null)
    blockers.push("T15_METRIC_THRESHOLDS_NOT_APPROVED");
  else if (
    mae === null ||
    bias === null ||
    mae > protocol.maxMaeDays ||
    Math.abs(bias) > protocol.maxAbsoluteBiasDays
  )
    blockers.push("T15_PERFORMANCE_CRITERIA_NOT_MET");
  const summary = T15SummarySchema.parse({
    events: events.length,
    estimatedEvents: events.filter((e) => e.status === "ESTIMATED").length,
    predictionCoverage: coverage,
    matchedPaid: rows.filter((r) => r.status === "MATCHED_PAID").length,
    matchedOpen: rows.filter((r) => r.status === "MATCHED_OPEN").length,
    forecastNotObserved: rows.filter((r) => r.status === "FORECAST_NOT_OBSERVED").length,
    review: reviews(rows),
    matureEvents: mature.length,
    matureFraction,
    qualifiedPaid: qualified.length,
    qualifiedClients: clients,
    maeDays: mae,
    biasDays: bias,
    intervalEligible: intervalRows.length,
    intervalCoverage: intervalRows.length
      ? intervalRows.filter((r) => r.hit).length / intervalRows.length
      : null,
    horizons: protocol.horizonsDays.map((h) => {
      const population = rows.filter(
        (r) => elapsed(asOfDate, r.forecastInvoiceDate) >= Math.max(protocol.maturityDays, h),
      );
      const paid = population.filter(
        (r) =>
          r.metricEligible &&
          r.observedPaidDate !== null &&
          elapsed(r.observedPaidDate, r.forecastInvoiceDate) <= h,
      );
      return {
        days: h,
        matureEvents: population.length,
        observedPaid: paid.length,
        openCensored: population.filter(
          (r) =>
            r.status === "MATCHED_OPEN" ||
            (r.status === "MATCHED_PAID" &&
              r.observedPaidDate !== null &&
              elapsed(r.observedPaidDate, r.forecastInvoiceDate) > h),
        ).length,
        forecastNotObserved: population.filter((r) => r.status === "FORECAST_NOT_OBSERVED").length,
        review: reviews(population),
        maeDays: mean(paid.map((r) => r.absoluteErrorDays as number)),
        biasDays: mean(paid.map((r) => r.signedErrorDays as number)),
      };
    }),
    blockers,
    publicationAuthorized: false,
    reliabilityValidated: false,
    baselineComparison: null,
  });
  return { rows: rows.map((r) => ObservationRowSchema.parse(r)), summary };
}
export function threeConsecutiveClosures(dates: string[]) {
  const months = [
    ...new Set(
      dates.map((d) => {
        const x = new Date(`${d}T00:00:00Z`);
        return x.getUTCFullYear() * 12 + x.getUTCMonth();
      }),
    ),
  ].sort((a, b) => a - b);
  return months.some((n, i) => i >= 2 && months[i - 1] === n - 1 && months[i - 2] === n - 2);
}
