"use server";
import { z } from "zod";
import { todayParis } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { requireUser } from "@/lib/server/session";
import { createCloudClient, overdueSetup } from "./config";
import { withInvoiceDates } from "./edits";
import { loadExtraction, loadLatestExtraction } from "./extraction-store";
import { loadCorrections, loadHistory, saveCorrections } from "./history";
import { checkPublication, loadLatestPublication, preparePublication, publish } from "./publication";
import { reconcile } from "./reconciliation";

export async function overdueState() {
  await requireUser();
  const setup = overdueSetup();
  const db = await getDb();
  const extraction = setup.companyId ? await loadLatestExtraction(db, setup.companyId) : null;
  const restored = extraction
    ? reconcile(extraction.snapshot, await loadCorrections(db, extraction.snapshot.companyId))
    : null;
  return {
    setup,
    extraction,
    restored,
    history: setup.companyId ? await loadHistory(db, setup.companyId) : [],
    publication: setup.companyId ? await loadLatestPublication(db, setup.companyId) : null,
    today: todayParis(),
  };
}
export async function saveOverdue(
  id: string,
  dates: Record<string, string>,
  expectedRevisions: Record<string, number>,
) {
  const user = await requireUser();
  const db = await getDb();
  const extraction = await loadExtraction(db, z.uuid().parse(id));
  if (extraction.snapshot.companyId !== overdueSetup().companyId)
    throw new Error("Société différente de la configuration.");
  const parsed = z.record(z.string().regex(/^\d+$/), z.iso.date()).parse(dates);
  const restored = reconcile(extraction.snapshot, await loadCorrections(db, extraction.snapshot.companyId));
  await saveCorrections(db, {
    original: extraction.snapshot.rows,
    edited: withInvoiceDates(restored.frame, parsed),
    baseline: restored.frame,
    snapshot: extraction.snapshot,
    expectedRevisions: z.record(z.string(), z.number().int().nonnegative()).parse(expectedRevisions),
    origins: Object.fromEntries(Object.keys(parsed).map((key) => [key, ["manual", null]])),
    actor: user.email,
    confirmUnregistered: true,
  });
  return overdueState();
}
async function publicationPlan(id: string) {
  const db = await getDb();
  const extraction = await loadExtraction(db, z.uuid().parse(id));
  const restored = reconcile(extraction.snapshot, await loadCorrections(db, extraction.snapshot.companyId));
  const client = await createCloudClient();
  const plan = await preparePublication(
    client,
    extraction.snapshot.rows,
    restored.frame,
    extraction.snapshot.companyId,
  );
  return { db, client, plan };
}
export async function previewOverduePublication(id: string) {
  await requireUser();
  const { plan } = await publicationPlan(id);
  return {
    etag: plan.etag,
    fingerprint: plan.fingerprint,
    url: plan.url,
    counts: plan.counts,
    preview: plan.preview,
  };
}
export async function publishOverdue(id: string, etag: string, fingerprint: string) {
  const user = await requireUser();
  const { db, client, plan } = await publicationPlan(id);
  if (etag !== plan.etag || fingerprint !== plan.fingerprint)
    throw new Error("La source ou les données ont changé. Refaire l'aperçu avant de publier.");
  await publish(db, client, plan, user.email);
  return overdueState();
}
export async function verifyOverduePublication() {
  await requireUser();
  await checkPublication(await getDb(), await createCloudClient());
  return overdueState();
}
