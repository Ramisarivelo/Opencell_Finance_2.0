import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  db: vi.fn(),
  read: vi.fn(),
  submit: vi.fn(),
  export: vi.fn(),
  archives: vi.fn(),
}));
vi.mock("@/lib/server/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/lib/db", () => ({ getDb: mocks.db }));
vi.mock("./review", () => ({ readReview: mocks.read, submitReview: mocks.submit }));
vi.mock("./report-export", () => ({ exportPredictionReport: mocks.export }));
vi.mock("./private-archives", () => ({ predictionArchivesFromEnvironment: mocks.archives }));

import { GET as download } from "@/app/api/prediction/runs/[runId]/export/route";
import { GET, POST } from "@/app/api/prediction/runs/[runId]/review/route";

const id = "11111111-1111-4111-8111-111111111111",
  context = () => ({ params: Promise.resolve({ runId: id }) });
const body = {
  requestId: id,
  expectedReviewId: null,
  evidenceHash: "a".repeat(64),
  decision: "APPROVED",
  reason: "SYNTHETIC valid reason",
  acknowledgeNoPublication: true,
};
const request = (override: Record<string, unknown> = {}) =>
  new Request("https://synthetic.invalid/review", {
    method: "POST",
    headers: { origin: "https://synthetic.invalid", "content-type": "application/json" },
    body: JSON.stringify({ ...body, ...override }),
  });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "SYNTHETIC");
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "false");
  mocks.user.mockResolvedValue({ role: "editor", email: "test@synthetic.example" });
  mocks.db.mockResolvedValue("DB");
  mocks.read.mockResolvedValue({ publicationAuthorized: false });
  mocks.submit.mockResolvedValue({ publicationAuthorized: false });
  mocks.export.mockResolvedValue({
    bytes: Buffer.from("SYNTHETIC"),
    exportId: id,
    sha256: "b".repeat(64),
    filename: "forecast-brouillon.xlsx",
  });
});
afterEach(() => vi.unstubAllEnvs());
it("authenticates GET review and never activates prediction", async () => {
  const r = await GET(new Request("https://synthetic.invalid/review"), context());
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("private, no-store");
  expect((await r.json()).publicationAuthorized).toBe(false);
});
it("accepts same-origin editor review only with explicit acknowledgment", async () => {
  const r = await POST(request(), context());
  expect(r.status).toBe(200);
  expect(mocks.submit).toHaveBeenCalledWith(
    "DB",
    "SYNTHETIC",
    expect.objectContaining({ role: "editor" }),
    id,
    body,
  );
});
it.each([
  null,
  { role: null, email: "none@synthetic.example" },
  { role: "viewer", email: "viewer@synthetic.example" },
])("denies review without an editor %j", async (user) => {
  mocks.user.mockResolvedValue(user);
  expect((await POST(request(), context())).status).toBe(user ? 403 : 401);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("rejects cross-origin submission before touching the database", async () => {
  const r = new Request("https://synthetic.invalid/review", {
    method: "POST",
    headers: { origin: "https://evil.invalid" },
  });
  expect((await POST(r, context())).status).toBe(403);
  expect(mocks.db).not.toHaveBeenCalled();
});
it.each([
  { acknowledgeNoPublication: false },
  { reason: "short" },
  { actor: "admin@evil.invalid" },
  { manualExpectedPaymentDate: "2026-11-01" },
])("refuses invalid/extra payload %j", async (change) => {
  expect((await POST(request(change), context())).status).toBe(400);
  expect(mocks.submit).not.toHaveBeenCalled();
});
it("rejects oversized review bodies", async () => {
  const r = new Request("https://synthetic.invalid/review", {
    method: "POST",
    headers: {
      origin: "https://synthetic.invalid",
      "content-type": "application/json",
      "content-length": "13000",
    },
    body: "{}",
  });
  expect((await POST(r, context())).status).toBe(413);
});
it("returns a private xlsx with a safe filename, export ID and content digest", async () => {
  mocks.user.mockResolvedValue({ role: "viewer", email: "viewer@synthetic.example" });
  const r = await download(new Request("https://synthetic.invalid/export?scenario=SF&page=2"), context());
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("spreadsheetml.sheet");
  expect(r.headers.get("content-disposition")).toBe('attachment; filename="forecast-brouillon.xlsx"');
  expect(r.headers.get("x-content-sha256")).toBe("b".repeat(64));
  expect(r.headers.get("cache-control")).toBe("private, no-store");
});
it("rejects invalid export filters", async () => {
  expect(
    (await download(new Request("https://synthetic.invalid/export?scenario=SF&scenario=BC"), context()))
      .status,
  ).toBe(400);
  expect(mocks.export).not.toHaveBeenCalled();
});
it("denies an unauthenticated export before key loading", async () => {
  mocks.user.mockResolvedValue(null);
  expect((await download(new Request("https://synthetic.invalid/export"), context())).status).toBe(401);
  expect(mocks.archives).not.toHaveBeenCalled();
});
it("does not leak archive key or private path errors", async () => {
  mocks.export.mockRejectedValue(new Error("SECRET archive path"));
  const r = await download(new Request("https://synthetic.invalid/export"), context());
  expect(r.status).toBe(500);
  expect(JSON.stringify(await r.json())).not.toContain("SECRET");
});
