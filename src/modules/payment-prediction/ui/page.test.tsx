import { afterEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock("@/lib/server/session", () => ({ getCurrentUser: session.user }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));

import Page from "@/app/(app)/prediction/page";
import { ComingSoon } from "@/components/shell/coming-soon";
import { MODULES } from "@/modules/registry";
import { predictionWorkspaceEnabled, workspaceAccess } from "./access";
import { PredictionWorkspace } from "./workspace";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it.each([
  "false",
  "bad-value",
])("keeps ComingSoon with presentation flag %s and never reads data", async (value) => {
  vi.stubEnv("PAYMENT_PREDICTION_WORKSPACE_ENABLED", value);
  expect(predictionWorkspaceEnabled()).toBe(false);
  const result = await Page({});
  expect(result.type).toBe(ComingSoon);
  expect(session.user).not.toHaveBeenCalled();
});
it("renders the workspace only behind its separate presentation flag, with launch still blocked", async () => {
  vi.stubEnv("PAYMENT_PREDICTION_WORKSPACE_ENABLED", "true");
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "true");
  session.user.mockResolvedValue({ role: "editor" });
  const result = await Page({
    searchParams: Promise.resolve({ runId: "11111111-1111-4111-8111-111111111111" }),
  });
  expect(result.type).toBe(PredictionWorkspace);
  expect(result.props.access).toMatchObject({ canRead: true, canCancel: true, canLaunch: false });
  expect(result.props.access.blockers).toContain("MODEL_APPROVAL_PENDING");
  expect(result.props.initialRunId).toBeDefined();
  expect(MODULES.find((module) => module.key === "prediction")?.status).toBe("soon");
});
it("never infers model approval from a backend toggle or missing identity", () => {
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "true");
  expect(workspaceAccess("admin").canLaunch).toBe(false);
  expect(workspaceAccess("viewer")).toMatchObject({ canRead: true, canCancel: false, canLaunch: false });
  expect(workspaceAccess(null)).toMatchObject({ canRead: false, canCancel: false, canLaunch: false });
});
