// Applique les migrations Drizzle (dossier drizzle/) sur la base Neon avant le build Vercel.
// Sans DATABASE_URL (build local), rien n'est fait : PGlite reçoit le schéma au démarrage.
import { execSync } from "node:child_process";

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  if (process.env.VERCEL) throw new Error("DATABASE_URL requis sur Vercel : connectez Neon avant le build.");
  console.log("[migrate] DATABASE_URL absent : migrations ignorées.");
  process.exit(0);
}
execSync("pnpm exec drizzle-kit migrate", { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
