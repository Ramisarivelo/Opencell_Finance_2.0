import { afterEach, expect, it, vi } from "vitest";
import { PredictionController } from "./controller";
import { closingDate, elapsedSeconds } from "./model";
import { SYNTHETIC_ACCESS, SYNTHETIC_JOB_ID, syntheticJob } from "./synthetic-fixtures.test-support";

const instances: PredictionController[] = [];
function controller(fetcher: typeof fetch, access = SYNTHETIC_ACCESS) {
  const c = new PredictionController(access, fetcher);
  instances.push(c);
  return c;
}
const reply = (patch: Parameters<typeof syntheticJob>[0] = {}) =>
  Response.json({ status: "OK", ...syntheticJob(patch) });
afterEach(() => {
  for (const c of instances.splice(0)) c.dispose();
  vi.useRealTimers();
});
it.each([
  ["2026-09", "2026-09-30"],
  ["2028-02", "2028-02-29"],
  ["2100-02", "2100-02-28"],
  ["2027-12", "2027-12-31"],
  ["2024-01", "2024-01-31"],
  ["", null],
  ["2026-13", null],
  ["1999-12", null],
  ["2026-9", null],
])("calendar month %s -> %s", (month, date) => expect(closingDate(month)).toBe(date));
it("opening a controller never starts a calculation or extraction", () => {
  const fetcher = vi.fn();
  controller(fetcher);
  expect(fetcher).not.toHaveBeenCalled();
});
it("blocks mutations when approval/access is absent", async () => {
  const fetcher = vi.fn();
  const c = controller(fetcher, {
    canRead: true,
    canLaunch: false,
    canCancel: false,
    blockers: ["MODEL_APPROVAL_PENDING"],
  });
  await c.launch("2026-09");
  expect(c.snapshot().error).toBe("LAUNCH_BLOCKED");
  expect(fetcher).not.toHaveBeenCalled();
});
it("queues only after explicit launch and sends only the calendar closing", async () => {
  const fetcher = vi.fn().mockResolvedValue(reply());
  const c = controller(fetcher);
  await c.launch("2026-09");
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe("/api/prediction/runs");
  expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
  expect(JSON.parse(init.body)).toEqual({ closingDate: "2026-09-30" });
  await c.launch("2026-09");
  expect(fetcher).toHaveBeenCalledTimes(1); // active job, no duplicate POST
});
it("rejects malformed months and ids locally", async () => {
  const fetcher = vi.fn();
  const c = controller(fetcher);
  await c.launch("2026-99");
  expect(c.snapshot().error).toBe("INVALID_MONTH");
  await c.load("../../not-an-id");
  expect(c.snapshot().error).toBe("INVALID_RUN_ID");
  expect(fetcher).not.toHaveBeenCalled();
});
it("polls GET only, then stops at a terminal status", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(reply())
    .mockResolvedValueOnce(reply({ state: "COMPLETED", progress: { current: 5, total: 5, percent: 100 } }));
  const c = controller(fetcher);
  await c.load(SYNTHETIC_JOB_ID);
  await vi.advanceTimersByTimeAsync(2001);
  expect(c.snapshot().job?.state).toBe("COMPLETED");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.every((call) => call[1].method === "GET")).toBe(true);
});
it("keeps the last confirmed progress during a network failure and bounds retries", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(reply({ state: "EXTRACTING", progress: { current: 1, total: 5, percent: 20 } }))
    .mockRejectedValue(new Error("SECRET socket detail"));
  const c = controller(fetcher);
  await c.load(SYNTHETIC_JOB_ID);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(c.snapshot()).toMatchObject({
    stale: true,
    pollingStopped: true,
    error: "NETWORK_UNAVAILABLE",
    job: { progress: { percent: 20 } },
  });
  expect(fetcher).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetcher).toHaveBeenCalledTimes(4);
});
it.each([
  [401, "PREDICTION_UNAUTHENTICATED"],
  [403, "PREDICTION_ACCESS_DENIED"],
  [404, "PREDICTION_JOB_NOT_FOUND"],
])("does not retry authorization/not-found responses: %s", async (status, code) => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "BLOCKED", code }, { status }));
  const c = controller(fetcher);
  await c.load(SYNTHETIC_JOB_ID);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(c.snapshot().error).toBe(code);
});
it("rejects wrong run identity and publication authorization", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(reply({ runId: "22222222-2222-4222-8222-222222222222" }))
    .mockResolvedValueOnce(Response.json({ ...syntheticJob(), publicationAuthorized: true }));
  const c = controller(fetcher);
  await c.load(SYNTHETIC_JOB_ID);
  expect(c.snapshot().error).toBe("RESPONSE_INVALID");
  expect(c.snapshot().job).toBeNull();
  await c.load(SYNTHETIC_JOB_ID);
  expect(c.snapshot().error).toBe("RESPONSE_INVALID");
});
it("cancels explicitly and stops polling without another launch", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(reply())
    .mockResolvedValueOnce(reply({ state: "CANCELLED", cancelRequestedAt: "2026-10-01T00:00:01Z" }));
  const c = controller(fetcher);
  await c.load(SYNTHETIC_JOB_ID);
  await c.cancel();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetcher.mock.calls[1][0]).toBe(`/api/prediction/runs/${SYNTHETIC_JOB_ID}/cancel`);
  expect(fetcher.mock.calls[1][1].method).toBe("POST");
  expect(c.snapshot().job?.state).toBe("CANCELLED");
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("a viewer can read but cannot cancel", async () => {
  const fetcher = vi.fn().mockResolvedValue(reply());
  const c = controller(fetcher, { canRead: true, canLaunch: false, canCancel: false, blockers: [] });
  await c.load(SYNTHETIC_JOB_ID);
  await c.cancel();
  expect(c.snapshot().error).toBe("PREDICTION_ACCESS_DENIED");
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("ignores stale replies after selecting another run", async () => {
  let first: ((r: Response) => void) | undefined;
  const other = "22222222-2222-4222-8222-222222222222";
  const fetcher = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          first = resolve;
        }),
    )
    .mockResolvedValue(reply({ runId: other }));
  const c = controller(fetcher);
  const pending = c.load(SYNTHETIC_JOB_ID);
  await c.load(other);
  first?.(reply());
  await pending;
  expect(c.snapshot().job?.runId).toBe(other);
});
it("cleans up reads and timers on unmount/disposal", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockResolvedValue(reply());
  const c = controller(fetcher);
  await c.load(SYNTHETIC_JOB_ID);
  c.dispose();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
});
it("elapsed time never changes the confirmed progress or invents a payment", () => {
  const job = syntheticJob({ startedAt: "2026-10-01T00:00:00Z", finishedAt: "2026-10-01T00:00:12Z" });
  expect(elapsedSeconds(job, Date.parse("2026-10-01T00:10:00Z"))).toBe(12);
  expect(elapsedSeconds(syntheticJob(), Date.now())).toBeNull();
  expect(job.progress.percent).toBe(0);
});

it("refuses unexpected label fields or inconsistent progress in job metadata", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ status: "OK", ...syntheticJob(), datePaid: "2026-10-01" }))
    .mockResolvedValueOnce(reply({ progress: { current: 1, total: 5, percent: 99 } }));
  const c = controller(fetcher);
  await c.load(SYNTHETIC_JOB_ID);
  expect(c.snapshot().error).toBe("RESPONSE_INVALID");
  expect(c.snapshot().job).toBeNull();
  await c.load(SYNTHETIC_JOB_ID);
  expect(c.snapshot().error).toBe("RESPONSE_INVALID");
});
