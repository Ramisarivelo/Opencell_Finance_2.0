import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RESULT_FILTERS } from "./results-contracts";

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./results", () => ({ readPredictionResults: mocks.read }));

import type { Db } from "@/lib/db";
import { collectReport } from "./review";
import { syntheticResults } from "./ui/results-synthetic.test-support";

const db = {} as Db,
  actor = { email: "viewer@synthetic.example", role: "viewer" as const };
beforeEach(() => vi.clearAllMocks());
it("refuses reports beyond the row limit before fetching further pages", async () => {
  const first = syntheticResults();
  mocks.read.mockResolvedValue({
    ...first,
    pagination: { ...first.pagination, totalRows: 10001, totalPages: 101 },
  });
  await expect(collectReport(db, "SYNTHETIC", actor, first.jobId)).rejects.toMatchObject({
    code: "PREDICTION_REPORT_TOO_LARGE",
    status: 413,
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);
});
it("refuses changed counts between frozen pages rather than exporting a partial report", async () => {
  const first = syntheticResults();
  mocks.read
    .mockResolvedValueOnce({ ...first, pagination: { ...first.pagination, totalRows: 101, totalPages: 2 } })
    .mockResolvedValueOnce({ ...first, pagination: { ...first.pagination, totalRows: 102, totalPages: 2 } });
  await expect(
    collectReport(db, "SYNTHETIC", actor, first.jobId, DEFAULT_RESULT_FILTERS),
  ).rejects.toMatchObject({ code: "PREDICTION_RESULTS_INCONSISTENT" });
});
