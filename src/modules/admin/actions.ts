"use server";

import { asc, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { isRole, normalizeEmail, ROLES, type Role } from "@/lib/core/roles";
import { getDb } from "@/lib/db";
import { appUser, auditLog } from "@/lib/db/schema";
import { configuredAdmins, isConfiguredAdmin } from "@/lib/server/access";
import { requireAdmin } from "@/lib/server/session";

export type AccessEntry = {
  email: string;
  name: string | null;
  role: Role;
  createdBy: string;
  createdAt: string;
  /** Administrateur défini par la configuration : non modifiable depuis l'application. */
  locked: boolean;
};

export type AccessState = { entries: AccessEntry[]; me: string };

export async function accessState(): Promise<AccessState> {
  const me = await requireAdmin();
  const rows = await (await getDb()).select().from(appUser).orderBy(asc(appUser.email));
  const entries: AccessEntry[] = rows
    .filter((row) => isRole(row.role))
    .map((row) => ({
      email: row.email,
      name: row.name,
      role: row.role as Role,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      locked: isConfiguredAdmin(row.email),
    }));
  // Les administrateurs de configuration apparaissent toujours, même sans ligne en base.
  for (const email of configuredAdmins()) {
    if (!entries.some((entry) => entry.email === email)) {
      entries.unshift({ email, name: null, role: "admin", createdBy: "—", createdAt: "", locked: true });
    }
  }
  return { entries, me: normalizeEmail(me.email) };
}

const grantSchema = z.object({
  email: z.email().max(254),
  name: z.string().trim().max(120).optional(),
  role: z.enum(ROLES),
});

/** Donne l'accès (ou change le rôle si l'adresse existe déjà). */
export async function grantAccess(input: z.input<typeof grantSchema>): Promise<AccessState> {
  const user = await requireAdmin();
  const t = await getTranslations("access");
  const parsed = grantSchema.safeParse(input);
  if (!parsed.success) throw new Error(t("add.invalid"));
  const email = normalizeEmail(parsed.data.email);
  if (isConfiguredAdmin(email)) throw new Error(t("errors.configured"));
  if (email === normalizeEmail(user.email)) throw new Error(t("errors.selfProtected"));
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(appUser).where(eq(appUser.email, email));
    const row = {
      role: parsed.data.role,
      name: parsed.data.name || before?.name || null,
      updatedBy: user.email,
      updatedAt: new Date(),
    };
    if (before) await tx.update(appUser).set(row).where(eq(appUser.email, email));
    else await tx.insert(appUser).values({ email, createdBy: user.email, ...row });
    await tx.insert(auditLog).values({
      actor: user.email,
      module: "access",
      action: before ? "role.change" : "access.grant",
      entity: "app_user",
      entityId: email,
      before: before ? { role: before.role } : null,
      after: { role: parsed.data.role },
    });
  });
  return accessState();
}

/** Révoque l'accès : la ligne est supprimée, la personne ne peut plus ouvrir l'application. */
export async function revokeAccess(emailInput: string): Promise<AccessState> {
  const user = await requireAdmin();
  const t = await getTranslations("access");
  const email = normalizeEmail(z.string().max(254).parse(emailInput));
  if (isConfiguredAdmin(email)) throw new Error(t("errors.configured"));
  if (email === normalizeEmail(user.email)) throw new Error(t("errors.selfProtected"));
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(appUser).where(eq(appUser.email, email));
    if (!before) throw new Error(t("errors.notFound"));
    await tx.delete(appUser).where(eq(appUser.email, email));
    await tx.insert(auditLog).values({
      actor: user.email,
      module: "access",
      action: "access.revoke",
      entity: "app_user",
      entityId: email,
      before: { role: before.role },
      after: null,
    });
  });
  return accessState();
}
