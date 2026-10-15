import "server-only";
import { auth } from "@/auth";
import { authBypassEnabled } from "./env";

export type CurrentUser = { id: string; name: string; email: string };

const DEV_USER: CurrentUser = {
  id: "dev-user",
  name: "Développeur local",
  email: "dev@localhost",
};

/** Utilisateur connecté ou `null`. */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  if (authBypassEnabled()) return DEV_USER;
  const session = await auth();
  const user = session?.user;
  if (!user?.email) return null;
  return { id: user.id ?? user.email, name: user.name ?? user.email, email: user.email };
}

/**
 * À appeler en tête de chaque Server Action et route API : refuse toute
 * opération sans session. L'e-mail sert d'« acteur » dans les journaux d'audit.
 */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Session expirée : reconnectez-vous.");
  return user;
}
