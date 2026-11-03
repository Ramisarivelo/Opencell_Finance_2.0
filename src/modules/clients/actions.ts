"use server";

import { desc } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { norm } from "@/lib/core/text";
import { getDb } from "@/lib/db";
import { factRevenueSnapshot, mrrLine, mrrPsRow } from "@/lib/db/schema";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { requireEditor, requireUser } from "@/lib/server/session";
import { findDuplicateGroups } from "./core/duplicates";
import { referentialToRows } from "./core/excel";
import { buildReferentialSeed } from "./core/model";
import type { ReferentialSeed } from "./core/seed";
import {
  type ActionResult,
  ALIAS_SOURCES,
  BILLABLE_STATUSES,
  type BillableDetail,
  type BuildPreview,
  type ClientsState,
  END_STATUSES,
  type EndCustomerDetail,
  FREQUENCIES,
  type InvoiceVatHint,
  LINE_KINDS,
  LINE_STATUSES,
  type LineFilter,
  type LineRow,
  type LinesPage,
  type Role,
  VAT_REGIMES,
} from "./core/types";
import { buildBillableSummaries, buildEndSummaries, buildLineRows, filterLineRows } from "./core/views";
import {
  addAlias,
  applySeed,
  ClientError,
  createBillable,
  createEndCustomer,
  createLine,
  deleteBillable,
  deleteEndCustomer,
  deleteLine,
  loadEndNameIndex,
  loadHistory,
  loadLineRows,
  loadRows,
  mergeBillables,
  mergeEndCustomers,
  patchLines,
  removeAlias,
  updateBillable,
  updateEndCustomer,
  updateLineIdentity,
} from "./server/repository";
import { readBuildInputs } from "./server/sources";

/**
 * Actions serveur du module « Clients ». Lecture : tout utilisateur ; écriture : éditeur ou administrateur.
 * Elles renvoient un `ActionResult` (jamais d'exception) : en production, Next masque le message d'une erreur
 * levée dans une action, alors que l'utilisateur doit lire la cause (nom déjà pris, TVA illisible…).
 */

async function guard<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  const t = await getTranslations("clients");
  try {
    return { ok: true, data: await work() };
  } catch (error) {
    if (error instanceof ClientError) return { ok: false, error: t(`errors.${error.code}`, error.params) };
    if (error instanceof z.ZodError) return { ok: false, error: t("errors.INVALID") };
    // Conflits sous concurrence : une contrainte d'unicité qui saute après les vérifications (deux saisies
    // simultanées) ou une référence supprimée entre-temps. Le message SQL brut (requête, paramètres) n'est jamais rendu.
    const code = postgresCode(error);
    if (code === "23505") return { ok: false, error: t("errors.STALE") };
    if (code === "23503") return { ok: false, error: t("errors.NOT_FOUND") };
    console.error("[clients] action en erreur", error);
    return { ok: false, error: t("errors.UNKNOWN") };
  }
}

/** Code SQLSTATE d'une erreur Postgres, éventuellement enveloppée par Drizzle (`cause`). */
function postgresCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

// ------------------------------------------------------------------------------ lecture

type Db = Awaited<ReturnType<typeof getDb>>;

/** Clients des versions MRR (licences et services) qu'aucun client final ne reconnaît (nom ni alias). */
async function unmatchedMrrClients(db: Db): Promise<string[]> {
  const index = await loadEndNameIndex(db);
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
  const rows = await loadRows(db);
  const lineRows = buildLineRows(rows);
  const [snapshot] = await db
    .select({ fetchedAt: factRevenueSnapshot.fetchedAt, rowCount: factRevenueSnapshot.rowCount })
    .from(factRevenueSnapshot)
    .orderBy(desc(factRevenueSnapshot.fetchedAt))
    .limit(1);
  return {
    endCustomers: buildEndSummaries(rows, lineRows),
    billables: buildBillableSummaries(rows, lineRows),
    duplicates: {
      end: findDuplicateGroups(rows.ends).map((g) => g.map((c) => c.id)),
      billable: findDuplicateGroups(rows.billables).map((g) => g.map((c) => c.id)),
    },
    unmatchedMrrClients: await unmatchedMrrClients(db),
    lineCount: lineRows.length,
    gapLines: lineRows.filter((l) => l.gaps.length > 0).length,
    snapshot: snapshot ? { fetchedAt: snapshot.fetchedAt.toISOString(), rowCount: snapshot.rowCount } : null,
  };
}

export async function clientsState(): Promise<ClientsState> {
  await requireUser();
  return buildState();
}

/** Page de lignes de facturation (avec valeurs effectives et manques), filtrée côté serveur. */
export async function listLines(filter: LineFilter): Promise<LinesPage> {
  await requireUser();
  const parsed = z
    .object({
      search: z.string().max(200).optional(),
      kind: z.enum(LINE_KINDS).optional(),
      status: z.enum(LINE_STATUSES).optional(),
      gap: z.enum(["any", "billable", "vat", "frequency", "firstBilling"]).optional(),
      endCustomerId: z.uuid().optional(),
      billableCustomerId: z.uuid().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    })
    .parse(filter);
  return filterLineRows(buildLineRows(await loadRows(await getDb())), parsed);
}

export async function endCustomerDetail(id: string): Promise<EndCustomerDetail | null> {
  await requireUser();
  const rows = await loadRows(await getDb());
  const end = rows.ends.find((e) => e.id === z.uuid().parse(id));
  if (!end) return null;
  const summary = buildEndSummaries(rows, buildLineRows(rows)).find((s) => s.id === end.id);
  if (!summary) return null;
  return { ...summary, notes: end.notes, aliases: end.aliases, createdAt: end.createdAt };
}

export async function billableDetail(id: string): Promise<BillableDetail | null> {
  await requireUser();
  const rows = await loadRows(await getDb());
  const bill = rows.billables.find((b) => b.id === z.uuid().parse(id));
  if (!bill) return null;
  const lineRows = buildLineRows(rows);
  const summary = buildBillableSummaries(rows, lineRows).find((s) => s.id === bill.id);
  if (!summary) return null;
  const endIds = new Set<string>();
  for (const e of rows.ends) if (e.billableId === bill.id) endIds.add(e.id);
  for (const l of lineRows) if (l.effectiveBillableId === bill.id) endIds.add(l.endCustomerId);
  return {
    ...summary,
    city: bill.city,
    currency: bill.currency,
    notes: bill.notes,
    aliases: bill.aliases,
    endCustomers: rows.ends
      .filter((e) => endIds.has(e.id))
      .map((e) => ({ id: e.id, name: e.name }))
      .sort((a, b) => a.name.localeCompare(b.name, "fr")),
    createdAt: bill.createdAt,
  };
}

/** Classeur d'export : une ligne par ligne de facturation, relisible par l'import. */
export async function exportRows(): Promise<(string | number | null)[][]> {
  await requireUser();
  const rows = await loadRows(await getDb());
  return referentialToRows(rows, buildLineRows(rows));
}

/**
 * Dernière TVA facturée par client facturé (Fact_Revenue), rapprochée du nom, de la dénomination légale et des
 * alias de chaque fiche : sert à signaler un écart avec la TVA de la fiche. Lecture seule.
 */
export async function invoiceVatHints(): Promise<{
  hints: Record<string, InvoiceVatHint>;
  fetchedAt: string | null;
}> {
  await requireUser();
  const db = await getDb();
  const facts = await loadFactRevenue(db);
  if (!facts.snapshot) return { hints: {}, fetchedAt: null };
  const latest = new Map<string, InvoiceVatHint & { date: string }>();
  for (const line of facts.lines) {
    const key = norm(line.billableCustomer);
    if (key === "" || line.vatRate === null) continue;
    const date = line.invoiceDate ?? "";
    const current = latest.get(key);
    if (!current || date > current.date)
      latest.set(key, { rate: line.vatRate, invoiceDate: line.invoiceDate, invoiceId: line.invoiceId, date });
  }
  const hints: Record<string, InvoiceVatHint> = {};
  for (const b of (await loadRows(db)).billables) {
    for (const name of [b.name, b.legalName, ...b.aliases.map((a) => a.alias)]) {
      const hit = name ? latest.get(norm(name)) : undefined;
      if (hit) {
        hints[b.id] = { rate: hit.rate, invoiceDate: hit.invoiceDate, invoiceId: hit.invoiceId };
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
    entity: row.entity,
    entityId: row.entityId,
    before: row.before ?? null,
    after: row.after ?? null,
  }));
}

// ------------------------------------------------------------------------------ écriture : clients

const text = (max: number) => z.string().trim().max(max);
const endSchema = z.object({
  name: text(300).min(1),
  status: z.enum(END_STATUSES),
  shortCode: text(40).nullable(),
  groupName: text(300).nullable(),
  country: text(60).nullable(),
  billableCustomerId: z.uuid().nullable(),
  notes: text(2000).nullable(),
});
const billableSchema = z.object({
  name: text(300).min(1),
  legalName: text(300).nullable(),
  status: z.enum(BILLABLE_STATUSES),
  pennylaneCustomerId: text(100).nullable(),
  country: text(60).nullable(),
  city: text(120).nullable(),
  currency: text(3).min(3),
  vatRate: text(20).nullable(),
  vatRegime: z.enum(VAT_REGIMES).nullable(),
  paymentDelayDays: z.number().int().min(0).max(730).nullable(),
  notes: text(2000).nullable(),
});
const roleSchema = z.enum(["end", "billable"]);

export type CustomerSaved = { state: ClientsState; id: string };

export async function createEndCustomerAction(input: z.input<typeof endSchema>) {
  const user = await requireEditor();
  return guard(async (): Promise<CustomerSaved> => {
    const id = await createEndCustomer(await getDb(), endSchema.parse(input), user.email);
    return { state: await buildState(), id };
  });
}

export async function updateEndCustomerAction(
  id: string,
  input: z.input<typeof endSchema>,
  expectedUpdatedAt: string | null,
) {
  const user = await requireEditor();
  return guard(async (): Promise<CustomerSaved> => {
    await updateEndCustomer(
      await getDb(),
      z.uuid().parse(id),
      endSchema.parse(input),
      user.email,
      expectedUpdatedAt,
    );
    return { state: await buildState(), id };
  });
}

export async function deleteEndCustomerAction(id: string) {
  const user = await requireEditor();
  return guard(async () => {
    await deleteEndCustomer(await getDb(), z.uuid().parse(id), user.email);
    return buildState();
  });
}

export async function createBillableAction(input: z.input<typeof billableSchema>) {
  const user = await requireEditor();
  return guard(async (): Promise<CustomerSaved> => {
    const id = await createBillable(await getDb(), billableSchema.parse(input), user.email);
    return { state: await buildState(), id };
  });
}

export async function updateBillableAction(
  id: string,
  input: z.input<typeof billableSchema>,
  expectedUpdatedAt: string | null,
) {
  const user = await requireEditor();
  return guard(async (): Promise<CustomerSaved> => {
    await updateBillable(
      await getDb(),
      z.uuid().parse(id),
      billableSchema.parse(input),
      user.email,
      expectedUpdatedAt,
    );
    return { state: await buildState(), id };
  });
}

export async function deleteBillableAction(id: string) {
  const user = await requireEditor();
  return guard(async () => {
    await deleteBillable(await getDb(), z.uuid().parse(id), user.email);
    return buildState();
  });
}

export async function addAliasAction(role: Role, ownerId: string, alias: string) {
  const user = await requireEditor();
  return guard(async () => {
    await addAlias(
      await getDb(),
      roleSchema.parse(role),
      z.uuid().parse(ownerId),
      text(300).min(1).parse(alias),
      "manual",
      user.email,
    );
    return buildState();
  });
}

export async function removeAliasAction(role: Role, aliasId: string) {
  const user = await requireEditor();
  return guard(async () => {
    await removeAlias(await getDb(), roleSchema.parse(role), z.uuid().parse(aliasId), user.email);
    return buildState();
  });
}

export async function mergeEndCustomersAction(fromId: string, intoId: string) {
  const user = await requireEditor();
  return guard(async () => {
    await mergeEndCustomers(await getDb(), z.uuid().parse(fromId), z.uuid().parse(intoId), user.email);
    return buildState();
  });
}

export async function mergeBillablesAction(fromId: string, intoId: string) {
  const user = await requireEditor();
  return guard(async () => {
    await mergeBillables(await getDb(), z.uuid().parse(fromId), z.uuid().parse(intoId), user.email);
    return buildState();
  });
}

// ------------------------------------------------------------------------------ écriture : lignes

const identitySchema = z.object({
  endCustomerId: z.uuid(),
  kind: z.enum(LINE_KINDS),
  longCode: text(300).min(1),
  projectCode: text(300).nullable(),
  projectName: text(300).nullable(),
  product: text(300),
  notes: text(2000).nullable(),
});
const patchSchema = z.object({
  frequency: z.enum(FREQUENCIES).nullable().optional(),
  firstBillingDate: z.iso.date().nullable().optional(),
  vatRate: text(20).nullable().optional(),
  paymentDelayDays: z.number().int().min(0).max(730).nullable().optional(),
  billableCustomerId: z.uuid().nullable().optional(),
  status: z.enum(LINE_STATUSES).optional(),
  dealStatus: text(100).nullable().optional(),
  revenueCategory: text(100).nullable().optional(),
});

async function oneLine(db: Db, id: string): Promise<LineRow> {
  const [row] = await loadLineRows(db, [id]);
  if (!row) throw new ClientError("NOT_FOUND");
  return row;
}

export async function createLineAction(input: z.input<typeof identitySchema> & z.input<typeof patchSchema>) {
  const user = await requireEditor();
  return guard(async (): Promise<LineRow> => {
    const db = await getDb();
    const id = await createLine(
      db,
      { ...identitySchema.parse(input), ...patchSchema.parse(input) },
      user.email,
    );
    return oneLine(db, id);
  });
}

export async function updateLineIdentityAction(id: string, input: z.input<typeof identitySchema>) {
  const user = await requireEditor();
  return guard(async (): Promise<LineRow> => {
    const db = await getDb();
    await updateLineIdentity(db, z.uuid().parse(id), identitySchema.parse(input), user.email);
    return oneLine(db, id);
  });
}

/** Modification en place (périodicité, première facturation, TVA, client facturé…) : renvoie la ligne recalculée. */
export async function patchLineAction(id: string, patch: z.input<typeof patchSchema>) {
  const user = await requireEditor();
  return guard(async (): Promise<LineRow> => {
    const db = await getDb();
    await patchLines(db, [z.uuid().parse(id)], patchSchema.parse(patch), user.email);
    return oneLine(db, id);
  });
}

/** Même modification sur plusieurs lignes ; renvoie les lignes recalculées. */
export async function bulkPatchLinesAction(ids: string[], patch: z.input<typeof patchSchema>) {
  const user = await requireEditor();
  return guard(async (): Promise<LineRow[]> => {
    const db = await getDb();
    const list = z.array(z.uuid()).min(1).max(500).parse(ids);
    await patchLines(db, list, patchSchema.parse(patch), user.email);
    return loadLineRows(db, list);
  });
}

export async function deleteLineAction(id: string) {
  const user = await requireEditor();
  return guard(async () => {
    await deleteLine(await getDb(), z.uuid().parse(id), user.email);
  });
}

// ------------------------------------------------------------------------------ construction et import

const sourcesSchema = z.object({
  facts: z.boolean(),
  mrr: z.boolean(),
  billing: z.boolean(),
  legacy: z.boolean(),
});
const dimensionSchema = z
  .object({
    endCustomers: z
      .array(
        z.object({
          name: text(300).min(1),
          shortCode: text(40).nullable(),
          groupName: text(300).nullable(),
          country: text(60).nullable(),
          active: z.boolean().nullable(),
          mainBillable: text(300).nullable(),
          otherNames: z.array(text(300)).max(100),
        }),
      )
      .max(5000),
    projects: z
      .array(
        z.object({
          endCustomer: text(300).min(1),
          baseCode: text(300).min(1),
          suCode: text(300).nullable(),
          psCode: text(300).nullable(),
          name: text(300).nullable(),
          shortCode: text(40).nullable(),
          start: z.iso.date().nullable(),
          end: z.iso.date().nullable(),
          active: z.boolean().nullable(),
          prospect: z.boolean(),
          mainBillable: text(300).nullable(),
        }),
      )
      .max(20000),
    billables: z
      .array(
        z.object({
          name: text(300).min(1),
          legalName: text(300).nullable(),
          pennylaneId: text(100).nullable(),
          city: text(120).nullable(),
          country: text(60).nullable(),
        }),
      )
      .max(5000),
    pennylane: z
      .array(
        z.object({
          id: text(100).min(1),
          name: text(300).min(1),
          paymentDays: z.number().int().min(0).max(730).nullable(),
          city: text(120).nullable(),
          country: text(60).nullable(),
        }),
      )
      .max(5000),
  })
  .nullable();
const buildSchema = z.object({ sources: sourcesSchema, dimension: dimensionSchema });

async function runBuildPipeline(input: z.input<typeof buildSchema>, actor: string, dryRun: boolean) {
  const parsed = buildSchema.parse(input);
  const db = await getDb();
  const { inputs, read } = await readBuildInputs(db, parsed.sources, parsed.dimension);
  if (parsed.sources.facts && read.facts?.fetchedAt === null) throw new ClientError("NO_SNAPSHOT");
  const { seed, anomalies } = buildReferentialSeed(inputs);
  const stats = await applySeed(db, seed, actor, { dryRun });
  const preview: BuildPreview = { stats, anomalies, read };
  return preview;
}

/** Aperçu de la construction : ce qui serait créé ou complété, sans rien écrire. */
export async function previewBuild(input: z.input<typeof buildSchema>) {
  const user = await requireEditor();
  return guard(() => runBuildPipeline(input, user.email, true));
}

/**
 * Construit la base depuis Fact_Revenue (base) enrichi du classeur, des versions MRR, des compléments et de la
 * première version. Une valeur déjà saisie n'est jamais écrasée : on peut relancer sans risque.
 */
export async function runBuild(input: z.input<typeof buildSchema>) {
  const user = await requireEditor();
  return guard(async () => {
    const preview = await runBuildPipeline(input, user.email, false);
    return { preview, state: await buildState() };
  });
}

const alias = z.object({ alias: text(300), source: z.enum(ALIAS_SOURCES) });
const seedSchema = z.object({
  overwrite: z.boolean(),
  dryRun: z.boolean(),
  seed: z.object({
    endCustomers: z
      .array(
        z.object({
          name: text(300).min(1),
          shortCode: text(40).nullable().optional(),
          groupName: text(300).nullable().optional(),
          country: text(60).nullable().optional(),
          status: z.enum(END_STATUSES).optional(),
          billable: text(300).nullable().optional(),
          notes: text(2000).nullable().optional(),
          aliases: z.array(alias).max(100),
        }),
      )
      .max(5000),
    billables: z
      .array(
        z.object({
          name: text(300).min(1),
          legalName: text(300).nullable().optional(),
          status: z.enum(BILLABLE_STATUSES).optional(),
          pennylaneCustomerId: text(100).nullable().optional(),
          country: text(60).nullable().optional(),
          city: text(120).nullable().optional(),
          currency: text(3).nullable().optional(),
          vatRate: text(20).nullable().optional(),
          vatRegime: z.enum(VAT_REGIMES).nullable().optional(),
          paymentDelayDays: z.number().int().min(0).max(730).nullable().optional(),
          notes: text(2000).nullable().optional(),
          aliases: z.array(alias).max(100),
        }),
      )
      .max(5000),
    lines: z
      .array(
        z.object({
          endCustomer: text(300).min(1),
          billable: text(300).nullable(),
          kind: z.enum(LINE_KINDS),
          longCode: text(300).min(1),
          projectCode: text(300).nullable().optional(),
          projectName: text(300).nullable().optional(),
          product: text(300),
          frequency: z.enum(FREQUENCIES).nullable().optional(),
          firstBillingDate: z.iso.date().nullable().optional(),
          firstBillingSource: z.enum(["invoice", "manual"]).nullable().optional(),
          vatRate: text(20).nullable().optional(),
          paymentDelayDays: z.number().int().min(0).max(730).nullable().optional(),
          revenueCategory: text(100).nullable().optional(),
          dealStatus: text(100).nullable().optional(),
          status: z.enum(LINE_STATUSES).optional(),
          notes: text(2000).nullable().optional(),
        }),
      )
      .max(20000),
  }),
});

/** Importe le contenu d'un classeur « à plat » lu dans le navigateur (aperçu si `dryRun`). */
export async function importFlat(input: z.input<typeof seedSchema>) {
  const user = await requireEditor();
  return guard(async () => {
    const parsed = seedSchema.parse(input);
    const stats = await applySeed(await getDb(), parsed.seed as ReferentialSeed, user.email, {
      overwrite: parsed.overwrite,
      dryRun: parsed.dryRun,
    });
    return { stats, state: parsed.dryRun ? null : await buildState() };
  });
}
