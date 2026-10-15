import "server-only";
import type { IsoDate } from "@/lib/core/dates";
import { appTransport } from "@/lib/integrations/microsoft/graph";
import {
  PennylaneClient,
  PennylaneConfigurationError,
  validatePennylaneConfig,
} from "@/lib/integrations/pennylane/client";
import { resolveDatasetId } from "@/lib/integrations/powerbi/client";
import { pennylaneConfig, powerBiConfig, sharePointConfig } from "@/lib/server/env";
import { OverdueCloudClient } from "./cloud-client";
import { FIXTURE_COMPANY, FixturePennylane, overdueFixtureEnabled } from "./dev-fixture";
import type { PennylaneReader } from "./extraction";

/** État de configuration affiché par la page (aucun secret). */
export type OverdueSetup = {
  fixture: boolean;
  pennylane: { configured: boolean; environment: string; error: string | null };
  companyId: string | null;
  publication: { enabled: boolean; reason: string | null; sheet: string; sourceUrl: string | null };
};

export function overdueSetup(): OverdueSetup {
  const fixture = overdueFixtureEnabled();
  let configured = false;
  let environment = "sandbox";
  let error: string | null = null;
  let companyId: string | null = null;
  try {
    const config = pennylaneConfig();
    environment = config.environment;
    validatePennylaneConfig(config);
    configured = true;
    companyId = config.companyId ?? null;
  } catch (cause) {
    error =
      cause instanceof PennylaneConfigurationError
        ? "PENNYLANE_API_TOKEN et PENNYLANE_COMPANY_ID sont requis."
        : (cause as Error).message;
  }
  if (fixture) companyId = FIXTURE_COMPANY.id;

  const sharePoint = sharePointConfig();
  let reason: string | null = null;
  try {
    if (!powerBiConfig())
      reason = "Microsoft non configuré : TENANT_ID, CLIENT_ID et CLIENT_SECRET sont requis.";
  } catch (cause) {
    reason = (cause as Error).message;
  }
  if (!reason && fixture) reason = "Publication désactivée avec les données de démonstration.";
  if (!reason && !configured) reason = "Pennylane non configuré : la société de référence est inconnue.";
  return {
    fixture,
    pennylane: { configured, environment, error },
    companyId,
    publication: {
      enabled: reason === null,
      reason,
      sheet: sharePoint.sheet,
      sourceUrl: sharePoint.sourceUrl ?? null,
    },
  };
}

/** Lecteur Pennylane : API réelle (lecture seule) ou jeu de démonstration local. */
export function pennylaneReader(today: IsoDate): PennylaneReader {
  if (overdueFixtureEnabled()) return new FixturePennylane(today);
  const client = new PennylaneClient();
  validatePennylaneConfig(client.config);
  return client;
}

/** Client SharePoint / Power BI de la publication (jeu de données configuré ou découvert). */
export async function createCloudClient(): Promise<OverdueCloudClient> {
  const setup = overdueSetup();
  if (!setup.publication.enabled || !setup.companyId) {
    throw new Error(setup.publication.reason ?? "Publication non configurée.");
  }
  const config = powerBiConfig();
  if (!config) throw new Error("Microsoft non configuré.");
  const datasetId = await resolveDatasetId(config);
  const sharePoint = sharePointConfig();
  return new OverdueCloudClient(
    {
      workspaceId: config.workspaceId,
      datasetId,
      companyId: setup.companyId,
      sourceUrl: sharePoint.sourceUrl,
      sheet: sharePoint.sheet,
      verifyTable: sharePoint.verifyTable,
    },
    appTransport(config),
  );
}
