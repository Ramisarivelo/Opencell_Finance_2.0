import "server-only";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  auditLog,
  billableCustomer,
  billableCustomerAlias,
  billingLine,
  endCustomer,
  endCustomerAlias,
} from "@/lib/db/schema";
import type { ManualValues } from "@/modules/billing/engine/reference/manual";
import { buildReferentialCatalog } from "../core/catalog";
import { baseCodeOf, codeKey, kindOfCode } from "../core/codes";
import { customerKey, lineKeyOf } from "../core/keys";
import { mergeCompletions, projectReferential, referentialVat } from "../core/projection";
import type { BillRecord, EndRecord, LineRecord, ReferentialRows } from "../core/records";
import type { ReferentialSeed } from "../core/seed";
import type {
  Alias,
  AliasSource,
  ApplyStats,
  BillableInput,
  BillableStatus,
  BillingFrequency,
  EndCustomerInput,
  EndCustomerStatus,
  LineIdentityInput,
  LineKind,
  LinePatch,
  LineStatus,
  Role,
  VatRegime,
} from "../core/types";
import { parseVatRate, sameVatRate } from "../core/vat";
import { buildLineRows } from "../core/views";

/**
 * Persistance du module « Clients » (Neon / PGlite).
 *
 * Toute écriture passe par une transaction et laisse une trace dans `audit_log`. Les erreurs portent un code
 * stable (`ClientError.code`) : l'interface les rend dans la langue de l'utilisateur (`clients.errors.<code>`).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;
type EndRow = typeof endCustomer.$inferSelect;
type BillRow = typeof billableCustomer.$inferSelect;
type LineRow = typeof billingLine.$inferSelect;

export type ClientErrorCode =
  | "NAME_REQUIRED"
  | "NAME_EXISTS"
  | "ALIAS_EXISTS"
  | "NOT_FOUND"
  | "VAT_INVALID"
  | "STALE"
  | "LINE_EXISTS"
  | "CODE_REQUIRED"
  | "NO_SNAPSHOT"
  | "MERGE_SELF";

export class ClientError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    readonly params: Record<string, string> = {},
  ) {
    super(code);
    this.name = "ClientError";
  }
}

const clean = (value: string | null | undefined): string | null => {
  const text = value?.trim();
  return text ? text : null;
};

function vatOrThrow(value: string | null | undefined): string | null {
  const text = clean(value);
  if (text === null) return null;
  const ratio = parseVatRate(text);
  if (ratio === null) throw new ClientError("VAT_INVALID", { value: text });
  return ratio;
}

// ------------------------------------------------------------------------------ lecture

const iso = (date: Date) => date.toISOString();
const asAliases = <T extends { id: string; alias: string; source: string }>(rows: T[]): Alias[] =>
  rows.map((a) => ({ id: a.id, alias: a.alias, source: a.source as AliasSource }));

function toEnd(row: EndRow, aliases: Alias[]): EndRecord {
  return {
    id: row.id,
    name: row.name,
    status: row.status as EndCustomerStatus,
    shortCode: row.shortCode,
    groupName: row.groupName,
    country: row.country,
    billableId: row.billableCustomerId,
    notes: row.notes,
    aliases,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy,
  };
}

function toBill(row: BillRow, aliases: Alias[]): BillRecord {
  return {
    id: row.id,
    name: row.name,
    legalName: row.legalName,
    status: row.status as BillableStatus,
    pennylaneId: row.pennylaneCustomerId,
    country: row.country,
    city: row.city,
    currency: row.currency,
    vatRate: row.vatRate === null ? null : (parseVatRate(row.vatRate) ?? row.vatRate),
    vatRegime: row.vatRegime as VatRegime | null,
    delay: row.paymentDelayDays,
    notes: row.notes,
    aliases,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy,
  };
}

function toLine(row: LineRow): LineRecord {
  return {
    id: row.id,
    endId: row.endCustomerId,
    billableId: row.billableCustomerId,
    kind: row.kind as LineKind,
    longCode: row.longCode,
    projectCode: row.projectCode,
    projectName: row.projectName,
    product: row.product,
    frequency: row.frequency as BillingFrequency | null,
    firstBillingDate: row.firstBillingDate,
    firstBillingSource: row.firstBillingSource as "invoice" | "manual" | null,
    vatRate: row.vatRate === null ? null : (parseVatRate(row.vatRate) ?? row.vatRate),
    delay: row.paymentDelayDays,
    revenueCategory: row.revenueCategory,
    dealStatus: row.dealStatus,
    status: row.status as LineStatus,
    notes: row.notes,
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy,
  };
}

function group<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return out;
}

/** Toute la base (clients finaux, clients facturés, alias, lignes) : quelques centaines de lignes. */
export async function loadRows(db: Executor): Promise<ReferentialRows> {
  const [ends, endAliases, bills, billAliases, lines] = await Promise.all([
    db.select().from(endCustomer),
    db.select().from(endCustomerAlias),
    db.select().from(billableCustomer),
    db.select().from(billableCustomerAlias),
    db.select().from(billingLine),
  ]);
  const endAliasOf = group(endAliases, (a) => a.endCustomerId);
  const billAliasOf = group(billAliases, (a) => a.billableCustomerId);
  return {
    ends: ends.map((e) => toEnd(e, asAliases(endAliasOf.get(e.id) ?? []))),
    billables: bills.map((b) => toBill(b, asAliases(billAliasOf.get(b.id) ?? []))),
    lines: lines.map(toLine),
  };
}

/** Lignes (avec valeurs effectives) pour des identifiants donnés : sans relire toute la base. */
export async function loadLineRows(db: Executor, ids: string[]) {
  if (ids.length === 0) return [];
  const lines = await db.select().from(billingLine).where(inArray(billingLine.id, ids));
  const endIds = [...new Set(lines.map((l) => l.endCustomerId))];
  const [ends, bills] = await Promise.all([
    endIds.length ? db.select().from(endCustomer).where(inArray(endCustomer.id, endIds)) : [],
    db.select().from(billableCustomer),
  ]);
  return buildLineRows({
    ends: ends.map((e) => toEnd(e, [])),
    billables: bills.map((b) => toBill(b, [])),
    lines: lines.map(toLine),
  });
}

/** Compléments de facturation issus de la base (voir `core/projection.ts`). */
export async function loadReferentialCompletions(db: Executor) {
  return projectReferential(await loadRows(db));
}

export { mergeCompletions };

/** Un taux de TVA par nom (client final, client facturé, alias) pour le cut-off. */
export async function loadReferentialVat(db: Executor) {
  return referentialVat(await loadRows(db));
}

/** Catalogue de création de lignes MRR / PS (voir `core/catalog.ts`). */
export async function loadReferentialCatalog(db: Executor) {
  return buildReferentialCatalog(await loadRows(db));
}

/** Index nom normalisé → client final (noms et alias), pour résoudre les clients d'une version MRR. */
export async function loadEndNameIndex(db: Executor): Promise<Map<string, string>> {
  const [names, aliases] = await Promise.all([
    db.select({ key: endCustomer.nameKey, id: endCustomer.id }).from(endCustomer),
    db.select({ key: endCustomerAlias.aliasKey, id: endCustomerAlias.endCustomerId }).from(endCustomerAlias),
  ]);
  const index = new Map<string, string>();
  for (const a of aliases) index.set(a.key, a.id);
  for (const n of names) index.set(n.key, n.id);
  return index;
}

/** Client final désigné par un nom (nom ou alias), `null` s'il est inconnu. */
export async function resolveEndCustomerId(db: Executor, name: string): Promise<string | null> {
  const key = customerKey(name);
  if (key === "") return null;
  const [byName] = await db
    .select({ id: endCustomer.id })
    .from(endCustomer)
    .where(eq(endCustomer.nameKey, key));
  if (byName) return byName.id;
  const [byAlias] = await db
    .select({ id: endCustomerAlias.endCustomerId })
    .from(endCustomerAlias)
    .where(eq(endCustomerAlias.aliasKey, key));
  return byAlias?.id ?? null;
}

export async function resolveBillableId(db: Executor, name: string): Promise<string | null> {
  const key = customerKey(name);
  if (key === "") return null;
  const [byName] = await db
    .select({ id: billableCustomer.id })
    .from(billableCustomer)
    .where(eq(billableCustomer.nameKey, key));
  if (byName) return byName.id;
  const [byAlias] = await db
    .select({ id: billableCustomerAlias.billableCustomerId })
    .from(billableCustomerAlias)
    .where(eq(billableCustomerAlias.aliasKey, key));
  return byAlias?.id ?? null;
}

/** Journal du module (plus récent d'abord). */
export async function loadHistory(db: Executor, limit = 200) {
  return db
    .select()
    .from(auditLog)
    .where(eq(auditLog.module, "clients"))
    .orderBy(desc(auditLog.at))
    .limit(limit);
}

// ------------------------------------------------------------------------------ écriture : utilitaires

async function audit(
  tx: Tx,
  actor: string,
  action: string,
  entity: string,
  entityId: string | null,
  before: unknown,
  after: unknown,
) {
  await tx.insert(auditLog).values({ actor, module: "clients", action, entity, entityId, before, after });
}

async function assertEndNameFree(tx: Tx, name: string, exceptId: string | null) {
  const key = customerKey(name);
  if (key === "") throw new ClientError("NAME_REQUIRED");
  const [byName] = await tx
    .select({ id: endCustomer.id })
    .from(endCustomer)
    .where(eq(endCustomer.nameKey, key));
  if (byName && byName.id !== exceptId) throw new ClientError("NAME_EXISTS", { name });
  const [byAlias] = await tx
    .select({ id: endCustomerAlias.endCustomerId })
    .from(endCustomerAlias)
    .where(eq(endCustomerAlias.aliasKey, key));
  if (byAlias && byAlias.id !== exceptId) throw new ClientError("NAME_EXISTS", { name });
}

async function assertBillableNameFree(tx: Tx, name: string, exceptId: string | null) {
  const key = customerKey(name);
  if (key === "") throw new ClientError("NAME_REQUIRED");
  const [byName] = await tx
    .select({ id: billableCustomer.id })
    .from(billableCustomer)
    .where(eq(billableCustomer.nameKey, key));
  if (byName && byName.id !== exceptId) throw new ClientError("NAME_EXISTS", { name });
  const [byAlias] = await tx
    .select({ id: billableCustomerAlias.billableCustomerId })
    .from(billableCustomerAlias)
    .where(eq(billableCustomerAlias.aliasKey, key));
  if (byAlias && byAlias.id !== exceptId) throw new ClientError("NAME_EXISTS", { name });
}

// ------------------------------------------------------------------------------ clients finaux

function endValues(input: EndCustomerInput) {
  return {
    status: input.status,
    shortCode: clean(input.shortCode)?.toUpperCase() ?? null,
    groupName: clean(input.groupName),
    country: clean(input.country),
    billableCustomerId: input.billableCustomerId,
    notes: clean(input.notes),
  };
}

export async function createEndCustomer(db: Db, input: EndCustomerInput, actor: string): Promise<string> {
  const name = clean(input.name);
  if (!name) throw new ClientError("NAME_REQUIRED");
  const values = endValues(input);
  return db.transaction(async (tx) => {
    await assertEndNameFree(tx, name, null);
    const [row] = await tx
      .insert(endCustomer)
      .values({ name, nameKey: customerKey(name), ...values, createdBy: actor, updatedBy: actor })
      .returning({ id: endCustomer.id });
    await audit(tx, actor, "end.create", "end_customer", row.id, null, { name, ...values });
    return row.id;
  });
}

export async function updateEndCustomer(
  db: Db,
  id: string,
  input: EndCustomerInput,
  actor: string,
  expectedUpdatedAt: string | null = null,
): Promise<void> {
  const name = clean(input.name);
  if (!name) throw new ClientError("NAME_REQUIRED");
  const values = endValues(input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(endCustomer).where(eq(endCustomer.id, id)).for("update");
    if (!before) throw new ClientError("NOT_FOUND");
    if (expectedUpdatedAt !== null && before.updatedAt.toISOString() !== expectedUpdatedAt)
      throw new ClientError("STALE");
    const nameKey = customerKey(name);
    if (nameKey !== before.nameKey) {
      await assertEndNameFree(tx, name, id);
      // L'ancien nom reste un alias : les lignes MRR qui l'utilisent continuent d'être reconnues.
      await tx.delete(endCustomerAlias).where(eq(endCustomerAlias.aliasKey, nameKey));
      await tx
        .insert(endCustomerAlias)
        .values({
          endCustomerId: id,
          alias: before.name,
          aliasKey: before.nameKey,
          source: "manual",
          createdBy: actor,
        })
        .onConflictDoNothing();
    }
    await tx
      .update(endCustomer)
      .set({ name, nameKey, ...values, updatedAt: new Date(), updatedBy: actor })
      .where(eq(endCustomer.id, id));
    await audit(tx, actor, "end.update", "end_customer", id, before, { name, ...values });
  });
}

export async function deleteEndCustomer(db: Db, id: string, actor: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(endCustomer).where(eq(endCustomer.id, id));
    if (!before) throw new ClientError("NOT_FOUND");
    const lines = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(billingLine)
      .where(eq(billingLine.endCustomerId, id));
    await tx.delete(endCustomer).where(eq(endCustomer.id, id));
    await audit(tx, actor, "end.delete", "end_customer", id, { ...before, lines: lines[0]?.n ?? 0 }, null);
  });
}

// ------------------------------------------------------------------------------ clients facturés

function billableValues(input: BillableInput) {
  return {
    legalName: clean(input.legalName),
    status: input.status,
    pennylaneCustomerId: clean(input.pennylaneCustomerId),
    country: clean(input.country),
    city: clean(input.city),
    currency: clean(input.currency)?.toUpperCase() ?? "EUR",
    vatRate: vatOrThrow(input.vatRate),
    vatRegime: input.vatRegime,
    paymentDelayDays: input.paymentDelayDays,
    notes: clean(input.notes),
  };
}

export async function createBillable(db: Db, input: BillableInput, actor: string): Promise<string> {
  const name = clean(input.name);
  if (!name) throw new ClientError("NAME_REQUIRED");
  const values = billableValues(input);
  return db.transaction(async (tx) => {
    await assertBillableNameFree(tx, name, null);
    const [row] = await tx
      .insert(billableCustomer)
      .values({ name, nameKey: customerKey(name), ...values, createdBy: actor, updatedBy: actor })
      .returning({ id: billableCustomer.id });
    await audit(tx, actor, "billable.create", "billable_customer", row.id, null, { name, ...values });
    return row.id;
  });
}

export async function updateBillable(
  db: Db,
  id: string,
  input: BillableInput,
  actor: string,
  expectedUpdatedAt: string | null = null,
): Promise<void> {
  const name = clean(input.name);
  if (!name) throw new ClientError("NAME_REQUIRED");
  const values = billableValues(input);
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(billableCustomer)
      .where(eq(billableCustomer.id, id))
      .for("update");
    if (!before) throw new ClientError("NOT_FOUND");
    if (expectedUpdatedAt !== null && before.updatedAt.toISOString() !== expectedUpdatedAt)
      throw new ClientError("STALE");
    const nameKey = customerKey(name);
    if (nameKey !== before.nameKey) {
      await assertBillableNameFree(tx, name, id);
      await tx.delete(billableCustomerAlias).where(eq(billableCustomerAlias.aliasKey, nameKey));
      await tx
        .insert(billableCustomerAlias)
        .values({
          billableCustomerId: id,
          alias: before.name,
          aliasKey: before.nameKey,
          source: "manual",
          createdBy: actor,
        })
        .onConflictDoNothing();
    }
    await tx
      .update(billableCustomer)
      .set({ name, nameKey, ...values, updatedAt: new Date(), updatedBy: actor })
      .where(eq(billableCustomer.id, id));
    await audit(tx, actor, "billable.update", "billable_customer", id, before, { name, ...values });
  });
}

export async function deleteBillable(db: Db, id: string, actor: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(billableCustomer).where(eq(billableCustomer.id, id));
    if (!before) throw new ClientError("NOT_FOUND");
    await tx.delete(billableCustomer).where(eq(billableCustomer.id, id));
    await audit(tx, actor, "billable.delete", "billable_customer", id, before, null);
  });
}

// ------------------------------------------------------------------------------ alias

export async function addAlias(
  db: Db,
  role: Role,
  ownerId: string,
  alias: string,
  source: AliasSource,
  actor: string,
): Promise<void> {
  const text = clean(alias);
  if (!text) throw new ClientError("NAME_REQUIRED");
  const key = customerKey(text);
  await db.transaction(async (tx) => {
    if (role === "end") {
      const [owner] = await tx
        .select({ nameKey: endCustomer.nameKey })
        .from(endCustomer)
        .where(eq(endCustomer.id, ownerId));
      if (!owner) throw new ClientError("NOT_FOUND");
      if (owner.nameKey === key) return;
      const existing = await resolveEndCustomerId(tx, text);
      if (existing === ownerId) return;
      if (existing) throw new ClientError("ALIAS_EXISTS", { alias: text });
      await tx
        .insert(endCustomerAlias)
        .values({ endCustomerId: ownerId, alias: text, aliasKey: key, source, createdBy: actor });
    } else {
      const [owner] = await tx
        .select({ nameKey: billableCustomer.nameKey })
        .from(billableCustomer)
        .where(eq(billableCustomer.id, ownerId));
      if (!owner) throw new ClientError("NOT_FOUND");
      if (owner.nameKey === key) return;
      const existing = await resolveBillableId(tx, text);
      if (existing === ownerId) return;
      if (existing) throw new ClientError("ALIAS_EXISTS", { alias: text });
      await tx
        .insert(billableCustomerAlias)
        .values({ billableCustomerId: ownerId, alias: text, aliasKey: key, source, createdBy: actor });
    }
    await audit(
      tx,
      actor,
      "alias.add",
      role === "end" ? "end_customer" : "billable_customer",
      ownerId,
      null,
      { alias: text },
    );
  });
}

export async function removeAlias(db: Db, role: Role, aliasId: string, actor: string): Promise<void> {
  await db.transaction(async (tx) => {
    if (role === "end") {
      const [row] = await tx.delete(endCustomerAlias).where(eq(endCustomerAlias.id, aliasId)).returning();
      if (!row) throw new ClientError("NOT_FOUND");
      await audit(tx, actor, "alias.remove", "end_customer", row.endCustomerId, { alias: row.alias }, null);
    } else {
      const [row] = await tx
        .delete(billableCustomerAlias)
        .where(eq(billableCustomerAlias.id, aliasId))
        .returning();
      if (!row) throw new ClientError("NOT_FOUND");
      await audit(
        tx,
        actor,
        "alias.remove",
        "billable_customer",
        row.billableCustomerId,
        { alias: row.alias },
        null,
      );
    }
  });
}

// ------------------------------------------------------------------------------ lignes

function identityValues(input: LineIdentityInput) {
  const longCode = input.longCode.trim();
  if (longCode === "") throw new ClientError("CODE_REQUIRED");
  const product = input.product.trim();
  return {
    endCustomerId: input.endCustomerId,
    kind: input.kind,
    longCode,
    projectCode: clean(input.projectCode) ?? baseCodeOf(longCode),
    projectName: clean(input.projectName),
    product,
    lineKey: lineKeyOf(longCode, product),
    notes: clean(input.notes),
  };
}

function patchValues(patch: LinePatch) {
  const set: Partial<typeof billingLine.$inferInsert> = {};
  if ("frequency" in patch) set.frequency = patch.frequency ?? null;
  if ("firstBillingDate" in patch) {
    set.firstBillingDate = patch.firstBillingDate ?? null;
    // Une date saisie n'est plus « observée » : elle sert d'ancre tant qu'aucune facture n'existe.
    set.firstBillingSource = patch.firstBillingDate ? "manual" : null;
  }
  if ("vatRate" in patch) set.vatRate = vatOrThrow(patch.vatRate);
  if ("paymentDelayDays" in patch) set.paymentDelayDays = patch.paymentDelayDays ?? null;
  if ("billableCustomerId" in patch) set.billableCustomerId = patch.billableCustomerId ?? null;
  if ("status" in patch && patch.status) set.status = patch.status;
  if ("dealStatus" in patch) set.dealStatus = clean(patch.dealStatus);
  if ("revenueCategory" in patch) set.revenueCategory = clean(patch.revenueCategory);
  return set;
}

async function assertLineFree(tx: Tx, kind: string, lineKey: string, exceptId: string | null) {
  const [clash] = await tx
    .select({ id: billingLine.id })
    .from(billingLine)
    .where(and(eq(billingLine.kind, kind), eq(billingLine.lineKey, lineKey)));
  if (clash && clash.id !== exceptId) throw new ClientError("LINE_EXISTS");
}

export async function createLine(
  db: Db,
  input: LineIdentityInput & LinePatch,
  actor: string,
): Promise<string> {
  const identity = identityValues(input);
  const patch = patchValues(input);
  return db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: endCustomer.id })
      .from(endCustomer)
      .where(eq(endCustomer.id, identity.endCustomerId));
    if (!owner) throw new ClientError("NOT_FOUND");
    await assertLineFree(tx, identity.kind, identity.lineKey, null);
    const [row] = await tx
      .insert(billingLine)
      .values({ ...identity, ...patch, createdBy: actor, updatedBy: actor })
      .returning({ id: billingLine.id });
    await audit(tx, actor, "line.create", "billing_line", row.id, null, { ...identity, ...patch });
    return row.id;
  });
}

/** Identité d'une ligne : client final, type, codes, produit, projet. */
export async function updateLineIdentity(
  db: Db,
  id: string,
  input: LineIdentityInput,
  actor: string,
): Promise<void> {
  const identity = identityValues(input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(billingLine).where(eq(billingLine.id, id)).for("update");
    if (!before) throw new ClientError("NOT_FOUND");
    await assertLineFree(tx, identity.kind, identity.lineKey, id);
    await tx
      .update(billingLine)
      .set({ ...identity, updatedAt: new Date(), updatedBy: actor })
      .where(eq(billingLine.id, id));
    await audit(tx, actor, "line.update", "billing_line", id, before, identity);
  });
}

/** Modification en place d'un ou plusieurs champs (périodicité, première facturation, TVA…), sans conflit de version. */
export async function patchLines(db: Db, ids: string[], patch: LinePatch, actor: string): Promise<number> {
  const set = patchValues(patch);
  if (ids.length === 0 || Object.keys(set).length === 0) return 0;
  return db.transaction(async (tx) => {
    const before = await tx.select().from(billingLine).where(inArray(billingLine.id, ids));
    if (before.length === 0) throw new ClientError("NOT_FOUND");
    await tx
      .update(billingLine)
      .set({ ...set, updatedAt: new Date(), updatedBy: actor })
      .where(inArray(billingLine.id, ids));
    await audit(
      tx,
      actor,
      ids.length > 1 ? "line.bulk" : "line.patch",
      "billing_line",
      ids.length === 1 ? ids[0] : null,
      ids.length === 1
        ? Object.fromEntries(Object.keys(set).map((k) => [k, (before[0] as Record<string, unknown>)[k]]))
        : { lines: ids.length },
      { ...set, lines: ids.length },
    );
    return before.length;
  });
}

export async function deleteLine(db: Db, id: string, actor: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(billingLine).where(eq(billingLine.id, id)).returning();
    if (!row) throw new ClientError("NOT_FOUND");
    await audit(tx, actor, "line.delete", "billing_line", id, row, null);
  });
}

// ------------------------------------------------------------------------------ fusion

function fill<T extends Record<string, unknown>>(target: T, source: T, fields: (keyof T)[]): Partial<T> {
  const patch: Partial<T> = {};
  for (const field of fields)
    if (
      (target[field] === null || target[field] === undefined || target[field] === "") &&
      source[field] !== null &&
      source[field] !== undefined
    )
      patch[field] = source[field];
  return patch;
}

/** Fusionne `fromId` dans `intoId` : alias, lignes et nom suivent ; la fiche source disparaît. */
export async function mergeEndCustomers(
  db: Db,
  fromId: string,
  intoId: string,
  actor: string,
): Promise<void> {
  if (fromId === intoId) throw new ClientError("MERGE_SELF");
  await db.transaction(async (tx) => {
    const [from] = await tx.select().from(endCustomer).where(eq(endCustomer.id, fromId)).for("update");
    const [into] = await tx.select().from(endCustomer).where(eq(endCustomer.id, intoId)).for("update");
    if (!from || !into) throw new ClientError("NOT_FOUND");
    await tx
      .update(endCustomerAlias)
      .set({ endCustomerId: intoId })
      .where(eq(endCustomerAlias.endCustomerId, fromId));
    await tx
      .insert(endCustomerAlias)
      .values({
        endCustomerId: intoId,
        alias: from.name,
        aliasKey: from.nameKey,
        source: "merge",
        createdBy: actor,
      })
      .onConflictDoNothing();
    await tx.update(billingLine).set({ endCustomerId: intoId }).where(eq(billingLine.endCustomerId, fromId));
    const patch = fill(into, from, ["shortCode", "groupName", "country", "billableCustomerId", "notes"]);
    await tx.delete(endCustomer).where(eq(endCustomer.id, fromId));
    await tx
      .update(endCustomer)
      .set({ ...patch, updatedAt: new Date(), updatedBy: actor })
      .where(eq(endCustomer.id, intoId));
    await audit(
      tx,
      actor,
      "end.merge",
      "end_customer",
      intoId,
      { from: from.name, into: into.name },
      { merged: from.name },
    );
  });
}

export async function mergeBillables(db: Db, fromId: string, intoId: string, actor: string): Promise<void> {
  if (fromId === intoId) throw new ClientError("MERGE_SELF");
  await db.transaction(async (tx) => {
    const [from] = await tx
      .select()
      .from(billableCustomer)
      .where(eq(billableCustomer.id, fromId))
      .for("update");
    const [into] = await tx
      .select()
      .from(billableCustomer)
      .where(eq(billableCustomer.id, intoId))
      .for("update");
    if (!from || !into) throw new ClientError("NOT_FOUND");
    await tx
      .update(billableCustomerAlias)
      .set({ billableCustomerId: intoId })
      .where(eq(billableCustomerAlias.billableCustomerId, fromId));
    await tx
      .insert(billableCustomerAlias)
      .values({
        billableCustomerId: intoId,
        alias: from.name,
        aliasKey: from.nameKey,
        source: "merge",
        createdBy: actor,
      })
      .onConflictDoNothing();
    await tx
      .update(endCustomer)
      .set({ billableCustomerId: intoId })
      .where(eq(endCustomer.billableCustomerId, fromId));
    await tx
      .update(billingLine)
      .set({ billableCustomerId: intoId })
      .where(eq(billingLine.billableCustomerId, fromId));
    const patch = fill(into, from, [
      "legalName",
      "pennylaneCustomerId",
      "country",
      "city",
      "vatRate",
      "vatRegime",
      "paymentDelayDays",
      "notes",
    ]);
    await tx.delete(billableCustomer).where(eq(billableCustomer.id, fromId));
    await tx
      .update(billableCustomer)
      .set({ ...patch, updatedAt: new Date(), updatedBy: actor })
      .where(eq(billableCustomer.id, intoId));
    await audit(
      tx,
      actor,
      "billable.merge",
      "billable_customer",
      intoId,
      { from: from.name, into: into.name },
      { merged: from.name },
    );
  });
}

// ------------------------------------------------------------------------------ construction : écriture de la base

class DryRun extends Error {}

const CHUNK = 400;
const chunks = <T>(items: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
};

type PendingBill = typeof billableCustomer.$inferInsert & { id: string };
type PendingEnd = typeof endCustomer.$inferInsert & { id: string };
type PendingLine = typeof billingLine.$inferInsert & { id: string };

/** Valeurs de `incoming` pour les champs vides de `current` (ou tous, avec `overwrite`). */
function diff(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
  overwrite: boolean,
  replaceable: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(incoming)) {
    if (value === null || value === undefined || value === "") continue;
    const existing = current[field];
    const empty = existing === null || existing === undefined || existing === "";
    // La TVA revient de la base en « 0.200000 » : on compare des taux, pas des chaînes.
    const same =
      field === "vatRate" && !empty ? sameVatRate(String(existing), String(value)) : existing === value;
    if (empty || (overwrite && replaceable.includes(field) && !same)) out[field] = value;
  }
  return out;
}

/**
 * Écrit le résultat d'une construction ou d'un import dans la base. Par défaut, une valeur déjà renseignée
 * n'est JAMAIS écrasée (on peut relancer sans risque) ; `overwrite` (import Excel) la remplace.
 * Calcul en mémoire puis insertions groupées (plusieurs milliers de lignes en une transaction).
 */
export async function applySeed(
  db: Db,
  seed: ReferentialSeed,
  actor: string,
  options: { overwrite?: boolean; dryRun?: boolean } = {},
): Promise<ApplyStats> {
  const overwrite = options.overwrite ?? false;
  const stats: ApplyStats = {
    endCreated: 0,
    endUpdated: 0,
    billableCreated: 0,
    billableUpdated: 0,
    aliasesAdded: 0,
    linesCreated: 0,
    linesUpdated: 0,
    conflicts: [],
  };
  try {
    await db.transaction(async (tx) => {
      const [ends, endAliases, bills, billAliases, lines] = await Promise.all([
        tx.select().from(endCustomer),
        tx.select().from(endCustomerAlias),
        tx.select().from(billableCustomer),
        tx.select().from(billableCustomerAlias),
        tx.select().from(billingLine),
      ]);
      const endIndex = new Map<string, string>();
      for (const a of endAliases) endIndex.set(a.aliasKey, a.endCustomerId);
      for (const e of ends) endIndex.set(e.nameKey, e.id);
      const billIndex = new Map<string, string>();
      for (const a of billAliases) billIndex.set(a.aliasKey, a.billableCustomerId);
      for (const b of bills) billIndex.set(b.nameKey, b.id);
      const billByPennylane = new Map<string, string>();
      for (const b of bills) if (b.pennylaneCustomerId) billByPennylane.set(b.pennylaneCustomerId, b.id);
      const endRows = new Map<string, EndRow | PendingEnd>(ends.map((e) => [e.id, e]));
      const billRows = new Map<string, BillRow | PendingBill>(bills.map((b) => [b.id, b]));
      const lineIndex = new Map<string, LineRow | PendingLine>();
      for (const l of lines) lineIndex.set(`${l.kind}|${l.lineKey}`, l);

      const newBills: PendingBill[] = [];
      const newEnds: PendingEnd[] = [];
      const newLines: PendingLine[] = [];
      const newBillAliases: (typeof billableCustomerAlias.$inferInsert)[] = [];
      const newEndAliases: (typeof endCustomerAlias.$inferInsert)[] = [];
      const pendingIds = new Set<string>();
      const billPatches = new Map<string, Record<string, unknown>>();
      const endPatches = new Map<string, Record<string, unknown>>();
      const linePatches = new Map<string, Record<string, unknown>>();

      const apply = (
        id: string,
        rows: Map<string, { [k: string]: unknown }>,
        patches: Map<string, Record<string, unknown>>,
        incoming: Record<string, unknown>,
        replaceable: string[],
      ): boolean => {
        const current = { ...(rows.get(id) ?? {}), ...(patches.get(id) ?? {}) };
        const patch = diff(current, incoming, overwrite, replaceable);
        if (Object.keys(patch).length === 0) return false;
        if (pendingIds.has(id)) Object.assign(rows.get(id) as object, patch);
        else patches.set(id, { ...(patches.get(id) ?? {}), ...patch });
        return true;
      };

      const ensureBill = (name: string): string => {
        const key = customerKey(name);
        const found = billIndex.get(key);
        if (found) return found;
        const id = crypto.randomUUID();
        const row: PendingBill = { id, name: name.trim(), nameKey: key, createdBy: actor, updatedBy: actor };
        newBills.push(row);
        billRows.set(id, row);
        pendingIds.add(id);
        billIndex.set(key, id);
        stats.billableCreated++;
        return id;
      };
      const ensureEnd = (name: string): string => {
        const key = customerKey(name);
        const found = endIndex.get(key);
        if (found) return found;
        const id = crypto.randomUUID();
        const row: PendingEnd = { id, name: name.trim(), nameKey: key, createdBy: actor, updatedBy: actor };
        newEnds.push(row);
        endRows.set(id, row);
        pendingIds.add(id);
        endIndex.set(key, id);
        stats.endCreated++;
        return id;
      };

      const touchedBills = new Set<string>();
      const touchedEnds = new Set<string>();

      // Clients facturés
      for (const b of seed.billables) {
        if (customerKey(b.name) === "") continue;
        const id =
          (b.pennylaneCustomerId ? billByPennylane.get(b.pennylaneCustomerId) : undefined) ??
          ensureBill(b.name);
        if (b.pennylaneCustomerId) billByPennylane.set(b.pennylaneCustomerId, id);
        const created = pendingIds.has(id);
        const changed = apply(
          id,
          billRows,
          billPatches,
          {
            legalName: clean(b.legalName),
            status: b.status,
            pennylaneCustomerId: clean(b.pennylaneCustomerId),
            country: clean(b.country),
            city: clean(b.city),
            currency: clean(b.currency)?.toUpperCase(),
            vatRate: vatOrThrow(b.vatRate),
            vatRegime: b.vatRegime,
            paymentDelayDays: b.paymentDelayDays,
            notes: clean(b.notes),
          },
          [
            "legalName",
            "status",
            "pennylaneCustomerId",
            "country",
            "city",
            "currency",
            "vatRate",
            "vatRegime",
            "paymentDelayDays",
            "notes",
          ],
        );
        if (changed && !created) touchedBills.add(id);
        const aliases = [...b.aliases];
        if (b.legalName) aliases.push({ alias: b.legalName, source: "pennylane" });
        // Retrouvé par son identifiant Pennylane sous un autre nom : ce nom devient un alias.
        if (customerKey(billRows.get(id)?.name) !== customerKey(b.name))
          aliases.push({ alias: b.name, source: "excel" });
        for (const a of aliases) {
          const key = customerKey(a.alias);
          if (key === "") continue;
          const owner = billIndex.get(key);
          if (owner === id) continue;
          if (owner) {
            stats.conflicts.push(a.alias);
            continue;
          }
          billIndex.set(key, id);
          newBillAliases.push({
            billableCustomerId: id,
            alias: a.alias.trim(),
            aliasKey: key,
            source: a.source,
            createdBy: actor,
          });
          stats.aliasesAdded++;
        }
      }

      // Clients finaux
      for (const e of seed.endCustomers) {
        if (customerKey(e.name) === "") continue;
        const id = ensureEnd(e.name);
        const created = pendingIds.has(id);
        const billableId = e.billable ? ensureBill(e.billable) : null;
        const changed = apply(
          id,
          endRows,
          endPatches,
          {
            shortCode: clean(e.shortCode)?.toUpperCase(),
            groupName: clean(e.groupName),
            country: clean(e.country),
            status: e.status,
            billableCustomerId: billableId,
            notes: clean(e.notes),
          },
          ["shortCode", "groupName", "country", "status", "billableCustomerId", "notes"],
        );
        if (changed && !created) touchedEnds.add(id);
        for (const a of e.aliases) {
          const key = customerKey(a.alias);
          if (key === "") continue;
          const owner = endIndex.get(key);
          if (owner === id) continue;
          if (owner) {
            stats.conflicts.push(a.alias);
            continue;
          }
          endIndex.set(key, id);
          newEndAliases.push({
            endCustomerId: id,
            alias: a.alias.trim(),
            aliasKey: key,
            source: a.source,
            createdBy: actor,
          });
          stats.aliasesAdded++;
        }
      }

      // Lignes
      for (const l of seed.lines) {
        const code = l.longCode.trim();
        if (code === "" || customerKey(l.endCustomer) === "") continue;
        const endId = ensureEnd(l.endCustomer);
        const billableId = l.billable ? ensureBill(l.billable) : null;
        const product = l.product.trim();
        const lineKey = lineKeyOf(code, product);
        const slot = `${l.kind}|${lineKey}`;
        let existing = lineIndex.get(slot);
        // Une ligne connue sans produit adopte le produit de la source qui le précise.
        if (!existing && product !== "") {
          const bare = [...lineIndex.values()].find(
            (x) =>
              x.kind === l.kind &&
              x.endCustomerId === endId &&
              x.product === "" &&
              codeKey(x.longCode) === codeKey(code),
          );
          if (bare) {
            lineIndex.delete(`${bare.kind}|${bare.lineKey}`);
            lineIndex.set(slot, bare);
            if (pendingIds.has(bare.id as string)) Object.assign(bare, { product, lineKey });
            else
              linePatches.set(bare.id as string, {
                ...(linePatches.get(bare.id as string) ?? {}),
                product,
                lineKey,
              });
            existing = bare;
            stats.linesUpdated++;
          }
        }
        const incoming = {
          billableCustomerId: billableId,
          projectCode: clean(l.projectCode),
          projectName: clean(l.projectName),
          frequency: l.frequency,
          firstBillingDate: l.firstBillingDate,
          firstBillingSource: l.firstBillingDate ? (l.firstBillingSource ?? "manual") : null,
          vatRate: vatOrThrow(l.vatRate),
          paymentDelayDays: l.paymentDelayDays,
          revenueCategory: clean(l.revenueCategory),
          dealStatus: clean(l.dealStatus),
          notes: clean(l.notes),
        };
        if (!existing) {
          const row: PendingLine = {
            id: crypto.randomUUID(),
            endCustomerId: endId,
            kind: l.kind,
            longCode: code,
            product,
            lineKey,
            status: l.status ?? "active",
            ...Object.fromEntries(Object.entries(incoming).filter(([, v]) => v !== null && v !== undefined)),
            createdBy: actor,
            updatedBy: actor,
          };
          newLines.push(row);
          lineIndex.set(slot, row);
          pendingIds.add(row.id);
          stats.linesCreated++;
          continue;
        }
        if (existing.endCustomerId !== endId) {
          stats.conflicts.push(code);
          continue;
        }
        const id = existing.id as string;
        const rows = new Map<string, { [k: string]: unknown }>([
          [id, existing as unknown as { [k: string]: unknown }],
        ]);
        const changed = apply(
          id,
          rows,
          linePatches,
          { ...incoming, ...(overwrite && l.status ? { status: l.status } : {}) },
          [
            "billableCustomerId",
            "projectName",
            "frequency",
            "firstBillingDate",
            "firstBillingSource",
            "vatRate",
            "paymentDelayDays",
            "revenueCategory",
            "dealStatus",
            "status",
            "notes",
          ],
        );
        if (changed && !pendingIds.has(id)) stats.linesUpdated++;
      }

      // Écritures : clients facturés, alias, clients finaux, alias, lignes, puis mises à jour.
      for (const part of chunks(newBills)) await tx.insert(billableCustomer).values(part);
      for (const part of chunks(newBillAliases)) await tx.insert(billableCustomerAlias).values(part);
      for (const part of chunks(newEnds)) await tx.insert(endCustomer).values(part);
      for (const part of chunks(newEndAliases)) await tx.insert(endCustomerAlias).values(part);
      for (const part of chunks(newLines)) await tx.insert(billingLine).values(part);
      for (const [id, set] of billPatches)
        await tx
          .update(billableCustomer)
          .set({ ...set, updatedAt: new Date(), updatedBy: actor })
          .where(eq(billableCustomer.id, id));
      for (const [id, set] of endPatches)
        await tx
          .update(endCustomer)
          .set({ ...set, updatedAt: new Date(), updatedBy: actor })
          .where(eq(endCustomer.id, id));
      for (const [id, set] of linePatches)
        await tx
          .update(billingLine)
          .set({ ...set, updatedAt: new Date(), updatedBy: actor })
          .where(eq(billingLine.id, id));
      stats.billableUpdated = touchedBills.size;
      stats.endUpdated = touchedEnds.size;
      await audit(tx, actor, "seed.apply", "referential", null, null, {
        overwrite,
        ...stats,
        conflicts: stats.conflicts.length,
      });
      if (options.dryRun) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  return stats;
}

// ------------------------------------------------------------------------------ Base de facturation

/**
 * Enregistre une saisie de « Points à compléter » (Base de facturation) dans la base : le CODE désigne le
 * client final (à défaut son nom, sinon une fiche est créée), le client facturé est créé si besoin, TVA et
 * délai vont sur le client facturé (ou sur la ligne s'il en porte déjà un autre), périodicité, première
 * facturation, catégorie et Deal status sur la ligne. Ce que l'utilisateur saisit remplace l'existant.
 */
export async function saveBillingCompletion(
  db: Db,
  input: { projectCode: string | null; customer: string; values: ManualValues; actor: string },
): Promise<void> {
  const customerName = clean(input.customer);
  if (!customerName) throw new ClientError("NAME_REQUIRED");
  const v = input.values;
  const code = clean(input.projectCode);
  await db.transaction(async (tx) => {
    const touch = (id: string) =>
      tx
        .update(endCustomer)
        .set({ updatedAt: new Date(), updatedBy: input.actor })
        .where(eq(endCustomer.id, id));
    const ensureBillable = async (name: string): Promise<string> => {
      const found = await resolveBillableId(tx, name);
      if (found) return found;
      const [row] = await tx
        .insert(billableCustomer)
        .values({ name, nameKey: customerKey(name), createdBy: input.actor, updatedBy: input.actor })
        .returning({ id: billableCustomer.id });
      await audit(tx, input.actor, "billable.create", "billable_customer", row.id, null, { name });
      return row.id;
    };

    // Client final : celui du code, sinon par son nom, sinon créé (prospect).
    let existingLines: LineRow[] = [];
    if (code) {
      existingLines = await tx
        .select()
        .from(billingLine)
        .where(like(billingLine.lineKey, `${codeKey(code)}|%`));
    }
    let endId = existingLines[0]?.endCustomerId ?? (await resolveEndCustomerId(tx, customerName));
    if (!endId) {
      const [row] = await tx
        .insert(endCustomer)
        .values({
          name: customerName,
          nameKey: customerKey(customerName),
          status: "prospect",
          createdBy: input.actor,
          updatedBy: input.actor,
        })
        .returning({ id: endCustomer.id });
      endId = row.id;
      await audit(tx, input.actor, "end.create", "end_customer", endId, null, { name: customerName });
    }
    const [end] = await tx.select().from(endCustomer).where(eq(endCustomer.id, endId));

    // Client facturé, TVA et délai. Pour chaque surcharge de ligne : `undefined` = rien de saisi (la ligne est
    // laissée telle quelle), `null` = la saisie est la valeur du client facturé (la surcharge éventuelle est levée),
    // autre valeur = surcharge propre à la ligne.
    const billableName = clean(v.billableCustomer);
    const billableId = billableName ? await ensureBillable(billableName) : null;
    let lineVat: string | null | undefined;
    let lineDelay: number | null | undefined;
    let lineBillable: string | null | undefined;
    let mainBillableId = end.billableCustomerId;
    if (billableId) {
      if (!mainBillableId) {
        await tx.update(endCustomer).set({ billableCustomerId: billableId }).where(eq(endCustomer.id, endId));
        mainBillableId = billableId;
        lineBillable = null;
      } else lineBillable = mainBillableId === billableId ? null : billableId;
    }
    const effectiveBillableId = lineBillable ?? billableId ?? mainBillableId;
    const vat = parseVatRate(v.vatRate);
    const delay = typeof v.paymentDelayDays === "number" ? v.paymentDelayDays : null;
    if (effectiveBillableId && (vat !== null || delay !== null)) {
      const [bill] = await tx
        .select()
        .from(billableCustomer)
        .where(eq(billableCustomer.id, effectiveBillableId));
      const patch: Partial<typeof billableCustomer.$inferInsert> = {};
      if (vat !== null) {
        if (bill.vatRate === null) patch.vatRate = vat;
        lineVat = bill.vatRate === null || sameVatRate(bill.vatRate, vat) ? null : vat;
      }
      if (delay !== null) {
        if (bill.paymentDelayDays === null) patch.paymentDelayDays = delay;
        lineDelay = bill.paymentDelayDays === null || bill.paymentDelayDays === delay ? null : delay;
      }
      if (Object.keys(patch).length > 0)
        await tx
          .update(billableCustomer)
          .set({ ...patch, updatedAt: new Date(), updatedBy: input.actor })
          .where(eq(billableCustomer.id, effectiveBillableId));
    } else {
      if (vat !== null) lineVat = vat;
      if (delay !== null) lineDelay = delay;
    }

    if (code) {
      const kind: LineKind =
        kindOfCode(code) ?? ((v.revenueCategory ?? "").toLowerCase().includes("service") ? "ps" : "mrr");
      const product = clean(v.revenueSubCategory) ?? "";
      const sameKind = existingLines.filter((l) => l.kind === kind);
      const target =
        sameKind.find((l) => customerKey(l.product) === customerKey(product)) ??
        (product === "" ? sameKind[0] : sameKind.find((l) => l.product === ""));
      const fields = {
        ...(v.billingMode && kind === "mrr" ? { frequency: v.billingMode } : {}),
        ...(v.anchorDate && kind === "mrr"
          ? { firstBillingDate: v.anchorDate, firstBillingSource: "manual" }
          : {}),
        ...(clean(v.revenueCategory) ? { revenueCategory: clean(v.revenueCategory) } : {}),
        ...(clean(v.dealStatus) ? { dealStatus: clean(v.dealStatus) } : {}),
        ...(lineBillable !== undefined ? { billableCustomerId: lineBillable } : {}),
        ...(lineVat !== undefined ? { vatRate: lineVat } : {}),
        ...(lineDelay !== undefined ? { paymentDelayDays: lineDelay } : {}),
      };
      if (target) {
        await tx
          .update(billingLine)
          .set({
            ...fields,
            ...(product !== "" && target.product === ""
              ? { product, lineKey: lineKeyOf(code, product) }
              : {}),
            updatedAt: new Date(),
            updatedBy: input.actor,
          })
          .where(eq(billingLine.id, target.id));
      } else {
        await tx.insert(billingLine).values({
          endCustomerId: endId,
          kind,
          longCode: code,
          projectCode: baseCodeOf(code),
          product,
          lineKey: lineKeyOf(code, product),
          ...fields,
          createdBy: input.actor,
          updatedBy: input.actor,
        });
      }
    }
    await touch(endId);
    await audit(tx, input.actor, "completion.save", "end_customer", endId, null, {
      customer: customerName,
      projectCode: code,
      ...v,
    });
  });
}
