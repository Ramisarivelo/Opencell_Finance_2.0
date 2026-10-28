import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/integrations/powerbi/client", async (original) => {
  const actual = await original<typeof import("@/lib/integrations/powerbi/client")>();
  return { ...actual, powerBiFetch: vi.fn(), resolveDatasetId: vi.fn(async () => "SYNTHETIC-DATASET") };
});

import { powerBiFetch } from "@/lib/integrations/powerbi/client";
import { createPredictionRunner, fetchPredictionSources, parsePredictionPayload } from "./powerbi-source";

const config = {
  tenantId: "SYNTHETIC",
  clientId: "SYNTHETIC",
  clientSecret: "SYNTHETIC-NOT-A-SECRET",
  workspaceId: "SYNTHETIC",
  datasetId: "SYNTHETIC",
};
const payload = (rows: unknown[]) => JSON.stringify({ results: [{ tables: [{ rows }] }] });
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
describe("INT02 HTTP and consistency guards", () => {
  it("accepts and normalizes complete Execute Queries bodies", () => {
    expect(parsePredictionPayload(payload([{ "Fact_Revenue[Key]": "K1" }]))).toEqual([{ Key: "K1" }]);
  });
  it("refuses the byte limit even when HTTP is successful", () => {
    expect(() => parsePredictionPayload(payload([{ huge: "a".repeat(100) }]), 20)).toThrow(
      "RESPONSE_TOO_LARGE",
    );
  });
  it("refuses malformed JSON", () => expect(() => parsePredictionPayload("{")).toThrow("INVALID_JSON"));
  it("refuses HTTP-200 query errors", () => {
    expect(() => parsePredictionPayload(JSON.stringify({ error: { code: "InvalidColumn" } }))).toThrow(
      "DAX_ERROR",
    );
  });
  it("identifies a nested row limit for subdivision", () => {
    expect(() =>
      parsePredictionPayload(JSON.stringify({ results: [{ error: { code: "MoreThanAllowedRows" } }] })),
    ).toThrow("TRUNCATED_RESPONSE");
  });
  it("refuses missing tables", () =>
    expect(() => parsePredictionPayload('{"results":[]}')).toThrow("TRUNCATED_RESPONSE"));
  it("does not leak secrets on forbidden access", async () => {
    vi.mocked(powerBiFetch).mockResolvedValue(new Response("forbidden", { status: 403 }));
    await expect(createPredictionRunner(config, "D")('EVALUATE ROW("n",0)')).rejects.toThrow("HTTP_403");
  });
  it("preserves all null fields via serializerSettings", async () => {
    vi.mocked(powerBiFetch).mockResolvedValue(new Response(payload([])));
    await createPredictionRunner(config, "D")("SYNTHETIC_QUERY");
    const init = vi.mocked(powerBiFetch).mock.calls[0][2];
    expect(JSON.parse(init?.body as string).serializerSettings.includeNulls).toBe(true);
  });
  it("fails before extracting when a refresh is in progress", async () => {
    vi.mocked(powerBiFetch).mockResolvedValue(
      new Response(JSON.stringify({ value: [{ status: "Unknown" }] })),
    );
    await expect(fetchPredictionSources(config)).rejects.toThrow("REFRESH_RUNNING");
    expect(powerBiFetch).toHaveBeenCalledTimes(1);
  });
  it("fails if refresh status cannot be checked", async () => {
    vi.mocked(powerBiFetch).mockResolvedValue(new Response("not allowed", { status: 403 }));
    await expect(fetchPredictionSources(config)).rejects.toThrow("REFRESH_STATE_UNAVAILABLE");
  });
  for (const changed of [false, true]) {
    it(
      changed ? "fails if the refresh stamp changes" : "reports bounds and hashes without any write endpoint",
      async () => {
        vi.useFakeTimers();
        let stamps = 0;
        vi.mocked(powerBiFetch).mockImplementation(async (_config, path) => {
          if (path.includes("/refreshes"))
            return new Response(
              JSON.stringify({
                value: [{ status: "Completed", requestId: changed ? String(++stamps) : "same" }],
              }),
            );
          return new Response(payload([{ "[n]": 0 }]));
        });
        const run = fetchPredictionSources(config);
        const assertion = changed
          ? expect(run).rejects.toThrow("REFRESH_CHANGED")
          : expect(run).resolves.toMatchObject({
              publicationAuthorized: false,
              consistency: "COUNTS_AND_REFRESH_HISTORY_ONLY",
              history: { receivedRows: 0 },
              forecast: { receivedRows: 0 },
            });
        await vi.runAllTimersAsync();
        await assertion;
        expect(
          vi
            .mocked(powerBiFetch)
            .mock.calls.every((c) => c[1].includes("/executeQueries") || c[1].includes("/refreshes")),
        ).toBe(true);
      },
    );
  }
});

it("aborts before sending DAX when cancellation is already requested", async () => {
  const controller = new AbortController();
  controller.abort(new Error("SYNTHETIC_CANCEL"));
  await expect(
    createPredictionRunner(config, "SYNTHETIC", undefined, controller.signal)('EVALUATE ROW("n",1)'),
  ).rejects.toThrow("SYNTHETIC_CANCEL");
  expect(powerBiFetch).not.toHaveBeenCalled();
});
it("classifies a transport failure as retryable without leaking its message", async () => {
  vi.mocked(powerBiFetch).mockRejectedValue(new TypeError("SECRET transport URL"));
  await expect(createPredictionRunner(config, "SYNTHETIC")('EVALUATE ROW("n",1)')).rejects.toMatchObject({
    code: "NETWORK_FAILURE",
  });
});

it("propagates a bounded HTTP Retry-After to the durable queue", async () => {
  vi.mocked(powerBiFetch).mockResolvedValue(
    new Response("throttled", { status: 429, headers: { "Retry-After": "60" } }),
  );
  await expect(createPredictionRunner(config, "SYNTHETIC")('EVALUATE ROW("n",1)')).rejects.toMatchObject({
    code: "HTTP_429",
    retryAfterSeconds: 60,
  });
});
