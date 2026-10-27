/** INT01: pure wire contracts. No model loading, route, extraction or activation. */
import { z } from "zod";

export const CONTRACT_VERSION = "payment-prediction/1.0.0" as const;
const id = z.string().min(1).max(256).regex(/\S/);
const date = z.iso.date();
const nullableText = id.nullable();
const attributes = {
  clientId: id,
  invoiceId: nullableText,
  invoiceLineId: nullableText,
  sourceKey: nullableText,
  invoiceDate: date,
  billableCustomer: nullableText,
  shortCode: nullableText,
  periodStartDate: date.nullable(),
  periodEndDate: date.nullable(),
  project: nullableText,
  longCode: nullableText,
  revenueCategory: nullableText,
  revenueSubCategory: nullableText,
  dueDate: date.nullable(),
  paymentTerms: nullableText,
};
const forecast = z.strictObject({
  ...attributes,
  eventId: id,
  scenario: id,
  source: z.literal("Forecast"),
  paymentStatus: z.literal("Unpaid"),
  sourceExpectedPaymentDate: date.nullable(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  baseAmountExVat: z
    .string()
    .regex(/^-?(0|[1-9][0-9]*)\.[0-9]{2}$/)
    .nullable(),
});
const history = z.strictObject({
  ...attributes,
  invoiceId: id,
  source: z.enum(["Legacy", "Pennylane"]),
  paymentStatus: z.enum(["Paid", "Unpaid"]),
  datePaid: date.nullable(),
});
const snapshot = z.strictObject({
  sourceSnapshotId: id,
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  extractedAt: z.iso.datetime(),
});
const context = {
  contractVersion: z.literal(CONTRACT_VERSION),
  runId: z.uuid(),
  closingDate: date,
  modelVersion: id,
  rulesVersion: id,
  featureVersion: id,
};
export const RequestShape = z.strictObject({
  ...context,
  snapshots: z.strictObject({ history: snapshot, forecast: snapshot }),
  historicalInvoices: z.array(history),
  forecastEvents: z.array(forecast),
});
const row = z.strictObject({
  runId: z.uuid(),
  eventId: id,
  scenario: id,
  clientId: id,
  invoiceId: nullableText,
  sourceExpectedPaymentDate: date.nullable(),
  predictedDatePaymentExpected: date.nullable(),
  predictedDelayDays: z.number().finite().nonnegative().nullable(),
  method: z.enum(["CLIENT_MEDIAN", "COX", "RSF", "APPROVED_FALLBACK"]).nullable(),
  status: z.enum(["ESTIMATED", "REVIEW", "UNAVAILABLE", "OUT_OF_SCOPE"]),
  reasonCodes: z.array(id),
  historyInvoiceCount: z.number().int().nonnegative(),
  confidence: z
    .strictObject({ kind: id, value: z.number().min(0).max(1).nullable(), calibrated: z.boolean() })
    .nullable(),
  interval: z.strictObject({ lower: date, upper: date, level: z.number().gt(0).lt(1) }).nullable(),
  modelVersion: id,
  rulesVersion: id,
});
export const ResponseShape = z.strictObject({
  ...context,
  publicationAuthorized: z.literal(false),
  rows: z.array(row),
});
export type PredictionRequest = z.infer<typeof RequestShape>;
export type PredictionResponse = z.infer<typeof ResponseShape>;
export type PredictionRow = z.infer<typeof row>;

// Relational validation is separate from structural JSON schemas, and mirrored
// in serving/contracts.py. Both implementations run the same shared corpus.
export function requestIssues(value: PredictionRequest): string[] {
  const issues: string[] = [];
  const cutoff = new Date(`${value.closingDate}T00:00:00Z`);
  if (new Date(cutoff.getTime() + 86400000).getUTCDate() !== 1) issues.push("CLOSING_NOT_MONTH_END");
  const invoices = new Set<string>();
  for (const h of value.historicalInvoices) {
    const key = JSON.stringify([h.source, h.invoiceId]);
    if (invoices.has(key)) issues.push("HISTORY_DUPLICATE_INVOICE");
    invoices.add(key);
    if (h.invoiceDate > value.closingDate) issues.push("HISTORY_AFTER_CLOSING");
    if (h.paymentStatus === "Paid" && h.datePaid === null) issues.push("PAID_DATE_MISSING");
    if (h.paymentStatus === "Unpaid" && h.datePaid !== null) issues.push("UNPAID_HAS_PAID_DATE");
    if (h.datePaid !== null && (h.datePaid > value.closingDate || h.datePaid < h.invoiceDate))
      issues.push("HISTORY_INVALID_PAID_DATE");
  }
  const pairs = new Set<string>();
  const identities = new Map<string, string>();
  for (const f of value.forecastEvents) {
    if (f.invoiceDate <= value.closingDate) issues.push("FORECAST_NOT_FUTURE");
    const pair = JSON.stringify([f.eventId, f.scenario]);
    if (pairs.has(pair)) issues.push("DUPLICATE_EVENT_SCENARIO");
    pairs.add(pair);
    // Invoice references and monetary metadata may differ across scenarios.
    const identity = JSON.stringify([
      f.clientId,
      f.billableCustomer,
      f.shortCode,
      f.periodStartDate,
      f.periodEndDate,
      f.invoiceDate,
      f.project,
      f.longCode,
      f.revenueCategory,
      f.revenueSubCategory,
      f.dueDate,
      f.paymentTerms,
    ]);
    if (identities.has(f.eventId) && identities.get(f.eventId) !== identity)
      issues.push("EVENT_IDENTITY_CONFLICT");
    identities.set(f.eventId, identity);
  }
  return [...new Set(issues)];
}
export const PredictionRequestSchema = RequestShape.superRefine((value, ctx) => {
  for (const message of requestIssues(value)) ctx.addIssue({ code: "custom", message });
});

export function responseIssues(value: PredictionResponse): string[] {
  const issues: string[] = [];
  const pairs = new Set<string>();
  const dates = new Map<string, string>();
  for (const r of value.rows) {
    if (
      r.runId !== value.runId ||
      r.modelVersion !== value.modelVersion ||
      r.rulesVersion !== value.rulesVersion
    )
      issues.push("RESPONSE_CONTEXT_MISMATCH");
    const pair = JSON.stringify([r.eventId, r.scenario]);
    if (pairs.has(pair)) issues.push("DUPLICATE_EVENT_SCENARIO");
    pairs.add(pair);
    const estimate = JSON.stringify([
      r.predictedDatePaymentExpected,
      r.predictedDelayDays,
      r.method,
      r.status,
    ]);
    if (dates.has(r.eventId) && dates.get(r.eventId) !== estimate) issues.push("SCENARIO_ESTIMATE_CONFLICT");
    dates.set(r.eventId, estimate);
    if (r.status === "ESTIMATED") {
      if (r.predictedDatePaymentExpected === null || r.predictedDelayDays === null || r.method === null)
        issues.push("ESTIMATE_INCOMPLETE");
    } else {
      if (
        r.predictedDatePaymentExpected !== null ||
        r.predictedDelayDays !== null ||
        r.method !== null ||
        r.interval !== null ||
        r.confidence !== null
      )
        issues.push("NON_ESTIMATE_HAS_PREDICTION");
      if (!r.reasonCodes.length) issues.push("REASON_REQUIRED");
    }
    if (r.predictedDatePaymentExpected !== null && r.predictedDatePaymentExpected <= value.closingDate)
      issues.push("PREDICTION_BEFORE_CLOSING");
    if (
      r.interval !== null &&
      (r.interval.lower > r.interval.upper ||
        r.predictedDatePaymentExpected === null ||
        r.interval.lower > r.predictedDatePaymentExpected ||
        r.interval.upper < r.predictedDatePaymentExpected)
    )
      issues.push("INVALID_INTERVAL");
  }
  return [...new Set(issues)];
}
export const PredictionResponseSchema = ResponseShape.superRefine((value, ctx) => {
  for (const message of responseIssues(value)) ctx.addIssue({ code: "custom", message });
});

/** Bind output to input: no lost/invented events or modified source dates. */
export function validateExchange(input: unknown, output: unknown): PredictionResponse {
  const req = PredictionRequestSchema.parse(input);
  const res = PredictionResponseSchema.parse(output);
  for (const key of ["runId", "closingDate", "modelVersion", "rulesVersion", "featureVersion"] as const) {
    if (req[key] !== res[key]) throw new Error(`EXCHANGE_CONTEXT_MISMATCH:${key}`);
  }
  const expected = new Map(req.forecastEvents.map((f) => [JSON.stringify([f.eventId, f.scenario]), f]));
  if (expected.size !== res.rows.length) throw new Error("EXCHANGE_POPULATION_MISMATCH");
  for (const r of res.rows) {
    const f = expected.get(JSON.stringify([r.eventId, r.scenario]));
    if (
      !f ||
      r.clientId !== f.clientId ||
      r.invoiceId !== f.invoiceId ||
      r.sourceExpectedPaymentDate !== f.sourceExpectedPaymentDate
    )
      throw new Error("EXCHANGE_IDENTITY_MISMATCH");
    if (r.predictedDatePaymentExpected !== null && r.predictedDatePaymentExpected < f.invoiceDate)
      throw new Error("EXCHANGE_PREDICTION_BEFORE_INVOICE");
  }
  return res;
}
