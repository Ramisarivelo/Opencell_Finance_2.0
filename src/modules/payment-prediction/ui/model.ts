/** Browser-safe job metadata. Never import a database/repository into this module. */
import { z } from "zod";
export const UiJobSchema = z
  .strictObject({
    runId: z.uuid(),
    preparedRunId: z.uuid().nullable(),
    state: z.enum([
      "QUEUED",
      "EXTRACTING",
      "VALIDATING",
      "PREDICTING",
      "CHECKING",
      "COMPLETED",
      "FAILED",
      "CANCELLED",
    ]),
    progress: z.strictObject({
      current: z.number().int().nonnegative(),
      total: z.number().int().positive(),
      percent: z.number().int().min(0).max(100),
    }),
    closingDate: z.iso.date(),
    attempts: z.number().int().nonnegative(),
    maxAttempts: z.number().int().min(1).max(5),
    nextAttemptAt: z.iso.datetime({ offset: true }).nullable(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
    startedAt: z.iso.datetime({ offset: true }).nullable(),
    finishedAt: z.iso.datetime({ offset: true }).nullable(),
    cancelRequestedAt: z.iso.datetime({ offset: true }).nullable(),
    errorCode: z
      .string()
      .regex(/^[A-Z0-9_]{1,128}$/)
      .nullable(),
    publicationAuthorized: z.literal(false),
  })
  .refine(
    (v) =>
      v.progress.current <= v.progress.total &&
      v.progress.percent === Math.min(100, Math.round((v.progress.current / v.progress.total) * 100)) &&
      v.attempts <= v.maxAttempts,
  );
export type UiJob = z.infer<typeof UiJobSchema>;
export type WorkspaceAccess = {
  canSignTechnical?: boolean;
  canRead: boolean;
  canCancel: boolean;
  canLaunch: boolean;
  blockers: string[];
};
export function terminal(job: UiJob) {
  return ["COMPLETED", "FAILED", "CANCELLED"].includes(job.state);
}
/** Calendar arithmetic only: no business timezone or actual payment is inferred. */
export function closingDate(month: string): string | null {
  if (!/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, n] = month.split("-").map(Number);
  const day = new Date(Date.UTC(year, n, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, "0")}`;
}
export function elapsedSeconds(job: UiJob, now: number): number | null {
  if (!job.startedAt) return null;
  const end = job.finishedAt ? Date.parse(job.finishedAt) : now;
  return Math.max(0, Math.floor((end - Date.parse(job.startedAt)) / 1000));
}
