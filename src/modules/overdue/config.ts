import "server-only";
import { todayParis } from "@/lib/core/dates";
import {
  PennylaneClient,
  PennylaneConfigurationError,
  validatePennylaneConfig,
} from "@/lib/integrations/pennylane/client";
import {
  FAKE_COMPANY,
  FAKE_CONFIG,
  FakePennylaneBackend,
  seedDemoBackend,
} from "@/lib/integrations/pennylane/overdue-fake";
import { pennylaneConfig } from "@/lib/server/env";
import type { SyncReader } from "./sync";

/** État de configuration affiché par la page (aucun secret). */
export type OverdueSetup = {
  /** Faux Pennylane de développement (`OVERDUE_DEV_FIXTURE=1`). */
  fixture: boolean;
  configured: boolean;
  environment: string;
  error: string | null;
  /** Code traduisible de l'erreur (le texte `error` reste le repli brut). */
  errorCode: "credentials" | null;
  companyId: string | null;
};

/**
 * Faux Pennylane local : actif seulement avec `OVERDUE_DEV_FIXTURE=1`, hors
 * production et hors Vercel. Il passe par le vrai `PennylaneClient` (HTTP simulé).
 */
export function overdueFixtureEnabled(): boolean {
  return (
    process.env.OVERDUE_DEV_FIXTURE === "1" && process.env.NODE_ENV !== "production" && !process.env.VERCEL
  );
}

const globalForFake = globalThis as unknown as { __overdueFake?: FakePennylaneBackend };

/** Instance unique du faux Pennylane (partagée entre les routes du processus de développement). */
export function fixtureBackend(): FakePennylaneBackend {
  if (!overdueFixtureEnabled()) throw new Error("Données de démonstration désactivées.");
  if (!globalForFake.__overdueFake) {
    const backend = new FakePennylaneBackend();
    seedDemoBackend(backend, todayParis());
    globalForFake.__overdueFake = backend;
  }
  return globalForFake.__overdueFake;
}

export function resetFixtureBackend() {
  globalForFake.__overdueFake = undefined;
}

export function overdueSetup(): OverdueSetup {
  if (overdueFixtureEnabled()) {
    return {
      fixture: true,
      configured: true,
      environment: "sandbox",
      error: null,
      errorCode: null,
      companyId: FAKE_COMPANY.id,
    };
  }
  try {
    const config = pennylaneConfig();
    validatePennylaneConfig(config);
    return {
      fixture: false,
      configured: true,
      environment: config.environment,
      error: null,
      errorCode: null,
      companyId: config.companyId ?? null,
    };
  } catch (cause) {
    return {
      fixture: false,
      configured: false,
      environment: "sandbox",
      errorCode: cause instanceof PennylaneConfigurationError ? "credentials" : null,
      error:
        cause instanceof PennylaneConfigurationError
          ? "PENNYLANE_API_TOKEN et PENNYLANE_COMPANY_ID sont requis."
          : (cause as Error).message,
      companyId: null,
    };
  }
}

/** Lecteur Pennylane (lecture seule) : API réelle ou faux Pennylane de développement. */
export function createReader(): SyncReader {
  if (overdueFixtureEnabled()) {
    return new PennylaneClient({ config: FAKE_CONFIG, fetch: fixtureBackend().fetch, backoffMs: 0 });
  }
  const client = new PennylaneClient();
  validatePennylaneConfig(client.config);
  return client;
}
