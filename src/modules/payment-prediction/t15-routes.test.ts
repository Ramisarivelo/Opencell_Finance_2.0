import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  db: vi.fn(),
  read: vi.fn(),
  register: vi.fn(),
  reconcile: vi.fn(),
  sign: vi.fn(),
  archives: vi.fn(),
}));
vi.mock("@/lib/server/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/lib/db", () => ({ getDb: mocks.db }));
vi.mock("./private-archives", () => ({ predictionArchivesFromEnvironment: mocks.archives }));
vi.mock("./t15-monitoring", () => ({
  readT15Monitoring: mocks.read,
  registerT15: mocks.register,
  reconcileT15Run: mocks.reconcile,
  signT15Batch: mocks.sign,
}));

import { POST as reconcile } from "@/app/api/prediction/runs/[runId]/monitoring/reconcile/route";
import { POST as register } from "@/app/api/prediction/runs/[runId]/monitoring/register/route";
import { GET } from "@/app/api/prediction/runs/[runId]/monitoring/route";
import { POST as sign } from "@/app/api/prediction/runs/[runId]/monitoring/sign/route";

const id = "11111111-1111-4111-8111-111111111111",
  ctx = () => ({ params: Promise.resolve({ runId: id }) });
const post = (body: unknown, origin = "https://synthetic.invalid") =>
  new Request("https://synthetic.invalid/monitoring", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "SYNTHETIC");
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "false");
  mocks.user.mockResolvedValue({ email: "editor@synthetic.example", role: "editor" });
  mocks.db.mockResolvedValue("DB");
  mocks.read.mockResolvedValue({ publicationAuthorized: false, reliabilityValidated: false });
});
afterEach(() => vi.unstubAllEnvs());
it("serves a private paginated read without enabling the module", async () => {
  mocks.user.mockResolvedValue({ email: "viewer@synthetic.example", role: "viewer" });
  const r = await GET(new Request("https://synthetic.invalid/monitoring?page=2&pageSize=25"), ctx());
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.read).toHaveBeenCalledWith(
    "DB",
    "SYNTHETIC",
    expect.objectContaining({ role: "viewer" }),
    id,
    2,
    25,
  );
  expect((await r.json()).reliabilityValidated).toBe(false);
});
it.each([
  "scopeId=other",
  "page=0",
  "page=1&page=2",
  "pageSize=10000",
])("rejects invalid query %s before DB access", async (query) => {
  expect((await GET(new Request(`https://synthetic.invalid/monitoring?${query}`), ctx())).status).toBe(400);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("denies unauthenticated reads before database access", async () => {
  mocks.user.mockResolvedValue(null);
  expect((await GET(new Request("https://synthetic.invalid/monitoring"), ctx())).status).toBe(401);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("records an explicit register action then rereads the scoped view", async () => {
  const r = await register(post({ acknowledgeNoPublication: true }), ctx());
  expect(r.status).toBe(200);
  expect(mocks.register).toHaveBeenCalledWith(
    "DB",
    "SYNTHETIC",
    expect.objectContaining({ role: "editor" }),
    id,
    { acknowledgeNoPublication: true },
    undefined,
  );
});
it("denies viewer register requests and foreign origins", async () => {
  mocks.user.mockResolvedValue({ email: "viewer@synthetic.example", role: "viewer" });
  expect((await register(post({ acknowledgeNoPublication: true }), ctx())).status).toBe(403);
  mocks.user.mockResolvedValue({ email: "editor@synthetic.example", role: "editor" });
  expect(
    (await register(post({ acknowledgeNoPublication: true }, "https://evil.invalid"), ctx())).status,
  ).toBe(403);
  expect(mocks.db).not.toHaveBeenCalled();
});
it.each([
  { mode: "PROSPECTIVE_CANDIDATE" },
  { createdAt: "2026-09-30T12:00:00Z" },
  { publicationAuthorized: true },
])("rejects forged register evidence %j", async (extra) => {
  expect((await register(post({ acknowledgeNoPublication: true, ...extra }), ctx())).status).toBe(400);
  expect(mocks.register).not.toHaveBeenCalled();
});
it("accepts an observation job reference but not a supplied payment date", async () => {
  const body = { requestId: id, observationJobId: id, links: [], acknowledgeNoPublication: true };
  expect((await reconcile(post(body), ctx())).status).toBe(200);
  expect(mocks.reconcile).toHaveBeenCalled();
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ email: "editor@synthetic.example", role: "editor" });
  expect((await reconcile(post({ ...body, observedPaidDate: "2026-11-01" }), ctx())).status).toBe(400);
  expect(mocks.reconcile).not.toHaveBeenCalled();
});
it("rejects oversized observation requests before DB access", async () => {
  const r = new Request("https://synthetic.invalid/monitoring", {
    method: "POST",
    headers: {
      origin: "https://synthetic.invalid",
      "content-type": "application/json",
      "content-length": "650001",
    },
    body: "{}",
  });
  expect((await reconcile(r, ctx())).status).toBe(413);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("accepts only a signature reference and statement, never a caller's identity or signed date", async () => {
  const body = {
    requestId: id,
    batchId: id,
    reportHash: "a".repeat(64),
    kind: "BUSINESS",
    statement: "SYNTHETIC evidence reviewed",
    acknowledgeNoPublication: true,
  };
  expect((await sign(post(body), ctx())).status).toBe(200);
  expect(mocks.sign).toHaveBeenCalledWith(
    "DB",
    "SYNTHETIC",
    expect.objectContaining({ email: "editor@synthetic.example" }),
    id,
    body,
  );
  expect(
    (await sign(post({ ...body, signedAt: "2026-01-01T00:00:00Z", actor: "admin@evil.invalid" }), ctx()))
      .status,
  ).toBe(400);
});
it("does not reveal archive paths or private source data on failure", async () => {
  mocks.read.mockRejectedValue(new Error("SECRET private path"));
  const r = await GET(new Request("https://synthetic.invalid/monitoring"), ctx());
  expect(r.status).toBe(500);
  expect(JSON.stringify(await r.json())).not.toContain("SECRET");
});
