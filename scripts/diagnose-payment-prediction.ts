/** INT02 diagnosis. Explicit --live; read only, no model and no persistence of raw rows. */
import { writeFileSync } from "node:fs";
import { config as loadEnvironment } from "dotenv";
import { powerBiConfig } from "../src/lib/server/env";
import { fetchPredictionSources } from "../src/modules/payment-prediction/powerbi-source";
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
  const config = powerBiConfig();
  if (!config) {
    report({
      task: "INT02",
      status: "BLOCKED_CONFIGURATION",
      reason: "TENANT_ID, CLIENT_ID ou CLIENT_SECRET absent.",
      publicationAuthorized: false,
      predictionsGenerated: false,
    });
    process.exitCode = 2;
    return;
  }
  if (!process.argv.includes("--live")) {
    report({
      task: "INT02",
      status: "CONFIGURED_NOT_EXECUTED",
      next: "Relancer avec --live pour extraire en lecture seule.",
      publicationAuthorized: false,
      predictionsGenerated: false,
    });
    return;
  }
  const sources = await fetchPredictionSources(config);
  report({
    task: "INT02",
    status: "EXTRACTED_READ_ONLY",
    datasetId: sources.datasetId,
    startedAt: sources.startedAt,
    finishedAt: sources.finishedAt,
    queries: sources.queries,
    history: {
      expected: sources.history.expectedRows,
      received: sources.history.receivedRows,
      sha256: sources.history.sha256,
      summary: summarizeSource(sources.history.rows),
    },
    forecast: {
      expected: sources.forecast.expectedRows,
      received: sources.forecast.receivedRows,
      sha256: sources.forecast.sha256,
      summary: summarizeSource(sources.forecast.rows),
    },
    consistency: sources.consistency,
    publicationAuthorized: false,
    predictionsGenerated: false,
  });
}
main().catch((error) => {
  report({
    task: "INT02",
    status: "FAILED_NO_PARTIAL_SUCCESS",
    reason: error instanceof Error ? error.message : "INT02_FAILED",
    publicationAuthorized: false,
    predictionsGenerated: false,
  });
  process.exitCode = 1;
});
