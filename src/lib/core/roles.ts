/** Rôles d'accès : lecteur < éditeur < administrateur (chaque rôle inclut les droits des précédents). */
export const ROLES = ["viewer", "editor", "admin"] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/** Le rôle `role` (null = aucun accès) atteint-il au moins le niveau `minimum` ? */
export function hasRole(role: Role | null | undefined, minimum: Role): boolean {
  return !!role && RANK[role] >= RANK[minimum];
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
