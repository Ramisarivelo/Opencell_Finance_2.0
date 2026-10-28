/** Browser-safe INT08: report review is never a model/publication approval. */
import { z } from "zod";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const ReviewInputSchema = z.strictObject({
  requestId: z.uuid(),
  expectedReviewId: z.uuid().nullable(),
  evidenceHash: hash,
  decision: z.enum(["APPROVED", "REJECTED"]),
  reason: z
    .string()
    .trim()
    .min(10)
    .max(2000)
    .refine(
      (v) =>
        ![...v].some((char) => {
          const c = char.charCodeAt(0);
          return c === 127 || (c < 32 && ![9, 10, 13].includes(c));
        }),
    ),
  acknowledgeNoPublication: z.literal(true),
});
export const ReviewRecordSchema = z.strictObject({
  id: z.uuid(),
  actor: z.string().min(1),
  decision: z.enum(["APPROVED", "REJECTED"]),
  reason: z.string(),
  evidenceHash: hash,
  previousReviewId: z.uuid().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export const ReviewStateSchema = z
  .strictObject({
    jobId: z.uuid(),
    runId: z.uuid(),
    evidenceHash: hash,
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
    latest: ReviewRecordSchema.nullable(),
    history: z.array(ReviewRecordSchema).max(20),
    historyTruncated: z.boolean(),
    publicationAuthorized: z.literal(false),
  })
  .refine(
    (v) =>
      v.status === (v.latest?.decision ?? "PENDING") &&
      (v.latest === null ? v.history.length === 0 : v.history[0]?.id === v.latest.id) &&
      new Set(v.history.map((r) => r.id)).size === v.history.length &&
      v.history.every((r, i) => i === v.history.length - 1 || r.previousReviewId === v.history[i + 1].id) &&
      (!v.historyTruncated || v.history.length === 20),
  );
export type ReviewInput = z.infer<typeof ReviewInputSchema>;
export type ReviewState = z.infer<typeof ReviewStateSchema>;
