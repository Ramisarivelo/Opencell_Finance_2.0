import { afterEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock("@/lib/server/session", () => ({ getCurrentUser: session.user }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));

import Page from "@/app/(app)/prediction/page";
import { MODULES } from "@/modules/registry";
import { ClientCalculationWorkspace } from "./calculation-workspace";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it("keeps the calculator independent of legacy flags and marks the module live", async () => {
  vi.stubEnv("PAYMENT_PREDICTION_WORKSPACE_ENABLED", "false");
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "false");
  session.user.mockResolvedValue({ role: "editor" });
  const result = await Page();
  expect(result.type).toBe(ClientCalculationWorkspace);
  expect(result.props.canCalculate).toBe(true);
  expect(result.props.initialMonth).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  expect(MODULES.find((module) => module.key === "prediction")?.status).toBe("live");
});
it.each(["viewer", null] as const)("shows the page read-only for role %s", async (role) => {
  session.user.mockResolvedValue(role === null ? null : { role });
  const result = await Page();
  expect(result.type).toBe(ClientCalculationWorkspace);
  expect(result.props.canCalculate).toBe(false);
});
