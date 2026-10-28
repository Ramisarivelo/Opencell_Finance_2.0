import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ db: vi.fn(), user: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: mocks.db }));
vi.mock("@/lib/server/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("./results", () => ({ readPredictionResults: mocks.read }));

import { GET } from "@/app/api/prediction/runs/[runId]/results/route";
import { syntheticResults } from "./ui/results-synthetic.test-support";
import { SYNTHETIC_JOB_ID } from "./ui/synthetic-fixtures.test-support";

const context = () => ({ params: Promise.resolve({ runId: SYNTHETIC_JOB_ID }) });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "SYNTHETIC");
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "false");
  mocks.user.mockResolvedValue({ role: "viewer", email: "viewer@synthetic.example" });
  mocks.db.mockResolvedValue("SYNTHETIC_DB");
  mocks.read.mockResolvedValue(syntheticResults());
});
afterEach(() => vi.unstubAllEnvs());
it("reads without enabling the module and returns private no-store data", async () => {
  const result = await GET(
    new Request(
      "https://synthetic.invalid/api/prediction/runs/test/results?scenario=BC&q=Client&page=2&pageSize=50",
    ),
    context(),
  );
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.read).toHaveBeenCalledWith(
    "SYNTHETIC_DB",
    "SYNTHETIC",
    { role: "viewer", email: "viewer@synthetic.example" },
    SYNTHETIC_JOB_ID,
    expect.objectContaining({ scenario: "BC", q: "Client", page: 2, pageSize: 50 }),
  );
  expect((await result.json()).publicationAuthorized).toBe(false);
});
it.each([
  [null, 401],
  [{ email: "test@synthetic.example", role: null }, 403],
])("rejects unauthenticated/ungranted reads before DB access", async (user, status) => {
  mocks.user.mockResolvedValue(user);
  expect((await GET(new Request("https://synthetic.invalid/results"), context())).status).toBe(status);
  expect(mocks.db).not.toHaveBeenCalled();
});
it.each([
  "scopeId=other",
  "modelVersion=other",
  "scenario=XX",
  "pageSize=100000",
  `q=${"a".repeat(121)}`,
  "page=1&page=2",
])("rejects invalid filter %s before DB access", async (query) => {
  const result = await GET(new Request(`https://synthetic.invalid/results?${query}`), context());
  expect(result.status).toBe(400);
  expect(mocks.db).not.toHaveBeenCalled();
  expect(mocks.read).not.toHaveBeenCalled();
});
it("does not expose private error details", async () => {
  mocks.read.mockRejectedValueOnce(new Error("SECRET private archive path"));
  const result = await GET(new Request("https://synthetic.invalid/results"), context());
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({
    status: "BLOCKED",
    code: "PREDICTION_INTERNAL_ERROR",
    publicationAuthorized: false,
  });
});
