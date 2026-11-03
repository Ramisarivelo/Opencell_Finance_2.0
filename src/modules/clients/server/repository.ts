import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { auditLog, customer, customerAlias, customerBillingLine } from "@/lib/db/schema";
import type { ManualValues } from "@/modules/billing/engine/reference/manual";
import { buildReferentialCatalog } from "../core/catalog";
import { customerKey, lineKeyOf } from "../core/keys";
import { projectReferential } from "../core/projection";
import type { SeedBatch, SeedCustomer, SeedLine } from "../core/seed";
import type {
  AliasSource,
  BillingLine,
  BillingLineInput,
  Customer,
  CustomerInput,
  CustomerStatus,
  LineKind,
  LineStatus,
  VatRegime,
} from "../core/types";
import { parseVatRate } from "../core/vat";

/**
 * Persistance du module « Clients » (Neon / PGlite).
 *
 * Toute écriture passe par une transaction et laisse une trace dans `audit_log`. Les erreurs
 * portent un code stable (`ClientError.code`) : l'interface les rend dans la langue de l'utilisateur
 * (`clients.errors.<code>`).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;
type CustomerRow = typeof customer.$inferSelect;
type LineRow = typeof customerBillingLine.$inferSelect;

export type ClientErrorCode =
  | "NAME_REQUIRED"
  | "NAME_EXISTS"
  | "ALIAS_EXISTS"
  | "NOT_FOUND"
  | "SELF_BILLABLE"
  | "VAT_INVALID"
  | "STALE"
  | "LINE_EXISTS"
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

function toLine(row: LineRow): BillingLine {
  return {
    id: row.id,
    customerId: row.customerId,
    kind: row.kind as LineKind,
    projectCode: row.projectCode,
    projectName: row.projectName,
    product: row.product,
    frequency: row.frequency as BillingLine["frequency"],
    vatRate: row.vatRate === null ? null : (parseVatRate(row.vatRate) ?? row.vatRate),
    firstBillingDate: row.firstBillingDate,
    paymentDelayDays: row.paymentDelayDays,
    revenueCategory: row.revenueCategory,
    dealStatus: row.dealStatus,
    status: row.status as LineStatus,
    notes: row.notes,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
  };
}

/** Toutes les fiches avec alias, lignes et nom du client facturé, triées par nom. */
export async function loadCustomers(db: Executor): Promise<Customer[]> {
  const [customers, aliases, lines] = await Promise.all([
    db.select().from(customer).orderBy(asc(customer.nameKey)),
    db.select().from(customerAlias).orderBy(asc(customerAlias.aliasKey)),
    db
      .select()
      .from(customerBillingLine)
      .orderBy(asc(customerBillingLine.projectCode), asc(customerBillingLine.product)),
  ]);
  const names = new Map(customers.map((c) => [c.id, c.name]));
  const aliasesBy = new Map<string, Customer["aliases"]>();
  for (const a of aliases)
    aliasesBy.set(a.customerId, [
      ...(aliasesBy.get(a.customerId) ?? []),
      { id: a.id, alias: a.alias, source: a.source as AliasSource },
    ]);
  const linesBy = new Map<string, BillingLine[]>();
  for (const l of lines) linesBy.set(l.customerId, [...(linesBy.get(l.customerId) ?? []), toLine(l)]);
  return customers.map((c) => ({
    id: c.id,
    name: c.name,
    status: c.status as CustomerStatus,
    billableCustomerId: c.billableCustomerId,
    billableCustomerName: c.billableCustomerId ? (names.get(c.billableCustomerId) ?? null) : null,
    country: c.country,
    shortCode: c.shortCode,
    groupName: c.groupName,
    currency: c.currency,
    vatRate: c.vatRate === null ? null : (parseVatRate(c.vatRate) ?? c.vatRate),
    vatRegime: c.vatRegime as VatRegime | null,
    paymentDelayDays: c.paymentDelayDays,
    pennylaneCustomerId: c.pennylaneCustomerId,
    notes: c.notes,
    aliases: aliasesBy.get(c.id) ?? [],
    lines: linesBy.get(c.id) ?? [],
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    updatedBy: c.updatedBy,
  }));
}

export async function loadCustomer(db: Executor, id: string): Promise<Customer | null> {
  return (await loadCustomers(db)).find((c) => c.id === id) ?? null;
}

/** Compléments de facturation issus du référentiel (voir `core/projection.ts`). */
export async function loadReferentialCompletions(db: Executor) {
  return projectReferential(await loadCustomers(db));
}

/** Fiche désignée par un nom (nom exact ou alias, rapprochement `norm`), `null` si inconnue. */
export async function resolveCustomerId(db: Executor, name: string): Promise<string | null> {
  const key = customerKey(name);
  if (key === "") return null;
  const [byName] = await db.select({ id: customer.id }).from(customer).where(eq(customer.nameKey, key));
  if (byName) return byName.id;
  const [byAlias] = await db
    .select({ id: customerAlias.customerId })
    .from(customerAlias)
    .where(eq(customerAlias.aliasKey, key));
  return byAlias?.id ?? null;
}

/** Index nom normalisé → fiche (noms et alias), pour résoudre en mémoire les clients d'une version MRR. */
export async function loadNameIndex(db: Executor): Promise<Map<string, string>> {
  const [names, aliases] = await Promise.all([
    db.select({ key: customer.nameKey, id: customer.id }).from(customer),
    db.select({ key: customerAlias.aliasKey, id: customerAlias.customerId }).from(customerAlias),
  ]);
  const index = new Map<string, string>();
  for (const a of aliases) index.set(a.key, a.id);
  for (const n of names) index.set(n.key, n.id);
  return index;
}

// ------------------------------------------------------------------------------ écriture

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

async function assertNameFree(tx: Tx, name: string, exceptId: string | null) {
  const key = customerKey(name);
  if (key === "") throw new ClientError("NAME_REQUIRED");
  const [byName] = await tx.select({ id: customer.id }).from(customer).where(eq(customer.nameKey, key));
  if (byName && byName.id !== exceptId) throw new ClientError("NAME_EXISTS", { name });
  const [byAlias] = await tx
    .select({ id: customerAlias.customerId })
    .from(customerAlias)
    .where(eq(customerAlias.aliasKey, key));
  if (byAlias && byAlias.id !== exceptId) throw new ClientError("NAME_EXISTS", { name });
}

function customerValues(input: CustomerInput) {
  return {
    status: input.status,
    billableCustomerId: input.billableCustomerId,
    country: clean(input.country),
    shortCode: clean(input.shortCode),
    groupName: clean(input.groupName),
    currency: clean(input.currency)?.toUpperCase() ?? "EUR",
    vatRate: vatOrThrow(input.vatRate),
    vatRegime: input.vatRegime,
    paymentDelayDays: input.paymentDelayDays,
    pennylaneCustomerId: clean(input.pennylaneCustomerId),
    notes: clean(input.notes),
  };
}

export async function createCustomer(db: Db, input: CustomerInput, actor: string): Promise<string> {
  const name = clean(input.name);
  if (!name) throw new ClientError("NAME_REQUIRED");
  const values = customerValues(input);
  return db.transaction(async (tx) => {
    await assertNameFree(tx, name, null);
    const [row] = await tx
      .insert(customer)
      .values({ name, nameKey: customerKey(name), ...values, createdBy: actor, updatedBy: actor })
      .returning({ id: customer.id });
    await audit(tx, actor, "customer.create", "customer", row.id, null, { name, ...values });
    return row.id;
  });
}

export async function updateCustomer(
  db: Db,
  id: string,
  input: CustomerInput,
  actor: string,
  expectedUpdatedAt: string | null = null,
): Promise<void> {
  const name = clean(input.name);
  if (!name) throw new ClientError("NAME_REQUIRED");
  if (input.billableCustomerId === id) throw new ClientError("SELF_BILLABLE");
  const values = customerValues(input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(customer).where(eq(customer.id, id)).for("update");
    if (!before) throw new ClientError("NOT_FOUND");
    if (expectedUpdatedAt !== null && before.updatedAt.toISOString() !== expectedUpdatedAt)
      throw new ClientError("STALE");
    const nameKey = customerKey(name);
    if (nameKey !== before.nameKey) {
      await assertNameFree(tx, name, id);
      // Le nom précédent reste un alias : les lignes MRR qui l'utilisent continuent d'être reconnues.
      await tx.delete(customerAlias).where(eq(customerAlias.aliasKey, nameKey));
      await tx
        .insert(customerAlias)
        .values({
          customerId: id,
          alias: before.name,
          aliasKey: before.nameKey,
          source: "manual",
          createdBy: actor,
        })
        .onConflictDoNothing();
    }
    await tx
      .update(customer)
      .set({ name, nameKey, ...values, updatedAt: new Date(), updatedBy: actor })
      .where(eq(customer.id, id));
    await audit(tx, actor, "customer.update", "customer", id, before, { name, ...values });
  });
}

export async function deleteCustomer(db: Db, id: string, actor: string): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await loadCustomer(tx, id);
    if (!before) throw new ClientError("NOT_FOUND");
    await tx.delete(customer).where(eq(customer.id, id));
    await audit(tx, actor, "customer.delete", "customer", id, before, null);
  });
}

export async function addAlias(
  db: Db,
  customerId: string,
  alias: string,
  source: AliasSource,
  actor: string,
): Promise<void> {
  const text = clean(alias);
  if (!text) throw new ClientError("NAME_REQUIRED");
  const key = customerKey(text);
  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: customer.id, nameKey: customer.nameKey })
      .from(customer)
      .where(eq(customer.id, customerId));
    if (!owner) throw new ClientError("NOT_FOUND");
    if (owner.nameKey === key) return;
    const existing = await resolveCustomerId(tx, text);
    if (existing === customerId) return;
    if (existing) throw new ClientError("ALIAS_EXISTS", { alias: text });
    await tx
      .insert(customerAlias)
      .values({ customerId, alias: text, aliasKey: key, source, createdBy: actor });
    await audit(tx, actor, "alias.add", "customer", customerId, null, { alias: text });
  });
}

export async function removeAlias(db: Db, aliasId: string, actor: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(customerAlias).where(eq(customerAlias.id, aliasId)).returning();
    if (!row) throw new ClientError("NOT_FOUND");
    await audit(tx, actor, "alias.remove", "customer", row.customerId, { alias: row.alias }, null);
  });
}

function lineValues(input: BillingLineInput) {
  const projectCode = input.projectCode.trim();
  const product = input.product.trim();
  return {
    kind: input.kind,
    projectCode,
    projectName: clean(input.projectName),
    product,
    lineKey: lineKeyOf(projectCode, product),
    frequency: input.frequency,
    vatRate: vatOrThrow(input.vatRate),
    firstBillingDate: input.firstBillingDate,
    paymentDelayDays: input.paymentDelayDays,
    revenueCategory: clean(input.revenueCategory),
    dealStatus: clean(input.dealStatus),
    status: input.status,
    notes: clean(input.notes),
  };
}

/** Crée (`lineId` nul) ou modifie une ligne de facturation de référence. */
export async function saveLine(
  db: Db,
  customerId: string,
  input: BillingLineInput,
  actor: string,
  lineId: string | null = null,
  expectedUpdatedAt: string | null = null,
): Promise<string> {
  const values = lineValues(input);
  return db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: customer.id }).from(customer).where(eq(customer.id, customerId));
    if (!owner) throw new ClientError("NOT_FOUND");
    const clash = await tx
      .select({ id: customerBillingLine.id })
      .from(customerBillingLine)
      .where(
        and(
          eq(customerBillingLine.customerId, customerId),
          eq(customerBillingLine.kind, values.kind),
          eq(customerBillingLine.lineKey, values.lineKey),
        ),
      );
    if (clash.some((c) => c.id !== lineId)) throw new ClientError("LINE_EXISTS");
    if (lineId === null) {
      const [row] = await tx
        .insert(customerBillingLine)
        .values({ customerId, ...values, createdBy: actor, updatedBy: actor })
        .returning({ id: customerBillingLine.id });
      await audit(tx, actor, "line.create", "customer_billing_line", row.id, null, values);
      await tx
        .update(customer)
        .set({ updatedAt: new Date(), updatedBy: actor })
        .where(eq(customer.id, customerId));
      return row.id;
    }
    const [before] = await tx
      .select()
      .from(customerBillingLine)
      .where(eq(customerBillingLine.id, lineId))
      .for("update");
    if (!before || before.customerId !== customerId) throw new ClientError("NOT_FOUND");
    if (expectedUpdatedAt !== null && before.updatedAt.toISOString() !== expectedUpdatedAt)
      throw new ClientError("STALE");
    await tx
      .update(customerBillingLine)
      .set({ ...values, updatedAt: new Date(), updatedBy: actor })
      .where(eq(customerBillingLine.id, lineId));
    await audit(tx, actor, "line.update", "customer_billing_line", lineId, before, values);
    return lineId;
  });
}

export async function deleteLine(db: Db, lineId: string, actor: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(customerBillingLine).where(eq(customerBillingLine.id, lineId)).returning();
    if (!row) throw new ClientError("NOT_FOUND");
    await audit(tx, actor, "line.delete", "customer_billing_line", lineId, row, null);
  });
}

/** Fusionne `fromId` dans `intoId` : alias, lignes et liens « client facturé » suivent ; la fiche source disparaît. */
export async function mergeCustomers(db: Db, fromId: string, intoId: string, actor: string): Promise<void> {
  if (fromId === intoId) throw new ClientError("MERGE_SELF");
  await db.transaction(async (tx) => {
    const [from] = await tx.select().from(customer).where(eq(customer.id, fromId)).for("update");
    const [into] = await tx.select().from(customer).where(eq(customer.id, intoId)).for("update");
    if (!from || !into) throw new ClientError("NOT_FOUND");
    await tx.update(customerAlias).set({ customerId: intoId }).where(eq(customerAlias.customerId, fromId));
    await tx
      .insert(customerAlias)
      .values({
        customerId: intoId,
        alias: from.name,
        aliasKey: from.nameKey,
        source: "merge",
        createdBy: actor,
      })
      .onConflictDoNothing();
    const target = await tx
      .select()
      .from(customerBillingLine)
      .where(eq(customerBillingLine.customerId, intoId));
    const taken = new Map(target.map((l) => [`${l.kind}|${l.lineKey}`, l]));
    for (const line of await tx
      .select()
      .from(customerBillingLine)
      .where(eq(customerBillingLine.customerId, fromId))) {
      const twin = taken.get(`${line.kind}|${line.lineKey}`);
      if (!twin) {
        await tx
          .update(customerBillingLine)
          .set({ customerId: intoId })
          .where(eq(customerBillingLine.id, line.id));
        continue;
      }
      await tx
        .update(customerBillingLine)
        .set(
          fillNulls(twin, line, [
            "frequency",
            "vatRate",
            "firstBillingDate",
            "paymentDelayDays",
            "revenueCategory",
            "dealStatus",
            "projectName",
            "notes",
          ]),
        )
        .where(eq(customerBillingLine.id, twin.id));
      await tx.delete(customerBillingLine).where(eq(customerBillingLine.id, line.id));
    }
    await tx
      .update(customer)
      .set({ billableCustomerId: intoId })
      .where(eq(customer.billableCustomerId, fromId));
    const patch = fillNulls(into, from, [
      "country",
      "shortCode",
      "groupName",
      "vatRate",
      "vatRegime",
      "paymentDelayDays",
      "pennylaneCustomerId",
      "notes",
      "billableCustomerId",
    ]);
    if (patch.billableCustomerId === intoId) delete patch.billableCustomerId;
    await tx.delete(customer).where(eq(customer.id, fromId));
    await tx
      .update(customer)
      .set({ ...patch, updatedAt: new Date(), updatedBy: actor })
      .where(eq(customer.id, intoId));
    // Un client ne peut pas être son propre client facturé (lien devenu circulaire par la fusion).
    await tx
      .update(customer)
      .set({ billableCustomerId: null })
      .where(and(eq(customer.id, intoId), eq(customer.billableCustomerId, intoId)));
    await audit(
      tx,
      actor,
      "customer.merge",
      "customer",
      intoId,
      { from: from.name, into: into.name },
      { merged: from.name },
    );
  });
}

/** Valeurs de `source` pour les champs de `target` encore nuls. */
function fillNulls<T extends Record<string, unknown>>(target: T, source: T, fields: (keyof T)[]): Partial<T> {
  const patch: Partial<T> = {};
  for (const field of fields)
    if (
      (target[field] === null || target[field] === undefined) &&
      source[field] !== null &&
      source[field] !== undefined
    )
      patch[field] = source[field];
  return patch;
}

// ------------------------------------------------------------------------------ amorçage

class DryRun extends Error {}

export type SeedStats = {
  customersCreated: number;
  customersUpdated: number;
  aliasesAdded: number;
  linesCreated: number;
  linesUpdated: number;
  /** Alias déjà attribués à une autre fiche (ignorés), pour information. */
  aliasConflicts: string[];
};

const CHUNK = 400;
const chunks = <T>(items: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
};

type PendingCustomer = typeof customer.$inferInsert & { id: string };
type PendingLine = typeof customerBillingLine.$inferInsert;

/**
 * Applique des lots d'amorçage (Fact_Revenue, MRR, compléments, classeur Excel).
 * Par défaut une valeur déjà renseignée n'est JAMAIS écrasée ; `overwrite` (import Excel) remplace
 * les valeurs existantes par celles du lot. Les lots sont appliqués dans l'ordre : le premier qui
 * renseigne un champ l'emporte. Calcul en mémoire puis insertions groupées (milliers de lignes).
 */
export async function applySeed(
  db: Db,
  batches: SeedBatch[],
  actor: string,
  options: { overwrite?: boolean; dryRun?: boolean } = {},
): Promise<SeedStats> {
  const overwrite = options.overwrite ?? false;
  const stats: SeedStats = {
    customersCreated: 0,
    customersUpdated: 0,
    aliasesAdded: 0,
    linesCreated: 0,
    linesUpdated: 0,
    aliasConflicts: [],
  };
  try {
    await db.transaction(async (tx) => {
      const [rows, aliasRows, lineRows] = await Promise.all([
        tx.select().from(customer),
        tx.select().from(customerAlias),
        tx.select().from(customerBillingLine),
      ]);
      const byId = new Map<string, CustomerRow | PendingCustomer>(rows.map((r) => [r.id, r]));
      const index = new Map<string, string>();
      for (const a of aliasRows) index.set(a.aliasKey, a.customerId);
      for (const r of rows) index.set(r.nameKey, r.id);
      const lineIndex = new Map<string, LineRow | PendingLine>();
      const codeIndex = new Map<string, (LineRow | PendingLine)[]>();
      for (const l of lineRows) {
        lineIndex.set(`${l.customerId}|${l.kind}|${l.lineKey}`, l);
        const codeSlot = `${l.customerId}|${l.kind}|${l.lineKey.split("|")[0]}`;
        codeIndex.set(codeSlot, [...(codeIndex.get(codeSlot) ?? []), l]);
      }

      const created: PendingCustomer[] = [];
      const createdById = new Map<string, PendingCustomer>();
      const patches = new Map<string, Record<string, unknown>>();
      const links = new Map<string, string>();
      const newAliases: (typeof customerAlias.$inferInsert)[] = [];
      const newLines: PendingLine[] = [];
      const linePatches = new Map<string, Record<string, unknown>>();
      const touched = new Set<string>();

      const patch = (
        id: string,
        current: Record<string, unknown>,
        incoming: Record<string, unknown>,
        replaceable: string[],
      ) => {
        const pending = createdById.get(id);
        for (const [field, value] of Object.entries(incoming)) {
          if (value === null || value === undefined) continue;
          const existing = current[field];
          const empty = existing === null || existing === undefined || existing === "";
          if (!empty && !(overwrite && replaceable.includes(field))) continue;
          if (!empty && existing === value) continue;
          if (pending) (pending as Record<string, unknown>)[field] = value;
          else patches.set(id, { ...(patches.get(id) ?? {}), [field]: value });
          touched.add(id);
        }
      };

      const ensureCustomer = (name: string, seed: SeedCustomer | null): string => {
        const key = customerKey(name);
        const found = index.get(key);
        if (found) return found;
        const id = crypto.randomUUID();
        const record: PendingCustomer = {
          id,
          name: name.trim(),
          nameKey: key,
          status: seed?.status ?? "active",
          country: seed?.country ?? null,
          shortCode: seed?.shortCode ?? null,
          groupName: seed?.groupName ?? null,
          currency: seed?.currency ?? "EUR",
          vatRate: seed?.vatRate ?? null,
          vatRegime: seed?.vatRegime ?? null,
          paymentDelayDays: seed?.paymentDelayDays ?? null,
          pennylaneCustomerId: seed?.pennylaneCustomerId ?? null,
          notes: seed?.notes ?? null,
          createdBy: actor,
          updatedBy: actor,
        };
        created.push(record);
        createdById.set(id, record);
        byId.set(id, record);
        index.set(key, id);
        stats.customersCreated++;
        return id;
      };

      const fields = (c: CustomerRow | PendingCustomer): Record<string, unknown> => ({ ...c });

      for (const batch of batches) {
        for (const seed of batch.customers) {
          if (customerKey(seed.name) === "") continue;
          // Le client facturé d'abord : une fiche créée ici pourra être la cible du lien.
          const billableId =
            seed.billableName && customerKey(seed.billableName) !== customerKey(seed.name)
              ? ensureCustomer(seed.billableName, null)
              : null;
          const id = ensureCustomer(seed.name, seed);
          const current = byId.get(id) as CustomerRow | PendingCustomer;
          if (!createdById.has(id)) {
            patch(
              id,
              fields(current),
              {
                vatRate: seed.vatRate,
                paymentDelayDays: seed.paymentDelayDays,
                country: seed.country,
                shortCode: seed.shortCode,
                groupName: seed.groupName,
                vatRegime: seed.vatRegime,
                pennylaneCustomerId: seed.pennylaneCustomerId,
                notes: seed.notes,
                status: seed.status,
                currency: seed.currency,
              },
              [
                "vatRate",
                "paymentDelayDays",
                "country",
                "shortCode",
                "groupName",
                "vatRegime",
                "pennylaneCustomerId",
                "notes",
                "status",
                "currency",
              ],
            );
          }
          if (billableId && billableId !== id) {
            const existingLink =
              createdById.get(id)?.billableCustomerId ??
              (current as CustomerRow).billableCustomerId ??
              links.get(id) ??
              null;
            if (!existingLink || overwrite) links.set(id, billableId);
          }
          for (const alias of seed.aliases) {
            const key = customerKey(alias);
            if (key === "") continue;
            const owner = index.get(key);
            if (owner === id) continue;
            if (owner) {
              stats.aliasConflicts.push(alias);
              continue;
            }
            index.set(key, id);
            newAliases.push({
              customerId: id,
              alias: alias.trim(),
              aliasKey: key,
              source: batch.source,
              createdBy: actor,
            });
            stats.aliasesAdded++;
          }
          for (const line of seed.lines) {
            const lineKey = lineKeyOf(line.projectCode, line.product);
            const slot = `${id}|${line.kind}|${lineKey}`;
            let existing = lineIndex.get(slot);
            const codeSlot = `${id}|${line.kind}|${lineKeyOf(line.projectCode, "").split("|")[0]}`;
            const siblings = line.projectCode.trim() === "" ? [] : (codeIndex.get(codeSlot) ?? []);
            if (!existing && siblings.length > 0) {
              if (line.product.trim() === "") {
                // Ligne sans produit : elle complète la première ligne déjà connue de ce code projet.
                existing = siblings[0];
              } else {
                const bare = siblings.find((l) => (l.product ?? "") === "");
                if (bare) {
                  // Ligne connue sans produit (classeur de référence) : elle adopte le produit de la facture.
                  existing = bare;
                  lineIndex.delete(`${id}|${line.kind}|${bare.lineKey}`);
                  lineIndex.set(slot, bare);
                  const bareId = (bare as LineRow).id;
                  if (bareId)
                    linePatches.set(bareId, {
                      ...(linePatches.get(bareId) ?? {}),
                      product: line.product.trim(),
                      lineKey,
                    });
                  bare.product = line.product.trim();
                  bare.lineKey = lineKey;
                  stats.linesUpdated++;
                }
              }
            }
            const incoming = lineFields(line);
            if (!existing) {
              const pending: PendingLine = {
                customerId: id,
                kind: line.kind,
                projectCode: line.projectCode.trim(),
                product: line.product.trim(),
                lineKey,
                ...incoming,
                status: line.status ?? "active",
                createdBy: actor,
                updatedBy: actor,
              };
              newLines.push(pending);
              lineIndex.set(slot, pending);
              codeIndex.set(codeSlot, [...(codeIndex.get(codeSlot) ?? []), pending]);
              stats.linesCreated++;
              continue;
            }
            const lineId = (existing as LineRow).id;
            if (!lineId) {
              // Ligne créée plus tôt dans ce même lot : complétion en mémoire.
              for (const [f, v] of Object.entries({ ...incoming, status: line.status })) {
                const cur = (existing as Record<string, unknown>)[f];
                if (v !== null && v !== undefined && (cur === null || cur === undefined))
                  (existing as Record<string, unknown>)[f] = v;
              }
              continue;
            }
            const before = linePatches.size;
            const currentFields = { ...existing, ...(linePatches.get(lineId) ?? {}) } as Record<
              string,
              unknown
            >;
            const wanted = { ...incoming, status: overwrite ? line.status : undefined };
            const pendingPatch: Record<string, unknown> = {};
            for (const [f, v] of Object.entries(wanted)) {
              if (v === null || v === undefined) continue;
              const cur = currentFields[f];
              const empty = cur === null || cur === undefined || cur === "";
              if ((empty || overwrite) && cur !== v) pendingPatch[f] = v;
            }
            if (Object.keys(pendingPatch).length > 0) {
              linePatches.set(lineId, { ...(linePatches.get(lineId) ?? {}), ...pendingPatch });
              if (linePatches.size > before) stats.linesUpdated++;
            }
          }
        }
      }

      // Écritures : fiches, liens « client facturé », alias, lignes, mises à jour.
      for (const part of chunks(created)) await tx.insert(customer).values(part);
      const finalLinks = [...links.entries()].filter(([id, target]) => id !== target);
      for (const part of chunks(finalLinks)) {
        await tx.execute(
          sql`update customer c set billable_customer_id = v.b::uuid, updated_at = now(), updated_by = ${actor}
            from (values ${sql.join(
              part.map(([id, b]) => sql`(${id}::uuid, ${b}::uuid)`),
              sql`, `,
            )}) as v(id, b)
            where c.id = v.id::uuid`,
        );
      }
      for (const part of chunks(newAliases)) await tx.insert(customerAlias).values(part);
      for (const part of chunks(newLines)) await tx.insert(customerBillingLine).values(part);
      for (const [id, set] of patches) {
        await tx
          .update(customer)
          .set({ ...set, updatedAt: new Date(), updatedBy: actor })
          .where(eq(customer.id, id));
      }
      for (const [id, set] of linePatches) {
        await tx
          .update(customerBillingLine)
          .set({ ...set, updatedAt: new Date(), updatedBy: actor })
          .where(eq(customerBillingLine.id, id));
      }
      stats.customersUpdated = [...touched].filter((id) => !createdById.has(id)).length;
      await audit(tx, actor, "seed.apply", "customer", null, null, {
        sources: batches.map((b) => b.source),
        overwrite,
        ...stats,
      });
      // Aperçu : tout ce qui précède est annulé.
      if (options.dryRun) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  return stats;
}

function lineFields(line: SeedLine) {
  return {
    projectName: clean(line.projectName),
    frequency: line.frequency,
    vatRate: line.vatRate,
    firstBillingDate: line.firstBillingDate,
    paymentDelayDays: line.paymentDelayDays,
    revenueCategory: clean(line.revenueCategory),
    dealStatus: clean(line.dealStatus),
    notes: clean(line.notes),
  };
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

// ------------------------------------------------------------------------------ Base de facturation

/**
 * Enregistre une saisie de « Points à compléter » (Base de facturation) dans le référentiel : fiche
 * créée si le client est inconnu, TVA / délai / client facturé sur la fiche (ou sur la ligne si la fiche
 * porte déjà une valeur différente), périodicité, première facturation, catégorie et deal status sur la
 * ligne du code projet. Ce que l'utilisateur saisit remplace la valeur existante.
 */
export async function saveBillingCompletion(
  db: Db,
  input: { projectCode: string | null; customer: string; values: ManualValues; actor: string },
): Promise<void> {
  const name = clean(input.customer);
  if (!name) throw new ClientError("NAME_REQUIRED");
  const v = input.values;
  await db.transaction(async (tx) => {
    const ensure = async (display: string): Promise<string> => {
      const found = await resolveCustomerId(tx, display);
      if (found) return found;
      const [row] = await tx
        .insert(customer)
        .values({
          name: display,
          nameKey: customerKey(display),
          createdBy: input.actor,
          updatedBy: input.actor,
        })
        .returning({ id: customer.id });
      await audit(tx, input.actor, "customer.create", "customer", row.id, null, { name: display });
      return row.id;
    };
    const id = await ensure(name);
    const [current] = await tx.select().from(customer).where(eq(customer.id, id));

    const patch: Partial<typeof customer.$inferInsert> = {};
    let lineVat: string | null = null;
    let lineDelay: number | null = null;
    const vat = parseVatRate(v.vatRate);
    if (vat !== null) {
      if (current.vatRate === null) patch.vatRate = vat;
      else if (parseVatRate(current.vatRate) !== vat) lineVat = vat;
    }
    if (typeof v.paymentDelayDays === "number") {
      if (current.paymentDelayDays === null) patch.paymentDelayDays = v.paymentDelayDays;
      else if (current.paymentDelayDays !== v.paymentDelayDays) lineDelay = v.paymentDelayDays;
    }
    const billable = clean(v.billableCustomer);
    if (billable && customerKey(billable) !== current.nameKey) {
      const billableId = await ensure(billable);
      if (billableId !== id) patch.billableCustomerId = billableId;
    }
    if (Object.keys(patch).length > 0)
      await tx
        .update(customer)
        .set({ ...patch, updatedAt: new Date(), updatedBy: input.actor })
        .where(eq(customer.id, id));

    const code = clean(input.projectCode);
    if (code) {
      const kind: LineKind = (v.revenueCategory ?? "").toLowerCase().includes("service") ? "ps" : "mrr";
      const product = clean(v.revenueSubCategory) ?? "";
      const lines = await tx
        .select()
        .from(customerBillingLine)
        .where(and(eq(customerBillingLine.customerId, id), eq(customerBillingLine.kind, kind)));
      const sameCode = lines.filter((l) => customerKey(l.projectCode) === customerKey(code));
      const target =
        sameCode.find((l) => customerKey(l.product) === customerKey(product)) ??
        (product === "" ? sameCode[0] : sameCode.find((l) => l.product === ""));
      const fields = {
        ...(v.billingMode ? { frequency: v.billingMode } : {}),
        ...(v.anchorDate ? { firstBillingDate: v.anchorDate } : {}),
        ...(clean(v.revenueCategory) ? { revenueCategory: clean(v.revenueCategory) } : {}),
        ...(clean(v.dealStatus) ? { dealStatus: clean(v.dealStatus) } : {}),
        ...(lineVat !== null ? { vatRate: lineVat } : {}),
        ...(lineDelay !== null ? { paymentDelayDays: lineDelay } : {}),
      };
      if (target) {
        await tx
          .update(customerBillingLine)
          .set({
            ...fields,
            ...(product !== "" && target.product === ""
              ? { product, lineKey: lineKeyOf(code, product) }
              : {}),
            updatedAt: new Date(),
            updatedBy: input.actor,
          })
          .where(eq(customerBillingLine.id, target.id));
      } else {
        await tx.insert(customerBillingLine).values({
          customerId: id,
          kind,
          projectCode: code,
          product,
          lineKey: lineKeyOf(code, product),
          ...fields,
          createdBy: input.actor,
          updatedBy: input.actor,
        });
      }
    }
    await audit(tx, input.actor, "completion.save", "customer", id, null, {
      name,
      projectCode: code,
      ...v,
    });
  });
}

/** Un taux de TVA par nom et alias de fiche (TVA de la fiche, à défaut celle de l'entité facturée). */
export async function loadReferentialVat(db: Executor): Promise<{ name: string; rate: string }[]> {
  const customers = await loadCustomers(db);
  const byId = new Map(customers.map((c) => [c.id, c]));
  const out: { name: string; rate: string }[] = [];
  for (const c of customers) {
    const rate = c.vatRate ?? (c.billableCustomerId ? byId.get(c.billableCustomerId)?.vatRate : null) ?? null;
    if (rate === null) continue;
    for (const name of [c.name, ...c.aliases.map((a) => a.alias)]) out.push({ name, rate });
  }
  return out;
}

/** Catalogue de création de lignes MRR / PS issu du référentiel (voir `core/catalog.ts`). */
export async function loadReferentialCatalog(db: Executor) {
  return buildReferentialCatalog(await loadCustomers(db));
}
