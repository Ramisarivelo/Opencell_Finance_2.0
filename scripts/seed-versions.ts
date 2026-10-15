/**
 * Charge les classeurs MRR d'un dossier (par défaut `version forecast/`) dans la base du module MRR.
 * Chaque fichier devient un BROUILLON (v1, v2… par mois de clôture), normalisé par l'import du module :
 * mêmes lecteurs que la Base de facturation (v2, v6 à 3 scénarios, format final).
 *
 *   # Aperçu sans écrire (base locale PGlite, ou DATABASE_URL défini) :
 *   pnpm seed:versions --dry-run
 *
 *   # Écriture dans la base principale Neon :
 *   $env:DATABASE_URL = "<chaîne de connexion directe>"   # PowerShell
 *   pnpm seed:versions
 *
 * Le script est idempotent : un fichier déjà chargé (même étiquette « Import : <fichier> ») est ignoré.
 * Mois de clôture : lu dans le Summary du classeur, à défaut dans « Cloture du AAAAMMJJ » du nom de fichier.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getDb } from "@/lib/db";
import { createMrr, listVersions } from "@/modules/mrr/server/repository";
import { parseMrrWorkbook } from "@/modules/mrr/workbook-import";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const dir = resolve(args.find((a) => !a.startsWith("--")) ?? "version forecast");
const ACTOR = "import@opencell-finance (chargement initial)";

function closingFromName(name: string): string | null {
  const m = /Cl[oô]ture du (\d{4})(\d{2})\d{2}/i.exec(name);
  return m ? `${m[1]}-${m[2]}` : null;
}

async function main() {
  const files = readdirSync(dir)
    .filter((f) => /\.xlsx$/i.test(f) && !f.startsWith("~$"))
    .sort();
  if (files.length === 0) {
    console.error(`Aucun classeur .xlsx dans ${dir}`);
    process.exit(1);
  }

  const db = await getDb();
  const existing = new Set((await listVersions(db)).map((v) => v.label));
  console.log(`${dryRun ? "[aperçu] " : ""}${files.length} classeur(s) dans ${dir}\n`);

  for (const file of files) {
    const label = `Import : ${file.replace(/\.xlsx$/i, "")}`;
    if (existing.has(label)) {
      console.log(`= ${file} : déjà chargé, ignoré`);
      continue;
    }
    const bytes = readFileSync(join(dir, file));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    try {
      const imported = await parseMrrWorkbook(buffer, file, { closing: closingFromName(file) });
      const closing = imported.closingMonth ?? closingFromName(file);
      if (!closing) throw new Error("mois de clôture indéterminé");
      const scenarios = imported.scenarios.map((s) => `${s.code} (${s.lines} lignes)`).join(", ");
      console.log(
        `+ ${file}\n    format ${imported.format} · clôture ${closing} (${imported.closingSource ?? "nom du fichier"})` +
          ` · ${scenarios} · ${imported.psRows} lignes PS`,
      );
      for (const w of imported.warnings.slice(0, 3)) console.log(`    ⚠ ${w}`);
      if (dryRun) continue;
      const created = await createMrr(db, {
        closingMonth: closing,
        content: imported.content,
        origin: "import",
        actualsSource: "import",
        actor: ACTOR,
        summary: `Chargement initial du classeur « ${file} »`,
        label,
      });
      console.log(`    → brouillon v${created.number} créé`);
    } catch (error) {
      console.log(`✗ ${file} : ${(error as Error).message.split("\n")[0]}`);
    }
  }
  console.log("\nTerminé.");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
