import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { todayParis } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import type { Db } from "@/lib/db";
import {
  auditLog,
  billingCompletion,
  legacyCustomer,
  legacyCustomerAlias,
  legacyCustomerBillingLine,
  mrrLine,
  mrrPsRow,
  mrrVersion,
} from "@/lib/db/schema";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import type { DimensionData } from "../core/dimension";
import type {
  BuildInputs,
  CompletionRow,
  LegacyCustomerRow,
  LegacyData,
  LegacyLineRow,
  MrrRow,
} from "../core/model";
import type { AliasSource, BuildPreview, BuildSources } from "../core/types";
import { parseVatRate } from "../core/vat";

/**
 * Lecture des sources de la construction : Fact_Revenue (la base), les versions MRR, les compléments de
 * facturation et la première version de la base clients. Lecture seule.
 */

/** Lignes MRR et PS des versions, les plus récentes d'abord : la première occurrence d'une ligne fait foi. */
export async function readMrrRows(db: Db): Promise<MrrRow[]> {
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
        origin: mrrLine.origin,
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
        origin: mrrPsRow.source,
      })
      .from(mrrPsRow)
      .innerJoin(mrrVersion, eq(mrrVersion.id, mrrPsRow.versionId))
      .orderBy(desc(mrrVersion.updatedAt))
      .limit(100_000),
  ]);
  const seen = new Set<string>();
  const out: MrrRow[] = [];
  const keep = (row: MrrRow) => {
    const key = [row.kind, norm(row.client), norm(row.projectCode), norm(row.product)].join("|");
    if (seen.has(key)) return;
    seen.add(key);
    out.push(row);
  };
  for (const l of lines) keep({ ...l, kind: "mrr" });
  for (const s of services) keep({ ...s, frequency: null, startDate: null, kind: "ps" });
  return out;
}

export async function readCompletionRows(db: Db): Promise<CompletionRow[]> {
  const rows = await db.select().from(billingCompletion);
  return rows.map((r) => ({ customer: r.customer, projectCode: r.projectCode, values: r.values }));
}

const LEGACY_CUSTOMER_ACTIONS = [
  "customer.create",
  "customer.update",
  "customer.merge",
  "alias.add",
  "completion.save",
];
const LEGACY_LINE_ACTIONS = ["line.create", "line.update"];

/**
 * Première version de la base clients. Une fiche ou une ligne est « modifiée à la main » si le journal
 * d'audit la désigne : seules celles-là font foi (le reste vient de l'amorçage automatique d'alors).
 * Source absente (tables non créées) : rien n'est repris.
 */
export async function readLegacy(db: Db): Promise<{ data: LegacyData; edited: number }> {
  try {
    const [customers, aliases, lines, audits] = await Promise.all([
      db.select().from(legacyCustomer),
      db.select().from(legacyCustomerAlias),
      db.select().from(legacyCustomerBillingLine),
      db
        .select({
          action: auditLog.action,
          entity: auditLog.entity,
          entityId: auditLog.entityId,
          after: auditLog.after,
        })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.module, "clients"),
            inArray(auditLog.entity, ["customer", "customer_billing_line"]),
            inArray(auditLog.action, [...LEGACY_CUSTOMER_ACTIONS, ...LEGACY_LINE_ACTIONS]),
          ),
        ),
    ]);
    const editedCustomers = new Set<string>();
    const editedLines = new Set<string>();
    const editedCodes = new Set<string>();
    for (const a of audits) {
      if (!a.entityId) continue;
      if (a.entity === "customer_billing_line" && LEGACY_LINE_ACTIONS.includes(a.action))
        editedLines.add(a.entityId);
      if (a.entity === "customer" && LEGACY_CUSTOMER_ACTIONS.includes(a.action)) {
        editedCustomers.add(a.entityId);
        const code = (a.after as { projectCode?: unknown } | null)?.projectCode;
        if (a.action === "completion.save" && typeof code === "string")
          editedCodes.add(`${a.entityId}|${norm(code)}`);
      }
    }
    const names = new Map(customers.map((c) => [c.id, c.name]));
    const lineCount = new Map<string, number>();
    for (const l of lines) lineCount.set(l.customerId, (lineCount.get(l.customerId) ?? 0) + 1);
    const aliasesOf = new Map<string, LegacyCustomerRow["aliases"]>();
    for (const a of aliases)
      aliasesOf.set(a.customerId, [
        ...(aliasesOf.get(a.customerId) ?? []),
        { alias: a.alias, source: a.source as AliasSource },
      ]);
    const customerRows: LegacyCustomerRow[] = customers.map((c) => ({
      name: c.name,
      edited: editedCustomers.has(c.id),
      status: c.status,
      billableName: c.billableCustomerId ? (names.get(c.billableCustomerId) ?? null) : null,
      country: c.country,
      shortCode: c.shortCode,
      groupName: c.groupName,
      vatRate: parseVatRate(c.vatRate),
      vatRegime: c.vatRegime,
      paymentDelayDays: c.paymentDelayDays,
      pennylaneCustomerId: c.pennylaneCustomerId,
      notes: c.notes,
      aliases: aliasesOf.get(c.id) ?? [],
      lineCount: lineCount.get(c.id) ?? 0,
    }));
    const lineRows: LegacyLineRow[] = lines.map((l) => ({
      customerName: names.get(l.customerId) ?? "",
      edited: editedLines.has(l.id) || editedCodes.has(`${l.customerId}|${norm(l.projectCode)}`),
      kind: l.kind === "ps" ? "ps" : "mrr",
      projectCode: l.projectCode,
      projectName: l.projectName,
      product: l.product,
      frequency: l.frequency,
      vatRate: parseVatRate(l.vatRate),
      firstBillingDate: l.firstBillingDate,
      paymentDelayDays: l.paymentDelayDays,
      revenueCategory: l.revenueCategory,
      dealStatus: l.dealStatus,
      status: l.status,
    }));
    return {
      data: { customers: customerRows, lines: lineRows },
      edited: customerRows.filter((c) => c.edited).length + lineRows.filter((l) => l.edited).length,
    };
  } catch (error) {
    // Seule l'absence des tables est tolérée : toute autre erreur (délai, connexion, droit) doit remonter, sinon la
    // construction partirait sans les valeurs saisies à la main en croyant la source vide.
    if (!isMissingRelation(error)) throw error;
    return { data: { customers: [], lines: [] }, edited: 0 };
  }
}

/** Erreur Postgres « relation inexistante » (42P01), éventuellement enveloppée par Drizzle (`cause`). */
function isMissingRelation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { code?: unknown }).code === "42P01") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Lit les sources demandées et prépare les entrées du moteur de construction. */
export async function readBuildInputs(
  db: Db,
  sources: BuildSources,
  dimension: DimensionData | null,
): Promise<{ inputs: BuildInputs; read: BuildPreview["read"] }> {
  const read: BuildPreview["read"] = { facts: null, mrr: null, billing: null, legacy: null, dimension: null };
  const inputs: BuildInputs = { today: todayParis() };
  if (sources.facts) {
    const facts = await loadFactRevenue(db);
    inputs.facts = facts.lines;
    read.facts = { lines: facts.lines.length, fetchedAt: facts.snapshot?.fetchedAt ?? null };
  }
  if (sources.mrr) {
    inputs.mrr = await readMrrRows(db);
    read.mrr = { lines: inputs.mrr.length };
  }
  if (sources.billing) {
    inputs.completions = await readCompletionRows(db);
    read.billing = { rows: inputs.completions.length };
  }
  if (sources.legacy) {
    const legacy = await readLegacy(db);
    inputs.legacy = legacy.data;
    read.legacy = { customers: legacy.data.customers.length, edited: legacy.edited };
  }
  if (dimension) {
    inputs.dimension = dimension;
    read.dimension = {
      endCustomers: dimension.endCustomers.length,
      projects: dimension.projects.length,
      billables: dimension.billables.length,
    };
  }
  return { inputs, read };
}
