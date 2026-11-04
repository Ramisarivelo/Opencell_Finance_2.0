// Applique les migrations Drizzle (dossier drizzle/) sur la base Neon avant le build Vercel.
// Sans DATABASE_URL (build local), rien n'est fait : PGlite reçoit le schéma au démarrage.
import { execSync } from "node:child_process";

// Les déploiements de prévisualisation ne migrent jamais : avec une seule branche Neon (production),
// ils partageraient la base de production. Les migrations ne s'appliquent qu'au déploiement de production.
if (process.env.VERCEL_ENV === "preview") {
  console.log("[migrate] Prévisualisation : migrations ignorées (base de production partagée).");
  process.exit(0);
}

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  if (process.env.VERCEL) throw new Error("DATABASE_URL requis sur Vercel : connectez Neon avant le build.");
  console.log("[migrate] DATABASE_URL absent : migrations ignorées.");
  process.exit(0);
}
execSync("pnpm exec drizzle-kit migrate", { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
