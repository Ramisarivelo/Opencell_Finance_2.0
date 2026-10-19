import "server-only";
import type { BillingSource } from "@/lib/contracts/billing-source";
import type { IsoMonth } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import { type Lang, mrrFormat, mrrT } from "./i18n";
import { buildBillingSource } from "./server/billing-source";
import { loadNegativeAcks, loadVersion, validatedVersions } from "./server/repository";

/**
 * Interface publique du module MRR pour la Base de facturation
 * (`src/modules/billing`). Seules les versions VALIDÉES sont proposées.
 */

export async function listValidatedMrrVersions(
  db: Db,
  lang: Lang = "fr",
): Promise<{ id: string; label: string; closingMonth: string | null; validatedAt: string }[]> {
  const rows = await validatedVersions(db);
  const t = mrrT(lang);
  const f = mrrFormat(lang);
  return rows.map(({ version, closingMonth }) => {
    const validatedAt = (version.validatedAt ?? version.updatedAt).toISOString();
    return {
      id: version.id,
      label: t("wbExport.validatedLabel", {
        month: f.month(closingMonth as IsoMonth),
        number: version.number,
        date: f.date(validatedAt.slice(0, 10)),
      }),
      closingMonth,
      validatedAt,
    };
  });
}

/**
 * Source de facturation construite depuis une version validée : refuse une
 * version brouillon, une anomalie bloquante ou un double comptage PS / MRR.
 */
export async function loadBillingSourceFromMrrVersion(
  db: Db,
  versionId: string,
  lang: Lang = "fr",
): Promise<BillingSource> {
  const data = await loadVersion(db, versionId);
  if (!data) throw new Error(mrrT(lang)("wbExport.versionNotFound"));
  return buildBillingSource(data, lang, await loadNegativeAcks(db, versionId));
}
