import { createHash } from "node:crypto";
import { z } from "zod";
import { T15ProtocolSchema } from "./t15-contracts";

const canonicalJson = (value: unknown): string => {
  const normalize = (item: unknown): unknown => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(normalize);
    if (typeof item === "object" && Object.getPrototypeOf(item) === Object.prototype)
      return Object.fromEntries(
        Object.keys(item as Record<string, unknown>)
          .sort()
          .map((key) => [key, normalize((item as Record<string, unknown>)[key])]),
      );
    throw new Error("T15_PROTOCOL_NON_JSON");
  };
  return JSON.stringify(normalize(value));
};
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const envFlag = (name: string, fallback = false) => {
  const value = process.env[name]?.trim().toLowerCase();
  return value === undefined || value === "" ? fallback : value === "true";
};
const Hash = z.string().regex(/^[a-f0-9]{64}$/),
  Ref = z.string().trim().min(3).max(512);
export const ReadinessFactsSchema = z.strictObject({
  int04ArtifactHash: Hash.nullable(),
  int04ApprovalReference: Ref.nullable(),
  int04RealParity: z.boolean(),
  int05WorkerReference: Ref.nullable(),
  int05SharedDatabase: z.boolean(),
  int05TargetSmoke: z.boolean(),
  int09ProtocolReference: Ref.nullable(),
  int09ProspectiveClosures: z.number().int().nonnegative(),
  int09MatureSignedClosures: z.number().int().nonnegative(),
  int09RealT15: z.boolean(),
  applicationTests: z.boolean(),
  typecheck: z.boolean(),
  build: z.boolean(),
  pythonTests: z.boolean(),
  migrationPlanReviewed: z.boolean(),
  rollbackPlan: z.boolean(),
  backendEnabled: z.boolean(),
  workspaceEnabled: z.boolean(),
  publicationAuthorized: z.literal(false),
  moduleActivated: z.literal(false),
});
export type ReadinessFacts = z.infer<typeof ReadinessFactsSchema>;
export const ReadinessSchema = z.strictObject({
  task: z.literal("INT10"),
  status: z.enum(["BLOCKED", "READY_FOR_AUTHORIZED_ACTIVATION"]),
  publicationAuthorized: z.literal(false),
  moduleActivated: z.literal(false),
  canLaunch: z.literal(false),
  checks: z.strictObject({
    int04: z.boolean(),
    int05: z.boolean(),
    int09: z.boolean(),
    application: z.boolean(),
    operations: z.boolean(),
  }),
  blockers: z.array(z.string().regex(/^[A-Z0-9_]{3,128}$/)),
  warnings: z.array(z.string()),
  runbook: z.strictObject({
    steps: z.array(z.string()),
    rollbackAvailable: z.boolean(),
    requiresExplicitAuthorization: z.literal(true),
  }),
});
export type Readiness = z.infer<typeof ReadinessSchema>;
export function evaluateReadiness(raw: ReadinessFacts): Readiness {
  const f = ReadinessFactsSchema.parse(raw),
    b: string[] = [],
    w: string[] = [];
  const int04 = !!f.int04ArtifactHash && f.int04RealParity;
  if (!f.int04ArtifactHash) b.push("INT04_MANIFEST_MISSING");
  if (!f.int04ApprovalReference) w.push("INT04_APPROVAL_REFERENCE_NOT_REQUIRED_FOR_PILOT");
  if (!f.int04RealParity) b.push("INT04_REAL_PARITY_PENDING");
  const int05 = f.int05SharedDatabase && f.int05TargetSmoke;
  if (!f.int05WorkerReference) w.push("INT05_WORKER_REFERENCE_NOT_REQUIRED_FOR_PILOT");
  if (!f.int05SharedDatabase) b.push("INT05_SHARED_DATABASE_PENDING");
  if (!f.int05TargetSmoke) b.push("INT05_TARGET_SMOKE_PENDING");
  const int09 =
    !!f.int09ProtocolReference &&
    f.int09ProspectiveClosures >= 3 &&
    f.int09MatureSignedClosures >= 3 &&
    f.int09RealT15;
  // T15 is optional for the pilot. It remains a later reliability/publication control.
  if (!f.int09ProtocolReference) w.push("T15_OPTIONAL_PROTOCOL_NOT_CONFIGURED");
  if (f.int09ProspectiveClosures < 3) w.push("T15_OPTIONAL_THREE_CLOSURES_NOT_AVAILABLE");
  if (f.int09MatureSignedClosures < 3) w.push("T15_OPTIONAL_MATURE_CLOSURES_NOT_AVAILABLE");
  if (!f.int09RealT15) w.push("T15_OPTIONAL_REAL_RECONCILIATION_PENDING");
  const app = f.applicationTests && f.typecheck && f.build && f.pythonTests;
  if (!f.applicationTests) b.push("INT10_APPLICATION_TESTS_PENDING");
  if (!f.typecheck) b.push("INT10_TYPECHECK_PENDING");
  if (!f.build) b.push("INT10_BUILD_PENDING");
  if (!f.pythonTests) b.push("INT10_PYTHON_TESTS_PENDING");
  const ops = f.migrationPlanReviewed && f.rollbackPlan;
  if (!f.migrationPlanReviewed) b.push("INT10_MIGRATION_PLAN_PENDING");
  if (!f.rollbackPlan) b.push("INT10_ROLLBACK_PLAN_PENDING");
  if (f.backendEnabled) w.push("BACKEND_FLAG_ENABLED_REQUIRES_EXPLICIT_AUTHORIZATION");
  if (f.workspaceEnabled) w.push("WORKSPACE_FLAG_ENABLED_REQUIRES_EXPLICIT_AUTHORIZATION");
  return ReadinessSchema.parse({
    task: "INT10",
    status: b.length ? "BLOCKED" : "READY_FOR_AUTHORIZED_ACTIVATION",
    publicationAuthorized: false,
    moduleActivated: false,
    canLaunch: false,
    checks: { int04, int05, int09, application: app, operations: ops },
    blockers: [...new Set(b)],
    warnings: w,
    runbook: {
      steps: [
        "Vérifier INT04/INT05 pour le pilote ; T15 reste facultatif jusqu'à la validation de fiabilité.",
        "Relire le plan SQL et tester l'infrastructure cible.",
        "Exécuter build, tests applicatifs et Python.",
        "Faire signer le procès-verbal technique et métier.",
        "Autoriser séparément backend puis interface.",
        "Surveiller le premier run et conserver le rollback.",
      ],
      rollbackAvailable: f.rollbackPlan,
      requiresExplicitAuthorization: true,
    },
  });
}
export function factsFromEnvironment(overrides: Partial<ReadinessFacts> = {}): ReadinessFacts {
  const e = (k: string) => process.env[k]?.trim() || null,
    h = e("PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256"),
    protocolReference = e("PAYMENT_PREDICTION_T15_APPROVAL_REFERENCE");
  let protocolConfigured = false;
  try {
    const protocol = T15ProtocolSchema.parse(
      JSON.parse(process.env.PAYMENT_PREDICTION_T15_PROTOCOL_JSON ?? ""),
    );
    protocolConfigured =
      sha256(canonicalJson(protocol)) === process.env.PAYMENT_PREDICTION_T15_PROTOCOL_SHA256?.trim();
  } catch {
    protocolConfigured = false;
  }
  return ReadinessFactsSchema.parse({
    int04ArtifactHash: h && /^[a-f0-9]{64}$/.test(h) ? h : null,
    int04ApprovalReference: e("PAYMENT_PREDICTION_INT04_APPROVAL_REFERENCE"),
    int04RealParity: envFlag("PAYMENT_PREDICTION_INT04_REAL_PARITY"),
    int05WorkerReference: e("PAYMENT_PREDICTION_INT05_WORKER_REFERENCE"),
    int05SharedDatabase: Boolean(process.env.DATABASE_URL?.trim()),
    int05TargetSmoke: envFlag("PAYMENT_PREDICTION_INT05_TARGET_SMOKE"),
    int09ProtocolReference: protocolConfigured ? protocolReference : null,
    int09ProspectiveClosures: 0,
    int09MatureSignedClosures: 0,
    int09RealT15: false,
    applicationTests: envFlag("PAYMENT_PREDICTION_APPLICATION_TESTS"),
    typecheck: envFlag("PAYMENT_PREDICTION_TYPECHECK"),
    build: envFlag("PAYMENT_PREDICTION_BUILD"),
    pythonTests: envFlag("PAYMENT_PREDICTION_PYTHON_TESTS"),
    migrationPlanReviewed: envFlag("PAYMENT_PREDICTION_MIGRATION_PLAN_REVIEWED"),
    rollbackPlan: envFlag("PAYMENT_PREDICTION_ROLLBACK_PLAN", true),
    backendEnabled: process.env.PAYMENT_PREDICTION_ENABLED === "true",
    workspaceEnabled: process.env.PAYMENT_PREDICTION_WORKSPACE_ENABLED === "true",
    publicationAuthorized: false,
    moduleActivated: false,
    ...overrides,
  });
}
