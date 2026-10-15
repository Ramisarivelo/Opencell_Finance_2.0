import "server-only";
import type { BillingSource } from "@/lib/contracts/billing-source";
import type { IsoMonth } from "@/lib/core/dates";
import { frDate, frMonth } from "@/lib/core/format";
import type { Db } from "@/lib/db";
import { buildBillingSource } from "./server/billing-source";
import { loadVersion, validatedVersions } from "./server/repository";

/**
 * Interface publique du module MRR pour la Base de facturation
 * (`src/modules/billing`). Seules les versions VALIDÉES sont proposées.
 */

export async function listValidatedMrrVersions(
  db: Db,
): Promise<{ id: string; label: string; closingMonth: string | null; validatedAt: string }[]> {
  const rows = await validatedVersions(db);
  return rows.map(({ version, closingMonth }) => {
    const validatedAt = (version.validatedAt ?? version.updatedAt).toISOString();
    return {
      id: version.id,
      label: `MRR ${frMonth(closingMonth as IsoMonth)} · v${version.number} (validée le ${frDate(validatedAt.slice(0, 10))})`,
      closingMonth,
      validatedAt,
    };
  });
}

/**
 * Source de facturation construite depuis une version validée : refuse une
 * version brouillon, une anomalie bloquante ou un double comptage PS / MRR.
 */
export async function loadBillingSourceFromMrrVersion(db: Db, versionId: string): Promise<BillingSource> {
  const data = await loadVersion(db, versionId);
  if (!data) throw new Error("Version MRR introuvable.");
  return buildBillingSource(data);
}
