"use server";

import { desc, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { norm } from "@/lib/core/text";
import { getDb } from "@/lib/db";
import { billingCompletion, mrrLine, mrrPsRow, mrrVersion } from "@/lib/db/schema";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { requireEditor, requireUser } from "@/lib/server/session";
import { buildVatReferential } from "@/modules/cutoff/core/vat";
import { customerGaps } from "./core/completeness";
import { findDuplicateGroups } from "./core/duplicates";
import {
  type CompletionSeedRow,
  type MrrSeedLine,
  type SeedBatch,
  seedFromCompletions,
  seedFromFacts,
  seedFromMrr,
} from "./core/seed";
import {
  type ActionResult,
  type BillingLine,
  type ClientsState,
  CUSTOMER_STATUSES,
  type Customer,
  type CustomerSummary,
  FREQUENCIES,
  type InvoiceVatHint,
  LINE_KINDS,
  LINE_STATUSES,
  type SeedPreview,
  type SeedSource,
  VAT_REGIMES,
} from "./core/types";
import {
  addAlias,
  applySeed,
  ClientError,
  createCustomer,
  deleteCustomer,
  deleteLine,
  loadCustomer,
  loadCustomers,
  loadHistory,
  loadNameIndex,
  mergeCustomers,
  removeAlias,
  saveLine,
  updateCustomer,
} from "./server/repository";

/**
 * Actions serveur du module « Clients ». Lecture : tout utilisateur ; écriture : éditeur ou administrateur.
 * Elles renvoient un `ActionResult` (jamais d'exception) : en production, Next masque le message d'une
 * erreur levée dans une action, alors que l'utilisateur doit lire la cause (nom déjà pris, TVA illisible…).
 */

async function guard<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  const t = await getTranslations("clients");
  try {
    return { ok: true, data: await work() };
  } catch (error) {
    if (error instanceof ClientError) return { ok: false, error: t(`errors.${error.code}`, error.params) };
    if (error instanceof z.ZodError) return { ok: false, error: t("errors.INVALID") };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// ------------------------------------------------------------------------------ lecture

function summarize(customer: Customer): CustomerSummary {
  const active = customer.lines.filter((l) => l.status === "active");
  const dates = active
    .map((l) => l.firstBillingDate)
    .filter((d): d is string => d !== null)
    .sort();
  return {
    id: customer.id,
    name: customer.name,
    status: customer.status,
    vatRate: customer.vatRate,
    vatRegime: customer.vatRegime,
    paymentDelayDays: customer.paymentDelayDays,
    billableCustomerName: customer.billableCustomerName,
    aliasNames: customer.aliases.map((a) => a.alias),
    projectCodes: [...new Set(customer.lines.map((l) => l.projectCode).filter(Boolean))],
    mrrLines: active.filter((l) => l.kind === "mrr").length,
    psLines: active.filter((l) => l.kind === "ps").length,
    nextFirstBilling: dates.length > 0 ? dates[dates.length - 1] : null,
    gaps: customerGaps(customer),
    updatedAt: customer.updatedAt,
    updatedBy: customer.updatedBy,
  };
}

/** Clients des versions MRR (licences et services) qu'aucune fiche ne reconnaît (nom ni alias). */
async function unmatchedMrrClients(db: Awaited<ReturnType<typeof getDb>>): Promise<string[]> {
  const index = await loadNameIndex(db);
  const [lines, services] = await Promise.all([
    db.selectDistinct({ client: mrrLine.client }).from(mrrLine),
    db.selectDistinct({ client: mrrPsRow.client }).from(mrrPsRow),
  ]);
  const unknown = new Map<string, string>();
  for (const { client } of [...lines, ...services]) {
    const key = norm(client);
    if (key !== "" && !index.has(key) && !unknown.has(key)) unknown.set(key, client);
  }
  return [...unknown.values()].sort((a, b) => a.localeCompare(b, "fr"));
}

async function buildState(): Promise<ClientsState> {
  const db = await getDb();
  const customers = await loadCustomers(db);
  return {
    customers: customers.map(summarize),
    duplicates: findDuplicateGroups(customers).map((group) => group.map((c) => c.id)),
    unmatchedMrrClients: await unmatchedMrrClients(db),
  };
}

export async function clientsState(): Promise<ClientsState> {
  await requireUser();
  return buildState();
}

export async function customerDetail(id: string): Promise<Customer | null> {
  await requireUser();
  return loadCustomer(await getDb(), z.uuid().parse(id));
}

/** Toutes les fiches complètes (export Excel). */
export async function exportCustomers(): Promise<Customer[]> {
  await requireUser();
  return loadCustomers(await getDb());
}

/**
 * Dernier taux de TVA facturé par client (Fact_Revenue), rapproché des noms et alias de chaque fiche :
 * sert à signaler un écart entre le référentiel et la dernière facture. Lecture seule.
 */
export async function invoiceVatHints(): Promise<{
  hints: Record<string, InvoiceVatHint>;
  fetchedAt: string | null;
}> {
  await requireUser();
  const db = await getDb();
  const facts = await loadFactRevenue(db);
  if (!facts.snapshot) return { hints: {}, fetchedAt: null };
  const referential = buildVatReferential(facts.lines);
  const hints: Record<string, InvoiceVatHint> = {};
  for (const customer of await loadCustomers(db)) {
    for (const name of [customer.name, ...customer.aliases.map((a) => a.alias)]) {
      const entry = referential[norm(name)];
      if (entry) {
        hints[customer.id] = { rate: entry.rate, invoiceDate: entry.invoiceDate, invoiceId: entry.invoiceId };
        break;
      }
    }
  }
  return { hints, fetchedAt: facts.snapshot.fetchedAt };
}

export async function clientsHistory() {
  await requireUser();
  const rows = await loadHistory(await getDb(), 100);
  return rows.map((row) => ({
    id: row.id,
    at: row.at.toISOString(),
    actor: row.actor,
    action: row.action,
    entityId: row.entityId,
    before: row.before ?? null,
    after: row.after ?? null,
  }));
}

// ------------------------------------------------------------------------------ écriture

const text = (max: number) => z.string().trim().max(max);
const customerSchema = z.object({
  name: text(300).min(1),
  status: z.enum(CUSTOMER_STATUSES),
  billableCustomerId: z.uuid().nullable(),
  country: text(60).nullable(),
  shortCode: text(40).nullable(),
  groupName: text(300).nullable(),
  currency: text(3).min(3),
  vatRate: text(20).nullable(),
  vatRegime: z.enum(VAT_REGIMES).nullable(),
  paymentDelayDays: z.number().int().min(0).max(730).nullable(),
  pennylaneCustomerId: text(100).nullable(),
  notes: text(2000).nullable(),
});
const lineSchema = z.object({
  kind: z.enum(LINE_KINDS),
  projectCode: text(300),
  projectName: text(300).nullable(),
  product: text(300),
  frequency: z.enum(FREQUENCIES).nullable(),
  vatRate: text(20).nullable(),
  firstBillingDate: z.iso.date().nullable(),
  paymentDelayDays: z.number().int().min(0).max(730).nullable(),
  revenueCategory: text(100).nullable(),
  dealStatus: text(100).nullable(),
  status: z.enum(LINE_STATUSES),
  notes: text(2000).nullable(),
});

export type CustomerSaved = { state: ClientsState; id: string };

export async function createCustomerAction(input: z.input<typeof customerSchema>) {
  const user = await requireEditor();
  return guard(async (): Promise<CustomerSaved> => {
    const id = await createCustomer(await getDb(), customerSchema.parse(input), user.email);
    return { state: await buildState(), id };
  });
}

export async function updateCustomerAction(
  id: string,
  input: z.input<typeof customerSchema>,
  expectedUpdatedAt: string | null,
) {
  const user = await requireEditor();
  return guard(async (): Promise<CustomerSaved> => {
    await updateCustomer(
      await getDb(),
      z.uuid().parse(id),
      customerSchema.parse(input),
      user.email,
      expectedUpdatedAt,
    );
    return { state: await buildState(), id };
  });
}

export async function deleteCustomerAction(id: string) {
  const user = await requireEditor();
  return guard(async () => {
    await deleteCustomer(await getDb(), z.uuid().parse(id), user.email);
    return buildState();
  });
}

export async function addAliasAction(customerId: string, alias: string) {
  const user = await requireEditor();
  return guard(async () => {
    await addAlias(
      await getDb(),
      z.uuid().parse(customerId),
      text(300).min(1).parse(alias),
      "manual",
      user.email,
    );
    return buildState();
  });
}

export async function removeAliasAction(aliasId: string) {
  const user = await requireEditor();
  return guard(async () => {
    await removeAlias(await getDb(), z.uuid().parse(aliasId), user.email);
    return buildState();
  });
}

export async function saveLineAction(
  customerId: string,
  lineId: string | null,
  input: z.input<typeof lineSchema>,
  expectedUpdatedAt: string | null,
) {
  const user = await requireEditor();
  return guard(async (): Promise<BillingLine["id"]> => {
    return saveLine(
      await getDb(),
      z.uuid().parse(customerId),
      lineSchema.parse(input),
      user.email,
      lineId === null ? null : z.uuid().parse(lineId),
      expectedUpdatedAt,
    );
  });
}

export async function deleteLineAction(lineId: string) {
  const user = await requireEditor();
  return guard(async () => {
    await deleteLine(await getDb(), z.uuid().parse(lineId), user.email);
  });
}

export async function mergeCustomersAction(fromId: string, intoId: string) {
  const user = await requireEditor();
  return guard(async () => {
    await mergeCustomers(await getDb(), z.uuid().parse(fromId), z.uuid().parse(intoId), user.email);
    return buildState();
  });
}

// ------------------------------------------------------------------------------ amorçage et import

async function mrrSeedLines(db: Awaited<ReturnType<typeof getDb>>): Promise<MrrSeedLine[]> {
  // Versions les plus récentes d'abord : la première occurrence d'une ligne fait foi.
  const [lines, services] = await Promise.all([
    db
      .select({
        client: mrrLine.client,
        projectCode: mrrLine.projectCode,
        projectName: mrrLine.projectName,
        product: mrrLine.product,
        frequency: mrrLine.frequency,
        vatPercent: mrrLine.vatPercent,
        startDate: mrrLine.startDate,
      })
      .from(mrrLine)
      .innerJoin(mrrVersion, eq(mrrVersion.id, mrrLine.versionId))
      .orderBy(desc(mrrVersion.updatedAt))
      .limit(100_000),
    db
      .select({
        client: mrrPsRow.client,
        projectCode: mrrPsRow.projectCode,
        projectName: mrrPsRow.projectName,
        product: mrrPsRow.product,
        vatPercent: mrrPsRow.vatPercent,
      })
      .from(mrrPsRow)
      .innerJoin(mrrVersion, eq(mrrVersion.id, mrrPsRow.versionId))
      .orderBy(desc(mrrVersion.updatedAt))
      .limit(100_000),
  ]);
  const seen = new Set<string>();
  const out: MrrSeedLine[] = [];
  const keep = (row: MrrSeedLine) => {
    const key = [row.kind, norm(row.client), norm(row.projectCode), norm(row.product)].join("|");
    if (seen.has(key)) return;
    seen.add(key);
    out.push(row);
  };
  for (const l of lines) keep({ ...l, kind: "mrr" });
  for (const s of services) keep({ ...s, frequency: null, startDate: null, kind: "ps" });
  return out;
}

async function batchesFor(sources: SeedSource[]): Promise<SeedBatch[]> {
  const db = await getDb();
  const batches: SeedBatch[] = [];
  // Ordre de priorité : saisies historiques, puis factures, puis lignes du MRR.
  if (sources.includes("billing")) {
    const rows = await db.select().from(billingCompletion);
    const seeds: CompletionSeedRow[] = rows.map((r) => ({
      customer: r.customer,
      projectCode: r.projectCode,
      values: r.values,
    }));
    batches.push(seedFromCompletions(seeds));
  }
  if (sources.includes("facts")) {
    const facts = await loadFactRevenue(db);
    if (facts.snapshot) batches.push(seedFromFacts(facts.lines));
  }
  if (sources.includes("mrr")) batches.push(seedFromMrr(await mrrSeedLines(db)));
  return batches;
}

const sourcesSchema = z.array(z.enum(["facts", "mrr", "billing"])).min(1);

/** Aperçu de l'amorçage : ce qui serait créé ou complété, sans rien écrire. */
export async function previewSeed(sources: SeedSource[]) {
  const user = await requireEditor();
  return guard(async (): Promise<SeedPreview> => {
    const batches = await batchesFor(sourcesSchema.parse(sources));
    return applySeed(await getDb(), batches, user.email, { dryRun: true });
  });
}

export async function runSeed(sources: SeedSource[]) {
  const user = await requireEditor();
  return guard(async () => {
    const batches = await batchesFor(sourcesSchema.parse(sources));
    const stats = await applySeed(await getDb(), batches, user.email);
    return { stats, state: await buildState() };
  });
}

const seedLineSchema = z.object({
  kind: z.enum(LINE_KINDS),
  projectCode: text(300),
  projectName: text(300).nullable(),
  product: text(300),
  frequency: z.enum(FREQUENCIES).nullable(),
  vatRate: text(20).nullable(),
  firstBillingDate: z.iso.date().nullable(),
  paymentDelayDays: z.number().int().min(0).max(730).nullable(),
  revenueCategory: text(100).nullable(),
  dealStatus: text(100).nullable(),
  status: z.enum(LINE_STATUSES).optional(),
  notes: text(2000).nullable().optional(),
});
const importSchema = z.object({
  overwrite: z.boolean(),
  dryRun: z.boolean(),
  customers: z
    .array(
      z.object({
        name: text(300).min(1),
        billableName: text(300).nullable(),
        vatRate: text(20).nullable(),
        paymentDelayDays: z.number().int().min(0).max(730).nullable(),
        aliases: z.array(text(300)).max(100),
        lines: z.array(seedLineSchema).max(500),
        status: z.enum(CUSTOMER_STATUSES).optional(),
        country: text(60).nullable().optional(),
        shortCode: text(40).nullable().optional(),
        groupName: text(300).nullable().optional(),
        currency: text(3).nullable().optional(),
        vatRegime: z.enum(VAT_REGIMES).nullable().optional(),
        pennylaneCustomerId: text(100).nullable().optional(),
        notes: text(2000).nullable().optional(),
      }),
    )
    .max(5000),
});

/** Importe les données d'un classeur Excel lu dans le navigateur (aperçu si `dryRun`). */
export async function importCustomers(input: z.input<typeof importSchema>) {
  const user = await requireEditor();
  return guard(async () => {
    const parsed = importSchema.parse(input);
    const batch: SeedBatch = { source: "import", customers: parsed.customers };
    const stats = await applySeed(await getDb(), [batch], user.email, {
      overwrite: parsed.overwrite,
      dryRun: parsed.dryRun,
    });
    return { stats, state: parsed.dryRun ? null : await buildState() };
  });
}
