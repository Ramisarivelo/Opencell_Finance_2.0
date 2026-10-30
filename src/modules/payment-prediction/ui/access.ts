import "server-only";
import { hasRole, type Role } from "@/lib/core/roles";
import { booleanEnv } from "@/lib/server/env";
import type { WorkspaceAccess } from "./model";
/** Independent presentation flag. It never enables APIs, a worker or the menu. */
export function predictionWorkspaceEnabled(): boolean {
  try {
    return booleanEnv("PAYMENT_PREDICTION_WORKSPACE_ENABLED", false);
  } catch {
    return false;
  }
}
/**
 * INT06 does not certify a release. Replace these explicit pending gates only
 * after the approved engine/target-worker evidence has actually been accepted.
 */
export function workspaceAccess(role: Role | null): WorkspaceAccess {
  let backend = false;
  let pilot = false;
  try {
    backend = booleanEnv("PAYMENT_PREDICTION_ENABLED", false);
    pilot = booleanEnv("PAYMENT_PREDICTION_PILOT_MODE", false);
  } catch {
    /* fail closed */
  }
  return {
    canSignTechnical: hasRole(role, "admin"),
    canRead: hasRole(role, "viewer"),
    canCancel: hasRole(role, "editor"),
    canLaunch: backend && pilot && hasRole(role, "editor"),
    blockers: [
      ...(!pilot ? ["MODEL_APPROVAL_PENDING"] : []),
      ...(!pilot ? ["WORKER_TARGET_VALIDATION_PENDING"] : []),
      ...(!backend ? ["BACKEND_DISABLED"] : []),
      ...(!hasRole(role, "editor") ? ["READ_ONLY"] : []),
    ],
  };
}
