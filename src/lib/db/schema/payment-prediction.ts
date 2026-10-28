/** INT03: prepared inputs. INT05 adds the persistent job queue and immutable results. */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, money } from "./shared";
export const predictionRun = pgTable(
  "prediction_run",
  {
    id: uuid().primaryKey(),
    scopeId: text().notNull(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
    closingDate: date().notNull(),
    contractVersion: text().notNull(),
    modelVersion: text().notNull(),
    rulesVersion: text().notNull(),
    featureVersion: text().notNull(),
    identityVersion: text().notNull(),
    idempotencyKey: text().notNull(),
    preparedHash: text().notNull(),
    state: text().notNull().default("PREPARED"),
    publicationAuthorized: boolean().notNull().default(false),
    retentionMode: text().notNull().default("MANUAL_HOLD"),
  },
  (t) => [
    unique("prediction_run_scope_key_uq").on(t.scopeId, t.idempotencyKey),
    index("prediction_run_scope_date_idx").on(t.scopeId, t.closingDate),
    check("prediction_run_no_publication", sql`${t.publicationAuthorized} = false`),
    check("prediction_run_manual_hold", sql`${t.retentionMode} = 'MANUAL_HOLD'`),
  ],
);
/**
 * INT05 persistent queue. The job exists before extraction and may bind an
 * existing canonical INT01 request without duplicating its archives. SQL bounds state names/progress; the repository fences state transitions.
 */
export const predictionJob = pgTable(
  "prediction_job",
  {
    id: uuid().primaryKey(),
    availableAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    preparedRunId: uuid().references(() => predictionRun.id, { onDelete: "restrict" }),
    scopeId: text().notNull(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    closingDate: date().notNull(),
    contractVersion: text().notNull(),
    modelVersion: text().notNull(),
    rulesVersion: text().notNull(),
    featureVersion: text().notNull(),
    identityVersion: text().notNull(),
    idempotencyKey: text().notNull(),
    state: text().notNull().default("QUEUED"),
    progressCurrent: integer().notNull().default(0),
    progressTotal: integer().notNull().default(5),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(2),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    heartbeatAt: timestamp({ withTimezone: true }),
    leaseOwner: text(),
    leaseExpiresAt: timestamp({ withTimezone: true }),
    cancelRequestedAt: timestamp({ withTimezone: true }),
    errorCode: text(),
  },
  (t) => [
    unique("prediction_job_scope_key_uq").on(t.scopeId, t.idempotencyKey),
    index("prediction_job_claim_idx").on(t.state, t.leaseExpiresAt, t.createdAt),
    check(
      "prediction_job_state_valid",
      sql`${t.state} IN ('QUEUED','EXTRACTING','VALIDATING','PREDICTING','CHECKING','COMPLETED','FAILED','CANCELLED')`,
    ),
    check(
      "prediction_job_progress_valid",
      sql`${t.progressCurrent} >= 0 AND ${t.progressCurrent} <= ${t.progressTotal} AND ${t.progressTotal} > 0`,
    ),
    check("prediction_job_attempts_valid", sql`${t.attempts} >= 0 AND ${t.maxAttempts} > 0`),
  ],
);
export const predictionArchive = pgTable(
  "prediction_archive",
  {
    id: uuid().primaryKey(),
    runId: uuid()
      .notNull()
      .references(() => predictionRun.id, { onDelete: "restrict" }),
    kind: text().notNull(),
    envelope: jsonb().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("prediction_archive_run_kind_uq").on(t.runId, t.kind),
    unique("prediction_archive_run_id_uq").on(t.runId, t.id),
  ],
);
export const predictionArchiveChunk = pgTable(
  "prediction_archive_chunk",
  {
    archiveId: uuid()
      .notNull()
      .references(() => predictionArchive.id, { onDelete: "restrict" }),
    seq: integer().notNull(),
    ciphertext: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.archiveId, t.seq] }),
    check("prediction_archive_seq_nonnegative", sql`${t.seq} >= 0`),
  ],
);
export const predictionSnapshot = pgTable(
  "prediction_snapshot",
  {
    id: uuid().primaryKey(),
    runId: uuid()
      .notNull()
      .references(() => predictionRun.id, { onDelete: "restrict" }),
    kind: text().notNull(),
    archiveId: uuid().notNull(),
    datasetId: uuid().notNull(),
    sourceSha256: text().notNull(),
    rowCount: integer().notNull(),
    extractedAt: timestamp({ withTimezone: true }).notNull(),
    provenance: jsonb().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("prediction_snapshot_run_kind_uq").on(t.runId, t.kind),
    foreignKey({
      columns: [t.runId, t.archiveId],
      foreignColumns: [predictionArchive.runId, predictionArchive.id],
    }).onDelete("restrict"),
    check("prediction_snapshot_rows_nonnegative", sql`${t.rowCount} >= 0`),
  ],
);
export const predictionEvent = pgTable(
  "prediction_event",
  {
    runId: uuid()
      .notNull()
      .references(() => predictionRun.id, { onDelete: "restrict" }),
    eventId: text().notNull(),
    clientId: text().notNull(),
    invoiceDate: date().notNull(),
    /** Canonical input attributes, not an inference or editable prediction. */
    attributes: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.eventId] })],
);
export const predictionEventScenario = pgTable(
  "prediction_event_scenario",
  {
    runId: uuid().notNull(),
    eventId: text().notNull(),
    scenario: text().notNull(),
    invoiceId: text(),
    invoiceLineId: text(),
    sourceKey: text(),
    currency: text(),
    baseAmountExVat: money(),
    sourceExpectedPaymentDate: date(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.eventId, t.scenario] }),
    foreignKey({
      columns: [t.runId, t.eventId],
      foreignColumns: [predictionEvent.runId, predictionEvent.eventId],
    }).onDelete("restrict"),
  ],
);
/**
 * INT05 immutable engine output. It deliberately has no Date paid column: that
 * date is a future observation, never a prediction field.
 */
export const predictionResult = pgTable(
  "prediction_result",
  {
    runId: uuid()
      .notNull()
      .references(() => predictionRun.id, { onDelete: "restrict" }),
    eventId: text().notNull(),
    scenario: text().notNull(),
    predictedDatePaymentExpected: date(),
    sourceExpectedPaymentDate: date(),
    predictedDelayDays: doublePrecision(),
    method: text(),
    status: text().notNull(),
    reasonCodes: jsonb().notNull(),
    historyInvoiceCount: integer().notNull(),
    confidence: jsonb(),
    interval: jsonb(),
    modelVersion: text().notNull(),
    rulesVersion: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.eventId, t.scenario] }),
    foreignKey({
      columns: [t.runId, t.eventId, t.scenario],
      foreignColumns: [
        predictionEventScenario.runId,
        predictionEventScenario.eventId,
        predictionEventScenario.scenario,
      ],
    }).onDelete("restrict"),
    check(
      "prediction_result_status_valid",
      sql`${t.status} IN ('ESTIMATED','REVIEW','UNAVAILABLE','OUT_OF_SCOPE')`,
    ),
    check(
      "prediction_result_method_valid",
      sql`${t.method} IS NULL OR ${t.method} IN ('CLIENT_MEDIAN','COX','RSF','APPROVED_FALLBACK')`,
    ),
    check(
      "prediction_result_estimate_valid",
      sql`(${t.status} = 'ESTIMATED' AND ${t.predictedDatePaymentExpected} IS NOT NULL AND ${t.predictedDelayDays} IS NOT NULL AND ${t.method} IS NOT NULL AND ${t.predictedDelayDays} >= 0)
        OR (${t.status} <> 'ESTIMATED' AND ${t.predictedDatePaymentExpected} IS NULL AND ${t.predictedDelayDays} IS NULL AND ${t.method} IS NULL AND ${t.confidence} IS NULL AND ${t.interval} IS NULL)`,
    ),
    index("prediction_result_run_status_idx").on(t.runId, t.status),
  ],
);

/** INT09: separate observed outcomes. Never a model feature or a write to a source. */
export const predictionObservation = pgTable(
  "prediction_observation",
  {
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid().notNull(),
    eventId: text().notNull(),
    batchId: uuid(),
    details: jsonb(),
    observedPaidDate: date(),
    matchedInvoiceId: text(),
    evidenceArchiveId: uuid().notNull(),
    status: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("prediction_observation_batch_event_uq").on(t.batchId, t.eventId),
    foreignKey({
      columns: [t.runId, t.batchId],
      foreignColumns: [predictionT15Batch.runId, predictionT15Batch.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.runId, t.eventId],
      foreignColumns: [predictionEvent.runId, predictionEvent.eventId],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.runId, t.evidenceArchiveId],
      foreignColumns: [predictionArchive.runId, predictionArchive.id],
    }).onDelete("restrict"),
  ],
);
/** INT08 append-only human review. It never grants publication or changes engine output. */
export const predictionReview = pgTable(
  "prediction_review",
  {
    id: uuid().primaryKey(),
    runId: uuid()
      .notNull()
      .references(() => predictionRun.id, { onDelete: "restrict" }),
    requestId: uuid().notNull(),
    actor: text().notNull(),
    decision: text().notNull(),
    reason: text().notNull(),
    evidenceHash: text().notNull(),
    payloadHash: text().notNull(),
    previousReviewId: uuid(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("prediction_review_request_uq").on(t.runId, t.requestId),
    index("prediction_review_run_date_idx").on(t.runId, t.createdAt),
    check("prediction_review_decision_valid", sql`${t.decision} IN ('APPROVED','REJECTED')`),
    check("prediction_review_reason_valid", sql`length(trim(${t.reason})) BETWEEN 10 AND 2000`),
    check(
      "prediction_review_hash_valid",
      sql`${t.evidenceHash} ~ '^[a-f0-9]{64}$' AND ${t.payloadHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
/** INT09 immutable, private monitoring records. No publication authority. */
export const predictionT15Register = pgTable(
  "prediction_t15_register",
  {
    id: uuid().primaryKey(),
    runId: uuid()
      .notNull()
      .references(() => predictionRun.id, { onDelete: "restrict" }),
    archiveId: uuid().notNull(),
    protocolHash: text().notNull(),
    engineManifestSha256: text(),
    protocol: jsonb().notNull(),
    reportHash: text().notNull(),
    mode: text().notNull(),
    blockers: jsonb().notNull(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("prediction_t15_register_run_uq").on(t.runId),
    foreignKey({
      columns: [t.runId, t.archiveId],
      foreignColumns: [predictionArchive.runId, predictionArchive.id],
    }).onDelete("restrict"),
    check("prediction_t15_register_mode_valid", sql`${t.mode} IN ('REPLAY','PROSPECTIVE_CANDIDATE')`),
  ],
);
export const predictionT15Batch = pgTable(
  "prediction_t15_batch",
  {
    id: uuid().primaryKey(),
    revision: integer().generatedAlwaysAsIdentity(),
    runId: uuid()
      .notNull()
      .references(() => predictionT15Register.runId, { onDelete: "restrict" }),
    observationRunId: uuid()
      .notNull()
      .references(() => predictionRun.id, { onDelete: "restrict" }),
    requestId: uuid().notNull(),
    payloadHash: text().notNull(),
    reportHash: text().notNull(),
    archiveId: uuid().notNull(),
    asOfDate: date().notNull(),
    summary: jsonb().notNull(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("prediction_t15_batch_request_uq").on(t.runId, t.requestId),
    unique("prediction_t15_batch_report_uq").on(t.runId, t.reportHash),
    unique("prediction_t15_batch_run_id_uq").on(t.runId, t.id),
    index("prediction_t15_batch_date_idx").on(t.runId, t.createdAt),
    foreignKey({
      columns: [t.runId, t.archiveId],
      foreignColumns: [predictionArchive.runId, predictionArchive.id],
    }).onDelete("restrict"),
  ],
);
export const predictionT15Signature = pgTable(
  "prediction_t15_signature",
  {
    id: uuid().primaryKey(),
    runId: uuid().notNull(),
    batchId: uuid().notNull(),
    requestId: uuid().notNull(),
    kind: text().notNull(),
    actor: text().notNull(),
    statement: text().notNull(),
    reportHash: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("prediction_t15_signature_kind_uq").on(t.batchId, t.kind),
    unique("prediction_t15_signature_request_uq").on(t.runId, t.requestId),
    foreignKey({
      columns: [t.runId, t.batchId],
      foreignColumns: [predictionT15Batch.runId, predictionT15Batch.id],
    }).onDelete("restrict"),
    check("prediction_t15_signature_kind_valid", sql`${t.kind} IN ('TECHNICAL','BUSINESS')`),
    check("prediction_t15_signature_statement_valid", sql`length(trim(${t.statement})) BETWEEN 10 AND 2000`),
  ],
);
