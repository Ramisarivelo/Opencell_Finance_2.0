import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/lib/server/session", () => ({ requireUser: vi.fn(), getCurrentUser: vi.fn() }));

import { getDb } from "@/lib/db";
import { requireUser } from "@/lib/server/session";
import { configuredPredictionRepository } from "./repository-server";

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});
describe("INT03 lazy server wiring", () => {
  it("requires a real server session before even opening a database", async () => {
    vi.mocked(requireUser).mockRejectedValue(new Error("DENIED"));
    await expect(configuredPredictionRepository()).rejects.toThrow("DENIED");
    expect(getDb).not.toHaveBeenCalled();
  });
  it("refuses missing scope and missing key without a database connection", async () => {
    vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "");
    await expect(configuredPredictionRepository()).rejects.toThrow("PREDICTION_SCOPE_NOT_CONFIGURED");
    vi.stubEnv("PAYMENT_PREDICTION_SCOPE_ID", "SYNTHETIC-SCOPE");
    vi.stubEnv("PAYMENT_PREDICTION_ARCHIVE_ACTIVE_KEY_ID", "");
    vi.stubEnv("PAYMENT_PREDICTION_ARCHIVE_KEYS_JSON", "");
    await expect(configuredPredictionRepository()).rejects.toThrow("ARCHIVE_KEY_NOT_CONFIGURED");
    expect(getDb).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
