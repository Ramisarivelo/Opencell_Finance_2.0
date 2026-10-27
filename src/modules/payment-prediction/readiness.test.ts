import { afterEach, expect, it, vi } from "vitest";
import { evaluateReadiness, factsFromEnvironment } from "./readiness";

const base = {
  int04ArtifactHash: "a".repeat(64),
  int04ApprovalReference: "APPROVAL-INT04",
  int04RealParity: true,
  int05WorkerReference: "WORKER-INT05",
  int05SharedDatabase: true,
  int05TargetSmoke: true,
  int09ProtocolReference: "T15-APPROVAL",
  int09ProspectiveClosures: 3,
  int09MatureSignedClosures: 3,
  int09RealT15: true,
  applicationTests: true,
  typecheck: true,
  build: true,
  pythonTests: true,
  migrationPlanReviewed: true,
  rollbackPlan: true,
  backendEnabled: false,
  workspaceEnabled: false,
  publicationAuthorized: false,
  moduleActivated: false,
} as const;
afterEach(() => vi.unstubAllEnvs());
it("blocks missing evidence", () => {
  const r = evaluateReadiness({ ...base, int04RealParity: false, int09RealT15: false });
  expect(r.status).toBe("BLOCKED");
  expect(r.canLaunch).toBe(false);
  expect(r.blockers).toEqual(expect.arrayContaining(["INT04_REAL_PARITY_PENDING", "INT09_REAL_T15_PENDING"]));
});
it("never activates when hypothetical facts pass", () => {
  const r = evaluateReadiness(base);
  expect(r.status).toBe("READY_FOR_AUTHORIZED_ACTIVATION");
  expect(r.publicationAuthorized).toBe(false);
  expect(r.moduleActivated).toBe(false);
  expect(r.canLaunch).toBe(false);
});
it("does not treat flags or hash alone as approval", () => {
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "true");
  vi.stubEnv("PAYMENT_PREDICTION_WORKSPACE_ENABLED", "true");
  vi.stubEnv("PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256", "a".repeat(64));
  const r = evaluateReadiness(factsFromEnvironment());
  expect(r.status).toBe("BLOCKED");
  expect(r.blockers).toEqual(
    expect.arrayContaining([
      "INT04_APPROVAL_REFERENCE_MISSING",
      "INT05_WORKER_REFERENCE_MISSING",
      "INT09_PROTOCOL_REFERENCE_MISSING",
    ]),
  );
  expect(r.warnings).toHaveLength(2);
});
it("requires three mature signed closures", () => {
  const r = evaluateReadiness({ ...base, int09ProspectiveClosures: 2, int09MatureSignedClosures: 1 });
  expect(r.status).toBe("BLOCKED");
  expect(r.blockers).toEqual(
    expect.arrayContaining([
      "INT09_THREE_PROSPECTIVE_CLOSURES_REQUIRED",
      "INT09_MATURE_SIGNED_CLOSURES_REQUIRED",
    ]),
  );
});
