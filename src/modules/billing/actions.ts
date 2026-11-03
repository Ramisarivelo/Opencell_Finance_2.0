"use server";
import { inArray } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { billingCompletion, mrrVersion } from "@/lib/db/schema";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { requireEditor, requireUser } from "@/lib/server/session";
import { mergeCompletions } from "@/modules/clients/core/projection";
import { loadReferentialCompletions, saveBillingCompletion } from "@/modules/clients/server/repository";
import { listValidatedMrrVersions, loadBillingSourceFromMrrVersion } from "@/modules/mrr/billing-adapter";
import { completionKey, type ManualCompletion, type ManualValues } from "./engine/reference/manual";

/**
 * Compléments de facturation : le référentiel clients (module « Clients ») par-dessus les saisies
 * historiques de `billing_completion`, qui ne sont plus écrites mais restent lues tant qu'elles existent.
 */
async function loadCompletions(db: Awaited<ReturnType<typeof getDb>>) {
  const [rows, referential] = await Promise.all([
    db.select().from(billingCompletion),
    loadReferentialCompletions(db),
  ]);
  const legacy: Record<string, ManualCompletion> = Object.fromEntries(
    rows.map((r) => [r.key, { ...r, updatedAt: r.updatedAt.toISOString() }]),
  );
  return mergeCompletions(legacy, referential);
}

export async function billingState() {
  await requireUser();
  const db = await getDb();
  const [facts, validated, manual] = await Promise.all([
    loadFactRevenue(db),
    listValidatedMrrVersions(db),
    loadCompletions(db),
  ]);
  // Auteur et numéro de la validation : lus dans la table des versions (lecture seule).
  const meta = validated.length
    ? await db
        .select({ id: mrrVersion.id, number: mrrVersion.number, validatedBy: mrrVersion.validatedBy })
        .from(mrrVersion)
        .where(
          inArray(
            mrrVersion.id,
            validated.map((v) => v.id),
          ),
        )
    : [];
  const versions = validated.map((v) => {
    const m = meta.find((x) => x.id === v.id);
    return { ...v, number: m?.number ?? null, validatedBy: m?.validatedBy ?? null };
  });
  return { facts, versions, manual };
}
export async function billingVersion(id: string) {
  await requireUser();
  return loadBillingSourceFromMrrVersion(await getDb(), z.uuid().parse(id));
}
export async function saveCompletion(
  projectCode: string | null,
  customer: string,
  values: ManualValues,
  expectedUpdatedAt: string | null,
) {
  const user = await requireEditor();
  const parsed = z
    .object({
      billableCustomer: z.string().trim().max(300).optional(),
      vatRate: z
        .string()
        .regex(/^(0(\.\d+)?|1(\.0+)?)$/)
        .optional(),
      paymentDelayDays: z.number().int().min(0).max(730).optional(),
      revenueCategory: z.string().max(100).optional(),
      revenueSubCategory: z.string().max(100).optional(),
      dealStatus: z.string().max(100).optional(),
      billingMode: z.enum(["Monthly", "Quarterly", "Semi-annual", "Annual"]).optional(),
      anchorDate: z.iso.date().optional(),
    })
    .parse(values);
  z.string().trim().min(1).max(300).parse(customer);
  const key = completionKey(projectCode, customer);
  const db = await getDb();
  const current = (await loadCompletions(db))[key]?.updatedAt ?? null;
  if (current !== expectedUpdatedAt)
    throw new Error((await getTranslations("billing"))("errors.completionStale"));
  await saveBillingCompletion(db, { projectCode, customer, values: parsed, actor: user.email });
  return billingState();
}
