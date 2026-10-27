import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Encrypted staging. A queued upload is immutable through the application API. */
export const predictionUpload = pgTable(
  "prediction_upload",
  {
    id: uuid().primaryKey(),
    scopeId: text().notNull(),
    actor: text().notNull(),
    filename: text().notNull(),
    closingDate: text().notNull(),
    size: integer().notNull(),
    chunkCount: integer().notNull(),
    state: text().notNull().default("OPEN"),
    jobId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    check("prediction_upload_size", sql`${t.size} > 0 AND ${t.size} <= 104857600`),
    check("prediction_upload_state", sql`${t.state} IN ('OPEN','QUEUED')`),
  ],
);
export const predictionUploadChunk = pgTable(
  "prediction_upload_chunk",
  {
    uploadId: uuid()
      .notNull()
      .references(() => predictionUpload.id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    sha256: text().notNull(),
    size: integer().notNull(),
    sealed: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.uploadId, t.seq] })],
);
