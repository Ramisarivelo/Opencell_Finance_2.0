/**
 * Diagnostic en lecture seule des sources du module Prédiction, lues dans la base de l'application.
 * Usage : pnpm exec tsx --conditions react-server scripts/diagnose-payment-prediction.ts --closing 2026-09-30
 * Aucune écriture, aucune prédiction ; seuls des effectifs et des résumés sont affichés.
 */
import { writeFileSync } from "node:fs";
import { config as loadEnvironment } from "dotenv";
import { getDb } from "../src/lib/db";
import { loadDatabaseSources } from "../src/modules/payment-prediction/database-source";
import { validClosingDate } from "../src/modules/payment-prediction/service";
import { summarizeSource } from "../src/modules/payment-prediction/source-summary";

const option = (key: string) => {
  const index = process.argv.indexOf(key);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
loadEnvironment({ path: [option("--env") ?? ".env.local", ".env"], quiet: true });
function report(value: object) {
  const output = JSON.stringify(value, null, 2);
  const path = option("--report");
  if (path) writeFileSync(path, `${output}\n`, "utf8");
  console.log(output);
}
async function main() {
  const closingDate = validClosingDate(option("--closing"));
  const sources = await loadDatabaseSources(await getDb(), closingDate);
  report({
    status: "READ_ONLY",
    closingDate,
    factRevenueSnapshotId: sources.datasetId,
    refreshStamp: JSON.parse(sources.refreshStamp),
    history: { rows: sources.history.rows.length, summary: summarizeSource(sources.history.rows) },
    forecast: { rows: sources.forecast.rows.length, summary: summarizeSource(sources.forecast.rows) },
    predictionsGenerated: false,
  });
}
main().catch((error) => {
  report({
    status: "FAILED",
    reason: error instanceof Error ? error.message : "DIAGNOSTIC_FAILED",
    predictionsGenerated: false,
  });
  process.exitCode = 1;
});
