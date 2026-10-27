import { z } from "zod";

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
  const int04 = !!f.int04ArtifactHash && !!f.int04ApprovalReference && f.int04RealParity;
  if (!f.int04ArtifactHash) b.push("INT04_MANIFEST_MISSING");
  if (!f.int04ApprovalReference) b.push("INT04_APPROVAL_REFERENCE_MISSING");
  if (!f.int04RealParity) b.push("INT04_REAL_PARITY_PENDING");
  const int05 = !!f.int05WorkerReference && f.int05SharedDatabase && f.int05TargetSmoke;
  if (!f.int05WorkerReference) b.push("INT05_WORKER_REFERENCE_MISSING");
  if (!f.int05SharedDatabase) b.push("INT05_SHARED_DATABASE_PENDING");
  if (!f.int05TargetSmoke) b.push("INT05_TARGET_SMOKE_PENDING");
  const int09 =
    !!f.int09ProtocolReference &&
    f.int09ProspectiveClosures >= 3 &&
    f.int09MatureSignedClosures >= 3 &&
    f.int09RealT15;
  if (!f.int09ProtocolReference) b.push("INT09_PROTOCOL_REFERENCE_MISSING");
  if (f.int09ProspectiveClosures < 3) b.push("INT09_THREE_PROSPECTIVE_CLOSURES_REQUIRED");
  if (f.int09MatureSignedClosures < 3) b.push("INT09_MATURE_SIGNED_CLOSURES_REQUIRED");
  if (!f.int09RealT15) b.push("INT09_REAL_T15_PENDING");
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
        "Vérifier les preuves INT04/INT05/INT09.",
        "Relire le plan SQL et tester l’infrastructure cible.",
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
    h = e("PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256");
  return ReadinessFactsSchema.parse({
    int04ArtifactHash: h && /^[a-f0-9]{64}$/.test(h) ? h : null,
    int04ApprovalReference: e("PAYMENT_PREDICTION_INT04_APPROVAL_REFERENCE"),
    int04RealParity: false,
    int05WorkerReference: e("PAYMENT_PREDICTION_INT05_WORKER_REFERENCE"),
    int05SharedDatabase: !!process.env.DATABASE_URL,
    int05TargetSmoke: false,
    int09ProtocolReference: e("PAYMENT_PREDICTION_T15_APPROVAL_REFERENCE"),
    int09ProspectiveClosures: 0,
    int09MatureSignedClosures: 0,
    int09RealT15: false,
    applicationTests: false,
    typecheck: false,
    build: false,
    pythonTests: false,
    migrationPlanReviewed: false,
    rollbackPlan: true,
    backendEnabled: process.env.PAYMENT_PREDICTION_ENABLED === "true",
    workspaceEnabled: process.env.PAYMENT_PREDICTION_WORKSPACE_ENABLED === "true",
    publicationAuthorized: false,
    moduleActivated: false,
    ...overrides,
  });
}
