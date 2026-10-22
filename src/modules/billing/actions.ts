"use server";
import { eq, inArray } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { auditLog, billingCompletion, mrrVersion } from "@/lib/db/schema";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { requireEditor, requireUser } from "@/lib/server/session";
import { listValidatedMrrVersions, loadBillingSourceFromMrrVersion } from "@/modules/mrr/billing-adapter";
import { completionKey, type ManualCompletion, type ManualValues } from "./engine/reference/manual";

export async function billingState() {
  await requireUser();
  const db = await getDb();
  const [facts, validated, rows] = await Promise.all([
    loadFactRevenue(db),
    listValidatedMrrVersions(db),
    db.select().from(billingCompletion),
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
  const manual: Record<string, ManualCompletion> = Object.fromEntries(
    rows.map((r) => [r.key, { ...r, updatedAt: r.updatedAt.toISOString() }]),
  );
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
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(billingCompletion)
      .where(eq(billingCompletion.key, key))
      .for("update");
    if ((before?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt)
      throw new Error((await getTranslations("billing"))("errors.completionStale"));
    const row = { key, projectCode, customer, values: parsed, updatedBy: user.email, updatedAt: new Date() };
    if (before) await tx.update(billingCompletion).set(row).where(eq(billingCompletion.key, key));
    else await tx.insert(billingCompletion).values(row);
    await tx.insert(auditLog).values({
      actor: user.email,
      module: "billing",
      action: "completion.save",
      entity: "billing_completion",
      entityId: key,
      before: before?.values,
      after: parsed,
    });
  });
  return billingState();
}
