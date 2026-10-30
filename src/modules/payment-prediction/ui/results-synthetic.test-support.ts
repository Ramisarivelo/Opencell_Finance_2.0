/** SYNTHETIC result page for UI/protocol tests only; never served by the real API. */
import {
  DEFAULT_RESULT_FILTERS,
  type ResultFilters,
  ResultFiltersSchema,
  type ResultsPage,
  type ResultViewRow,
} from "../results-contracts";
import { SYNTHETIC_JOB_ID } from "./synthetic-fixtures.test-support";
export function syntheticResults(input: ResultFilters = DEFAULT_RESULT_FILTERS): ResultsPage {
  const filters = ResultFiltersSchema.parse(input);
  const row: ResultViewRow = {
    eventId: "SYNTHETIC-EVENT-1",
    scenario: "Board Forecast",
    scenarioGroup: "BC",
    clientId: "SYNTHETIC-CLIENT",
    invoiceId: null,
    customer: "SYNTHETIC Customer",
    project: "SYNTHETIC Project",
    shortCode: "SU",
    longCode: "SU-SYNTHETIC",
    revenueCategory: "License",
    revenueSubCategory: null,
    sourceKey: "SYNTHETIC-KEY",
    invoiceDate: "2026-10-15",
    dueDate: null,
    paymentTerms: null,
    periodStartDate: null,
    periodEndDate: null,
    currency: "EUR",
    baseAmountExVat: "100.00",
    sourceExpectedPaymentDate: "2026-11-01",
    predictedDatePaymentExpected: "2026-11-14",
    predictedDelayDays: 30,
    method: "CLIENT_MEDIAN",
    status: "ESTIMATED",
    reasonCodes: ["FROZEN_CLIENT_MEDIAN"],
    historyInvoiceCount: 12,
    confidence: null,
    interval: null,
  };
  const all: ResultViewRow[] = [
    row,
    { ...row, scenario: "Sales Funnels", scenarioGroup: "SF", baseAmountExVat: "200.00" },
    {
      ...row,
      eventId: "SYNTHETIC-REVIEW-2",
      customer: "SYNTHETIC Review",
      clientId: "SYNTHETIC-UNSEEN",
      predictedDatePaymentExpected: null,
      predictedDelayDays: null,
      status: "REVIEW",
      method: null,
      baseAmountExVat: null,
      currency: null,
      historyInvoiceCount: 0,
      reasonCodes: ["SELECTOR_NO_APPROVED_ROUTE"],
    },
  ];
  const selected = all.filter(
    (row) =>
      (filters.scenario === "ALL" || row.scenarioGroup === filters.scenario) &&
      (filters.method === "ALL" || row.method === filters.method) &&
      (filters.status === "ALL" || row.status === filters.status) &&
      (!filters.q || Object.values(row).join(" ").toLowerCase().includes(filters.q.toLowerCase())),
  );
  const events = new Set(selected.map((r) => r.eventId));
  const count = (status: string) =>
    new Set(selected.filter((r) => r.status === status).map((r) => r.eventId)).size;
  const grouped = new Map<string, ResultViewRow[]>();
  for (const r of selected) {
    const key = JSON.stringify([r.scenario, r.currency]);
    grouped.set(key, [...(grouped.get(key) ?? []), r]);
  }
  const pages = Math.ceil(selected.length / filters.pageSize),
    page = Math.min(filters.page, Math.max(1, pages));
  return {
    viewVersion: "payment-prediction-results/1",
    jobId: SYNTHETIC_JOB_ID,
    runId: SYNTHETIC_JOB_ID,
    closingDate: "2026-09-30",
    modelVersion: "SYNTHETIC-MODEL",
    rulesVersion: "SYNTHETIC-RULES",
    featureVersion: "SYNTHETIC-FEATURES",
    publicationAuthorized: false,
    filters,
    pagination: { page, pageSize: filters.pageSize, totalRows: selected.length, totalPages: pages },
    summary: {
      totalRows: all.length,
      events: events.size,
      estimated: count("ESTIMATED"),
      review: count("REVIEW"),
      unavailable: count("UNAVAILABLE"),
      outOfScope: count("OUT_OF_SCOPE"),
      clientsCovered: new Set(all.filter((r) => r.status === "ESTIMATED").map((r) => r.clientId)).size,
      methodDistribution: [
        ...new Set(
          all
            .filter((r) => r.status === "ESTIMATED")
            .map((r) => r.method)
            .filter((m) => m !== null),
        ),
      ].map((method) => ({
        method: String(method),
        events: new Set(
          all.filter((r) => r.status === "ESTIMATED" && r.method === method).map((r) => r.eventId),
        ).size,
      })),
      globalMedianDelayDays: null,
      monthlyReceipts: [],
      amounts: [...grouped.values()].map((rows) => ({
        scenario: rows[0].scenario,
        currency: rows[0].currency,
        knownRows: rows.filter((r) => r.baseAmountExVat !== null).length,
        missingRows: rows.filter((r) => r.baseAmountExVat === null).length,
        amountExVat: rows.some((r) => r.baseAmountExVat !== null)
          ? rows.reduce((n, r) => n + Number(r.baseAmountExVat ?? 0), 0).toFixed(2)
          : null,
      })),
    },
    scenarios: [...new Set(all.map((r) => r.scenario))],
    rows: selected.slice((page - 1) * filters.pageSize, page * filters.pageSize),
  };
}
