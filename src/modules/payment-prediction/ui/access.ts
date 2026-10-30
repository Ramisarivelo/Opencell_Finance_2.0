import "server-only";
import { hasRole, type Role } from "@/lib/core/roles";
import { booleanEnv } from "@/lib/server/env";
import type { WorkspaceAccess } from "./model";

export function predictionWorkspaceEnabled(): boolean {
  try {
    return booleanEnv("PAYMENT_PREDICTION_WORKSPACE_ENABLED", false);
  } catch {
    return false;
  }
}

export function workspaceAccess(role: Role | null): WorkspaceAccess {
  let backend = false;
  try {
    backend = booleanEnv("PAYMENT_PREDICTION_ENABLED", false);
  } catch {
    // Fail closed when the production environment is incomplete.
  }
  return {
    canSignTechnical: hasRole(role, "admin"),
    canRead: hasRole(role, "viewer"),
    canCancel: hasRole(role, "editor"),
    canLaunch: backend && hasRole(role, "editor"),
    blockers: [...(!backend ? ["BACKEND_DISABLED"] : []), ...(!hasRole(role, "editor") ? ["READ_ONLY"] : [])],
  };
}
