import "server-only";
import { cache } from "react";
import { auth } from "@/auth";
import { hasRole, type Role } from "@/lib/core/roles";
import { resolveRole } from "./access";
import { authBypassEnabled } from "./env";

/** `role` vaut `null` pour un compte Microsoft valide à qui aucun accès n'a été donné (ou révoqué). */
export type CurrentUser = { id: string; name: string; email: string; role: Role | null };

const DEV_USER: CurrentUser = {
  id: "dev-user",
  name: "Développeur local",
  email: "dev@localhost",
  role: "admin",
};

// Un seul accès base par requête, même si layout, page et action demandent l'utilisateur.
const roleOf = cache((email: string) => resolveRole(email));

/** Utilisateur connecté (avec son rôle, éventuellement nul) ou `null`. */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  if (authBypassEnabled()) return DEV_USER;
  const session = await auth();
  const user = session?.user;
  if (!user?.email) return null;
  return {
    id: user.id ?? user.email,
    name: user.name ?? user.email,
    email: user.email,
    role: await roleOf(user.email),
  };
}

async function requireRole(minimum: Role): Promise<CurrentUser & { role: Role }> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Session expirée : reconnectez-vous.");
  if (!user.role) throw new Error("Accès non autorisé : demandez l'accès à un administrateur.");
  if (!hasRole(user.role, minimum)) {
    throw new Error(
      minimum === "admin"
        ? "Action réservée aux administrateurs."
        : "Votre accès est en lecture seule : demandez le rôle éditeur à un administrateur.",
    );
  }
  return user as CurrentUser & { role: Role };
}

/**
 * Lecture : toute personne ayant un accès (lecteur, éditeur ou administrateur).
 * À appeler en tête de chaque Server Action et route API de consultation ; l'e-mail sert d'« acteur »
 * dans les journaux d'audit.
 */
export const requireUser = () => requireRole("viewer");

/** Modification : éditeur ou administrateur. À utiliser pour toute action qui écrit des données. */
export const requireEditor = () => requireRole("editor");

/** Gestion des accès : administrateur. */
export const requireAdmin = () => requireRole("admin");
