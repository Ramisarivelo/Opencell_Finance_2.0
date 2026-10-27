/** INT09 wire contracts. No paid dates can be submitted from the browser. */
import { z } from "zod";

const id = z.string().trim().min(1).max(256),
  hash = z.string().regex(/^[a-f0-9]{64}$/);
const reason = z
  .string()
  .trim()
  .min(10)
  .max(2000)
  .refine(
    (v) =>
      ![...v].some(
        (c) => c.charCodeAt(0) === 127 || (c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0))),
      ),
  );
export const T15ProtocolSchema = z.strictObject({
  version: id,
  approvalReference: id,
  requiredClosures: z.literal(3),
  maturityDays: z.number().int().min(120).max(730),
  horizonsDays: z
    .array(z.number().int().min(1).max(730))
    .min(1)
    .max(8)
    .refine((v) => v.every((n, i) => i === 0 || n > v[i - 1])),
  minObservedPayments: z.number().int().positive(),
  minObservedClients: z.number().int().positive(),
  minPredictionCoverage: z.number().min(0.5).max(1),
  minMatureFraction: z.number().gt(0).max(1),
  maxReviewFraction: z.number().min(0).max(1),
  maxMaeDays: z.number().positive().nullable(),
  maxAbsoluteBiasDays: z.number().nonnegative().nullable(),
});
export type T15Protocol = z.infer<typeof T15ProtocolSchema>;
export const RegisterInputSchema = z.strictObject({ acknowledgeNoPublication: z.literal(true) });
export const ReconcileInputSchema = z.strictObject({
  requestId: z.uuid(),
  observationJobId: z.uuid(),
  acknowledgeNoPublication: z.literal(true),
  links: z
    .array(z.strictObject({ eventId: id, source: z.enum(["Legacy", "Pennylane"]), invoiceId: id, reason }))
    .max(1000)
    .refine((v) => new Set(v.map((x) => x.eventId)).size === v.length),
});
export type ReconcileInput = z.infer<typeof ReconcileInputSchema>;
export const SignatureInputSchema = z.strictObject({
  requestId: z.uuid(),
  batchId: z.uuid(),
  reportHash: hash,
  kind: z.enum(["TECHNICAL", "BUSINESS"]),
  statement: reason,
  acknowledgeNoPublication: z.literal(true),
});
export type SignatureInput = z.infer<typeof SignatureInputSchema>;
export const MatchStatusSchema = z.enum([
  "MATCHED_PAID",
  "MATCHED_OPEN",
  "FORECAST_NOT_OBSERVED",
  "MATCH_REVIEW",
  "FORECAST_MODIFIED",
  "PAYMENT_BEFORE_FREEZE",
]);
export const ObservationRowSchema = z.strictObject({
  eventId: id,
  clientId: id,
  forecastInvoiceDate: z.iso.date(),
  predictedDatePaymentExpected: z.iso.date().nullable(),
  status: MatchStatusSchema,
  matchedInvoiceId: id.nullable(),
  source: z.enum(["Legacy", "Pennylane"]).nullable(),
  observedInvoiceDate: z.iso.date().nullable(),
  observedPaidDate: z.iso.date().nullable(),
  observedPaymentStatus: z.enum(["Paid", "Unpaid"]).nullable(),
  matchMethod: z.enum(["EXACT_ID", "HUMAN_ID_LINK", "FORECAST_TO_INVOICE"]).nullable(),
  reasonCodes: z.array(id),
  linkReason: z.string().nullable(),
  metricEligible: z.boolean(),
  signedErrorDays: z.number().finite().nullable(),
  absoluteErrorDays: z.number().finite().nullable(),
  censoredDays: z.number().int().nonnegative().nullable(),
});
export type ObservationRow = z.infer<typeof ObservationRowSchema>;
const nullableMetric = z.number().finite().nullable();
export const T15SummarySchema = z.strictObject({
  events: z.number().int().nonnegative(),
  estimatedEvents: z.number().int().nonnegative(),
  predictionCoverage: nullableMetric,
  matchedPaid: z.number().int().nonnegative(),
  matchedOpen: z.number().int().nonnegative(),
  forecastNotObserved: z.number().int().nonnegative(),
  review: z.number().int().nonnegative(),
  matureEvents: z.number().int().nonnegative(),
  matureFraction: nullableMetric,
  qualifiedPaid: z.number().int().nonnegative(),
  qualifiedClients: z.number().int().nonnegative(),
  maeDays: nullableMetric,
  biasDays: nullableMetric,
  intervalEligible: z.number().int().nonnegative(),
  intervalCoverage: nullableMetric,
  horizons: z.array(
    z.strictObject({
      days: z.number().int().positive(),
      matureEvents: z.number().int().nonnegative(),
      observedPaid: z.number().int().nonnegative(),
      openCensored: z.number().int().nonnegative(),
      forecastNotObserved: z.number().int().nonnegative(),
      review: z.number().int().nonnegative(),
      maeDays: nullableMetric,
      biasDays: nullableMetric,
    }),
  ),
  blockers: z.array(id),
  publicationAuthorized: z.literal(false),
  reliabilityValidated: z.literal(false),
  baselineComparison: z.null(),
});
export type T15Summary = z.infer<typeof T15SummarySchema>;
export const SignatureViewSchema = z.strictObject({
  kind: z.enum(["TECHNICAL", "BUSINESS"]),
  actor: id,
  statement: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  reportHash: hash,
});
export const MonitoringViewSchema = z.strictObject({
  jobId: z.uuid(),
  runId: z.uuid(),
  publicationAuthorized: z.literal(false),
  reliabilityValidated: z.literal(false),
  protocolConfigured: z.boolean(),
  register: z
    .strictObject({
      id: z.uuid(),
      mode: z.enum(["REPLAY", "PROSPECTIVE_CANDIDATE"]),
      createdAt: z.iso.datetime({ offset: true }),
      protocolHash: hash,
      engineManifestSha256: hash.nullable(),
      reportHash: hash,
      blockers: z.array(id),
    })
    .nullable(),
  latestBatch: z
    .strictObject({
      id: z.uuid(),
      observationRunId: z.uuid(),
      asOfDate: z.iso.date(),
      createdAt: z.iso.datetime({ offset: true }),
      reportHash: hash,
      summary: T15SummarySchema,
      signatures: z.array(SignatureViewSchema).max(2),
    })
    .nullable(),
  pagination: z.strictObject({
    page: z.number().int().positive(),
    pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]),
    totalRows: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }),
  rows: z.array(ObservationRowSchema).max(100),
  prospectiveClosures: z.number().int().nonnegative(),
  signedMatureClosures: z.number().int().nonnegative(),
  threeConsecutiveClosuresReady: z.boolean(),
  blockers: z.array(id),
});
export type MonitoringView = z.infer<typeof MonitoringViewSchema>;
