import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ db: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: mocks.db }));
vi.mock("@/lib/server/session", () => ({ getCurrentUser: mocks.user }));

import { POST as cancel } from "@/app/api/prediction/runs/[runId]/cancel/route";
import { GET as read } from "@/app/api/prediction/runs/[runId]/route";
import { POST as create } from "@/app/api/prediction/runs/route";
import { readJson } from "./http";

const client = new PGlite();
const editor = { email: "editor@synthetic.example", role: "editor" };
const origin = "https://synthetic.invalid";
const context = (runId: string) => ({ params: Promise.resolve({ runId }) });
function request(value: unknown = { closingDate: "2026-09-30" }, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/prediction/runs`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(value),
  });
}
async function job() {
  const response = await create(request());
  expect([200, 202]).toContain(response.status);
  return (await response.json()) as { runId: string; attempts: number };
}
beforeAll(async () => {
  const db = drizzle({ client, casing: "snake_case" });
  await migrate(db, { migrationsFolder: "drizzle" });
  // Sources minimales en base : la mise en file lit leur identité (instantané et publication).
  await client.exec(`
    insert into fact_revenue_snapshot (fetched_by, dataset_id, row_count)
      values ('test@synthetic.example', 'SYNTHETIC', 0);
    insert into billing_revenue_run (id, created_by, closing_month, source_kind, source_ref, options, status)
      values ('22222222-2222-4222-8222-222222222222', 'test@synthetic.example', '2026-09', 'import',
        'synthetic.xlsx', '{}', 'active');
    insert into billing_revenue_line (run_id, line_no, scenario)
      values ('22222222-2222-4222-8222-222222222222', 1, 'BC');`);
  mocks.db.mockResolvedValue(db);
}, 30_000);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue(editor);
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "true");
  vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "SYNTHETIC-API");
  for (const key of ["MODEL", "RULES", "FEATURE"])
    vi.stubEnv(`PAYMENT_PREDICTION_${key}_VERSION`, "SYNTHETIC");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});

it("returns 202 without extraction, then reuses the same durable job", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("NETWORK_MUST_NOT_RUN_IN_API"));
  try {
    const first = await create(request());
    expect(first.status).toBe(202);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    const value = await first.json();
    const second = await create(request());
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      runId: value.runId,
      reused: true,
      attempts: 0,
      publicationAuthorized: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});
it("refreshing GET never claims or recalculates a job", async () => {
  const value = await job();
  mocks.user.mockResolvedValue({ ...editor, role: "viewer" });
  for (let n = 0; n < 3; n++) {
    const response = await read(request(), context(value.runId));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      state: "QUEUED",
      attempts: 0,
      publicationAuthorized: false,
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  }
});
it.each([
  null,
  { ...editor, role: null },
  { ...editor, role: "viewer" },
])("refuses unauthorized launches before DB access: %j", async (user) => {
  mocks.user.mockResolvedValue(user);
  const response = await create(request());
  expect(response.status).toBe(user ? 403 : 401);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("keeps module disabled by default", async () => {
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "false");
  const response = await create(request());
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "PREDICTION_MODULE_DISABLED" });
  expect(mocks.db).not.toHaveBeenCalled();
});
it.each([
  [{ closingDate: "2026-09-29" }, {}, 400],
  [{ closingDate: "2026-09-30", scopeId: "attacker" }, {}, 400],
  [{ closingDate: "2026-09-30", modelVersion: "attacker" }, {}, 400],
  [{ closingDate: "2026-09-30" }, { origin: "https://other.invalid" }, 403],
  [{ closingDate: "2026-09-30" }, { "content-type": "text/plain" }, 415],
  [{ padding: "x".repeat(5000) }, {}, 413],
])("validates origin, body and server-owned fields", async (body, headers, status) => {
  expect((await create(request(body, headers))).status).toBe(status);
});
it("scopes reads and cancellation; viewers cannot cancel", async () => {
  const value = await job();
  vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "ANOTHER-SYNTHETIC-SCOPE");
  expect((await read(request(), context(value.runId))).status).toBe(404);
  expect((await cancel(request(), context(value.runId))).status).toBe(404);
  vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "SYNTHETIC-API");
  mocks.user.mockResolvedValue({ ...editor, role: "viewer" });
  expect((await cancel(request(), context(value.runId))).status).toBe(403);
  mocks.user.mockResolvedValue(editor);
  expect((await cancel(request(), context(value.runId))).status).toBe(200);
  expect((await cancel(request(), context(value.runId))).status).toBe(409);
});
it("refuses invalid ids and hides internal errors", async () => {
  expect((await read(request(), context("invalid"))).status).toBe(400);
  mocks.db.mockRejectedValueOnce(new Error("SECRET database path and credential"));
  const response = await read(request(), context("11111111-1111-4111-8111-111111111111"));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    status: "BLOCKED",
    code: "PREDICTION_INTERNAL_ERROR",
    publicationAuthorized: false,
  });
});
it("bounds a stalled body read", async () => {
  vi.useFakeTimers();
  try {
    const stream = new ReadableStream({ start() {} });
    const req = new Request(origin, {
      method: "POST",
      body: stream,
      duplex: "half",
      headers: { "content-type": "application/json" },
    } as RequestInit);
    const result = expect(readJson(req, 4096)).rejects.toMatchObject({
      code: "PREDICTION_BODY_TIMEOUT",
      status: 408,
    });
    await vi.advanceTimersByTimeAsync(5001);
    await result;
  } finally {
    vi.useRealTimers();
  }
});
