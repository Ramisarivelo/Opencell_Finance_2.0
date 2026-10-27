/** INT05 local worker: one durable job at a time; no HTTP endpoint, no publication. */
import { config as loadEnvironment } from "dotenv";
import { getDb } from "../src/lib/db";
import { powerBiConfig } from "../src/lib/server/env";
import {
  clientDirectoryFromEnvironment,
  predictionCreationConfig,
  workerConfig,
} from "../src/modules/payment-prediction/config";
import {
  engineConfigFromEnvironment,
  runApprovedEngine,
  verifyApprovedEngine,
} from "../src/modules/payment-prediction/engine";
import { PredictionSourceError } from "../src/modules/payment-prediction/errors";
import { fetchPredictionSources } from "../src/modules/payment-prediction/powerbi-source";
import { predictionArchivesFromEnvironment } from "../src/modules/payment-prediction/private-archives";
import { type WorkerDependencies, workOnce } from "../src/modules/payment-prediction/worker";

loadEnvironment({ path: [".env.local", ".env"], quiet: true });

function report(value: object) {
  console.log(JSON.stringify(value));
}

function sleep(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function main() {
  if (process.env.VERCEL) {
    report({
      status: "BLOCKED",
      code: "WORKER_SERVERLESS_UNSUPPORTED",
      publicationAuthorized: false,
    });
    process.exitCode = 2;
    return;
  }
  let deps: WorkerDependencies;
  try {
    predictionCreationConfig(); // false by default: manually starting a worker cannot bypass activation.
    if (!process.env.DATABASE_URL)
      throw new PredictionSourceError(
        "WORKER_SHARED_DATABASE_REQUIRED",
        "Base partagée absente.",
        "Configurer le même PostgreSQL pour BIOS et le worker ; PGlite ne se partage pas entre processus.",
      );
    const pb = powerBiConfig();
    if (!pb)
      throw new PredictionSourceError(
        "POWERBI_NOT_CONFIGURED",
        "Power BI non configuré.",
        "Renseigner les secrets serveur.",
      );
    if (!pb.datasetId)
      throw new PredictionSourceError(
        "POWERBI_DATASET_REQUIRED",
        "Dataset explicite absent.",
        "Configurer le dataset dédié au module.",
      );
    const engineConfig = engineConfigFromEnvironment();
    deps = {
      db: await getDb(),
      config: workerConfig(),
      archives: predictionArchivesFromEnvironment(),
      clients: clientDirectoryFromEnvironment(),
      fetchSources: async (signal) => fetchPredictionSources(pb, {}, signal),
      engine: (request, signal) => runApprovedEngine(engineConfig, request, signal),
      verifyEngine: (signal) => verifyApprovedEngine(engineConfig, signal),
    };
  } catch (error) {
    report({
      status: "BLOCKED",
      code:
        error &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string" &&
        /^[A-Z][A-Z0-9_]{2,127}$/.test(error.code)
          ? error.code
          : "WORKER_CONFIGURATION_INVALID",
      publicationAuthorized: false,
    });
    process.exitCode = 2;
    return;
  }

  const once = process.argv.includes("--once");
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (!stopping) {
    const outcome = await workOnce(deps);
    if (outcome) report(outcome);
    if (once) break;
    if (!outcome) await sleep(deps.config.idleMilliseconds);
  }
}

main().catch((error: unknown) => {
  report({
    status: "FAILED",
    code:
      error instanceof Error && /^[A-Z][A-Z0-9_]{2,127}$/.test(error.message)
        ? error.message
        : "WORKER_UNEXPECTED_FAILURE",
    publicationAuthorized: false,
  });
  process.exitCode = 1;
});
