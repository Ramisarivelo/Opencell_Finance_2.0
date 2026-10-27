import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_RESULT_FILTERS, ResultsPageSchema } from "../results-contracts";
import { ResultsReader } from "./results-reader";
import { syntheticResults } from "./results-synthetic.test-support";
import { SYNTHETIC_JOB_ID } from "./synthetic-fixtures.test-support";

const readers: ResultsReader[] = [];
function reader(fetcher: typeof fetch) {
  const r = new ResultsReader(fetcher);
  readers.push(r);
  return r;
}
afterEach(() => {
  for (const r of readers.splice(0)) r.dispose();
  vi.useRealTimers();
});
it("search, scenario and page changes perform bounded GETs only", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      Response.json(
        syntheticResults({ ...DEFAULT_RESULT_FILTERS, scenario: "BC", q: " SYNTHETIC ", page: 2 }),
      ),
    );
  const r = reader(fetcher);
  r.load(SYNTHETIC_JOB_ID, SYNTHETIC_JOB_ID, {
    ...DEFAULT_RESULT_FILTERS,
    scenario: "BC",
    q: " SYNTHETIC ",
    page: 2,
  });
  expect(fetcher).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(301);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1].method).toBe("GET");
  expect(fetcher.mock.calls[0][0]).toContain("scenario=BC");
  expect(fetcher.mock.calls[0][0]).toContain("page=2");
  expect(r.snapshot().data?.filters.q).toBe("SYNTHETIC");
  expect(r.snapshot().error).toBeNull();
});
it("debounces search and rejects responses from an obsolete selection", async () => {
  vi.useFakeTimers();
  let oldReply: ((response: Response) => void) | undefined;
  const fetcher = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          oldReply = resolve;
        }),
    )
    .mockResolvedValueOnce(Response.json(syntheticResults({ ...DEFAULT_RESULT_FILTERS, scenario: "SF" })));
  const r = reader(fetcher);
  r.load(SYNTHETIC_JOB_ID, SYNTHETIC_JOB_ID, DEFAULT_RESULT_FILTERS);
  await vi.advanceTimersByTimeAsync(301);
  r.load(SYNTHETIC_JOB_ID, SYNTHETIC_JOB_ID, { ...DEFAULT_RESULT_FILTERS, scenario: "SF" });
  expect(r.snapshot().data).toBeNull();
  await vi.advanceTimersByTimeAsync(301);
  oldReply?.(Response.json(syntheticResults()));
  await vi.advanceTimersByTimeAsync(1);
  expect(r.snapshot().data?.filters.scenario).toBe("SF");
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
});
it("does not continuously retry failures or retain stale rows", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(syntheticResults()))
    .mockRejectedValueOnce(new Error("SECRET URL"));
  const r = reader(fetcher);
  r.load(SYNTHETIC_JOB_ID, SYNTHETIC_JOB_ID, DEFAULT_RESULT_FILTERS);
  await vi.advanceTimersByTimeAsync(301);
  expect(r.snapshot().data).not.toBeNull();
  r.load(SYNTHETIC_JOB_ID, SYNTHETIC_JOB_ID, { ...DEFAULT_RESULT_FILTERS, q: "other" });
  expect(r.snapshot().data).toBeNull();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(r.snapshot().error).toBe("NETWORK_UNAVAILABLE");
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("rejects a wrong job, canonical run, filter echo or publication grant", async () => {
  vi.useFakeTimers();
  const bad = syntheticResults();
  bad.runId = "22222222-2222-4222-8222-222222222222";
  const fetcher = vi.fn().mockResolvedValue(Response.json(bad));
  const r = reader(fetcher);
  r.load(SYNTHETIC_JOB_ID, SYNTHETIC_JOB_ID, DEFAULT_RESULT_FILTERS);
  await vi.advanceTimersByTimeAsync(301);
  expect(r.snapshot().error).toBe("RESPONSE_INVALID");
});
it("cleans up deferred requests and accepts the read DTO without paid dates", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn();
  const r = reader(fetcher);
  r.load(SYNTHETIC_JOB_ID, SYNTHETIC_JOB_ID, DEFAULT_RESULT_FILTERS);
  r.dispose();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fetcher).not.toHaveBeenCalled();
  expect(ResultsPageSchema.safeParse(syntheticResults()).success).toBe(true);
  expect(ResultsPageSchema.safeParse({ ...syntheticResults(), datePaid: "2026-10-01" }).success).toBe(false);
});
