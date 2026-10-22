import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createdAt } from "./shared";

/**
 * Accès à l'application : seuls les comptes de cette liste peuvent l'utiliser (en plus d'une
 * connexion Microsoft Entra valide). Révoquer un accès supprime la ligne.
 *
 * - `viewer` : consultation seule ;
 * - `editor` : consultation et modifications ;
 * - `admin` : modifications et gestion des accès.
 */
export const appUser = pgTable("app_user", {
  /** Adresse e-mail Entra, en minuscules. */
  email: text().primaryKey(),
  name: text(),
  role: text().notNull(),
  createdAt: createdAt(),
  createdBy: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedBy: text().notNull(),
});
