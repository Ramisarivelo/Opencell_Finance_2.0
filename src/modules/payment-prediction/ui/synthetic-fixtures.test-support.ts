/** SYNTHETIC metadata only: no invoices, forecasts, model approvals or real results. */
import type { UiJob, WorkspaceAccess } from "./model";
export const SYNTHETIC_JOB_ID = "11111111-1111-4111-8111-111111111111";
export const SYNTHETIC_ACCESS: WorkspaceAccess = {
  canRead: true,
  canCancel: true,
  canLaunch: true,
  blockers: [],
};
export function syntheticJob(patch: Partial<UiJob> = {}): UiJob {
  return {
    runId: SYNTHETIC_JOB_ID,
    preparedRunId: null,
    state: "QUEUED",
    progress: { current: 0, total: 5, percent: 0 },
    closingDate: "2026-09-30",
    attempts: 0,
    maxAttempts: 2,
    nextAttemptAt: null,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
    startedAt: null,
    finishedAt: null,
    cancelRequestedAt: null,
    errorCode: null,
    publicationAuthorized: false,
    ...patch,
  };
}
