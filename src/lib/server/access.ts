import "server-only";
import { eq } from "drizzle-orm";
import { isRole, normalizeEmail, type Role } from "@/lib/core/roles";
import { getDb } from "@/lib/db";
import { appUser } from "@/lib/db/schema";

/**
 * Administrateurs de secours définis par configuration (`ADMIN_EMAILS`, adresses séparées par des
 * virgules) : ils gardent l'accès même si la table `app_user` est vide ou inaccessible, et ne peuvent
 * être ni rétrogradés ni révoqués depuis l'application.
 */
export function configuredAdmins(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(/[,;\s]+/)
    .map(normalizeEmail)
    .filter(Boolean);
}

export function isConfiguredAdmin(email: string): boolean {
  return configuredAdmins().includes(normalizeEmail(email));
}

/** Rôle effectif d'une adresse : administrateur configuré, sinon ligne de `app_user`, sinon aucun accès. */
export async function resolveRole(email: string): Promise<Role | null> {
  const key = normalizeEmail(email);
  if (isConfiguredAdmin(key)) return "admin";
  const db = await getDb();
  const [row] = await db.select({ role: appUser.role }).from(appUser).where(eq(appUser.email, key)).limit(1);
  return row && isRole(row.role) ? row.role : null;
}
