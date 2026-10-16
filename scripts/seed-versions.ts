/**
 * Charge les classeurs MRR d'un dossier (par défaut `version forecast/`) dans la base du module MRR.
 * Chaque fichier devient un BROUILLON (v1, v2… par mois de clôture), normalisé par l'import du module :
 * mêmes lecteurs que la Base de facturation (v2, v6 à 3 scénarios, format final), puis la même
 * fonction de création que l'écran /mrr (`createMrrFromImport`) :
 *
 *   classeur lu → mois réels alignés sur Fact_Revenue (si un instantané existe dans la base cible)
 *   → brouillon créé. Les mouvements sont toujours dérivés par la règle DAX (code projet × scénario) ;
 *   un rapprochement avec les blocs de mouvements du classeur est affiché pour chaque fichier.
 *
 *   # Aperçu sans écrire (base locale PGlite, ou DATABASE_URL défini) :
 *   pnpm seed:versions --dry-run
 *
 *   # Écriture dans la base principale Neon :
 *   $env:DATABASE_URL = "<chaîne de connexion directe>"   # PowerShell
 *   pnpm seed:versions
 *
 *   # Recharger : supprime d'abord les brouillons déjà chargés par ce script (même étiquette
 *   # « Import : … », créés ET jamais modifiés par l'acteur du chargement initial ; jamais une version
 *   # validée), puis réimporte :
 *   pnpm seed:versions --replace
 *
 * Sans --replace le script est idempotent : un fichier déjà chargé (même étiquette) est ignoré.
 * Mois de clôture : lu dans le Summary du classeur, à défaut dans « Cloture du AAAAMMJJ » du nom de fichier.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getDb } from "@/lib/db";
import type { ReconciliationReport } from "@/modules/mrr/engine/reconcile";
import { createMrrFromImport } from "@/modules/mrr/server/create";
import { discardDraft, listVersions } from "@/modules/mrr/server/repository";
import { parseMrrWorkbook } from "@/modules/mrr/workbook-import";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const replace = args.includes("--replace");
const dir = resolve(args.find((a) => !a.startsWith("--")) ?? "version forecast");
const ACTOR = "import@opencell-finance (chargement initial)";

function closingFromName(name: string): string | null {
  const m = /Cl[oô]ture du (\d{4})(\d{2})\d{2}/i.exec(name);
  return m ? `${m[1]}-${m[2]}` : null;
}

function printReconciliation(report: ReconciliationReport) {
  console.log(
    `    rapprochement : ${report.matchingMonths}/${report.comparedMonths} mois identiques, ` +
      `${report.differenceCount} écart(s) par code, MRR de clôture ` +
      (report.closingMismatches === 0
        ? "identique au classeur (au centime) pour chaque mois et scénario"
        : `DIFFÉRENT sur ${report.closingMismatches} mois`),
  );
  for (const c of report.categories) console.log(`      ${c.count} × ${c.category} (|montant| ${c.amount})`);
  const bad = report.months.filter((m) => !m.closingOk).slice(0, 5);
  for (const m of bad) {
    console.log(
      `      CLÔTURE ${m.scenario} ${m.month} : fichier ${m.file.closing} / module ${m.dax.closing}`,
    );
  }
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
  const initial = await listVersions(db);
  if (replace && !dryRun) {
    const doomed = initial.filter(
      (v) =>
        v.status === "DRAFT" &&
        v.createdBy === ACTOR &&
        v.updatedBy === ACTOR &&
        (v.label ?? "").startsWith("Import : ") &&
        files.some((f) => `Import : ${f.replace(/\.xlsx$/i, "")}` === v.label),
    );
    for (const v of doomed) {
      await discardDraft(db, { versionId: v.id, actor: ACTOR });
      console.log(`- brouillon v${v.number} « ${v.label} » (${v.closingMonth}) supprimé`);
    }
  }
  const existing = new Set((replace && !dryRun ? await listVersions(db) : initial).map((v) => v.label));
  console.log(`${dryRun ? "[aperçu] " : ""}${files.length} classeur(s) dans ${dir}\n`);

  for (const file of files) {
    const label = `Import : ${file.replace(/\.xlsx$/i, "")}`;
    if (existing.has(label)) {
      console.log(`= ${file} : déjà chargé, ignoré (utilisez --replace pour le recharger)`);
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
      printReconciliation(imported.reconciliation);
      if (dryRun) continue;
      const created = await createMrrFromImport(db, {
        content: imported.content,
        closingMonth: closing,
        label,
        actor: ACTOR,
        summary: `Chargement initial du classeur « ${file} »`,
        reconciliation: imported.reconciliation,
      });
      console.log(`    → brouillon v${created.number} créé`);
      if (created.alignReport) {
        const r = created.alignReport;
        console.log(
          `    mois réels alignés sur Fact_Revenue : ${r.matchedLines} ligne(s) rapprochée(s), ${r.addedLines} ajoutée(s), ${r.unmatchedLines} sans facture, ${r.changedValues} valeur(s) modifiée(s)`,
        );
      }
      const align = created.alignReport;
      if (align) {
        console.log(
          `    alignement : ${align.unmatchedLines} ligne(s) du classeur sans MRR réel (MRR de clôture retiré ${align.unmatchedClosingAmount ?? "0.00"}), ${align.boundaryCount ?? 0} code(s) en écart à la clôture`,
        );
        for (const b of (align.boundary ?? []).slice(0, 5)) {
          console.log(
            `      écart ${b.scenario} ${b.projectCode} : classeur ${b.fileClosing} / Fact_Revenue ${b.actualClosing}`,
          );
        }
      }
      for (const w of created.warnings) console.log(`    ⚠ ${w}`);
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
