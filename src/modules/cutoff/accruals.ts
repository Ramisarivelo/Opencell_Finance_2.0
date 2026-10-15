import { and, eq, sql } from "drizzle-orm";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import type { IsoDate, IsoMonth } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import type { Db } from "@/lib/db";
import { auditLog, faeAccrual } from "@/lib/db/schema";
import { PUBLISHABLE_STATUSES } from "./core/journal";
import { accountText, cleanText, isBlank, parseDate, roundMoney, toDec } from "./core/parsing";
import type { Row, RowStatus } from "./core/types";

/**
 * Accruals FAE validés pour Power BI (table `fae_accrual`).
 *
 * Remplacement à la revalidation : les lignes `active` du mois deviennent
 * `superseded` (conservées), les nouvelles sont insérées `active`, dans une seule
 * transaction. Power BI ne lit que `status = 'active'`.
 */

export type AccrualRow = typeof faeAccrual.$inferInsert;

type FactAttributes = {
  billableCustomer: string | null;
  shortCode: string | null;
  project: string | null;
  revenueCategory: string | null;
  revenueSubCategory: string | null;
};

function newer(candidate: FactRevenueLine, current: FactRevenueLine): boolean {
  const a = candidate.invoiceDate ?? "";
  const b = current.invoiceDate ?? "";
  return a !== b ? a > b : (candidate.invoiceId ?? "") > (current.invoiceId ?? "");
}

/**
 * Attributs Fact_Revenue d'une ligne FAE : par Long code (= code analytique) d'abord,
 * puis par End customer. On retient la facture la plus récente de la correspondance.
 */
export function factAttributesIndex(lines: FactRevenueLine[]) {
  const byLongCode = new Map<string, FactRevenueLine>();
  const byCustomer = new Map<string, FactRevenueLine>();
  const keep = (map: Map<string, FactRevenueLine>, key: string, line: FactRevenueLine) => {
    const current = map.get(key);
    if (!current || newer(line, current)) map.set(key, line);
  };
  for (const line of lines) {
    if (line.longCode) keep(byLongCode, norm(line.longCode), line);
    if (line.endCustomer) keep(byCustomer, norm(line.endCustomer), line);
  }
  return (client: unknown, analytic: unknown): FactAttributes => {
    const match =
      (!isBlank(analytic) ? byLongCode.get(norm(analytic)) : undefined) ??
      (!isBlank(client) ? byCustomer.get(norm(client)) : undefined);
    return {
      billableCustomer: match?.billableCustomer ?? null,
      shortCode: match?.shortCode ?? null,
      project: match?.project ?? null,
      revenueCategory: match?.revenueCategory ?? null,
      revenueSubCategory: match?.revenueSubCategory ?? null,
    };
  };
}

function text(value: unknown): string | null {
  return isBlank(value) ? null : cleanText(value);
}

function isoOrNull(value: unknown): IsoDate | null {
  try {
    return parseDate(value);
  } catch {
    return null;
  }
}

/** Lignes d'accrual des lignes FAE retenues (mêmes statuts publiables que l'écriture). */
export function buildAccrualRows(input: {
  month: IsoMonth;
  closingDate: IsoDate;
  computed: Row[];
  statuses: readonly (RowStatus | string)[];
  facts: FactRevenueLine[];
}): Omit<AccrualRow, "validationId" | "validatedBy" | "sourceDraftRevision">[] {
  const lookup = factAttributesIndex(input.facts);
  const rows: Omit<AccrualRow, "validationId" | "validatedBy" | "sourceDraftRevision">[] = [];
  input.computed.forEach((row, index) => {
    if (!PUBLISHABLE_STATUSES.has(String(input.statuses[index]) as RowStatus)) return;
    const ht = toDec(row["Montant HT"]);
    const vat = toDec(row.TVA);
    const ttc = toDec(row.TTC);
    if (ht === null || vat === null || ttc === null) {
      throw new Error(`Ligne ${index + 1} valide mais montant HT, TVA ou TTC absent.`);
    }
    const rate = toDec(row["TVA %"]);
    rows.push({
      closingMonth: input.month,
      accrualDate: input.closingDate,
      endCustomer: text(row.Client),
      ...lookup(row.Client, row["Code analytique"]),
      invoiceLabel: text(row["Libellé facture"]),
      longCode: text(row["Code analytique"]),
      baseAmountExVat: roundMoney(ht).toFixed(2),
      vatRate: rate === null ? null : rate.toFixed(6),
      amountVat: roundMoney(vat).toFixed(2),
      amountIncVat: roundMoney(ttc).toFixed(2),
      currency: "EUR",
      periodStartDate: isoOrNull(row["Date début"]),
      periodEndDate: isoOrNull(row["Date fin"]),
      account: accountText(row["N° compte"]) || null,
      source: text(row.Source),
      lineNo: index + 1,
    });
  });
  return rows;
}

export type AccrualReplacement = { validationId: string; inserted: number; superseded: number };

/** Remplace les accruals actifs d'un mois (transaction unique, ancien jeu conservé en `superseded`). */
export async function replaceFaeAccruals(
  db: Db,
  input: {
    month: IsoMonth;
    validatedBy: string;
    draftRevision: number;
    rows: Omit<AccrualRow, "validationId" | "validatedBy" | "sourceDraftRevision">[];
    now?: Date;
  },
): Promise<AccrualReplacement> {
  const validationId = crypto.randomUUID();
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    // Deux validations simultanées du même mois s'exécutent l'une après l'autre.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`fae_accrual:${input.month}`}))`);
    const superseded = await tx
      .update(faeAccrual)
      .set({ status: "superseded", supersededAt: now, supersededByValidationId: validationId })
      .where(and(eq(faeAccrual.closingMonth, input.month), eq(faeAccrual.status, "active")))
      .returning({ id: faeAccrual.id });
    for (let i = 0; i < input.rows.length; i += 200) {
      await tx.insert(faeAccrual).values(
        input.rows.slice(i, i + 200).map((row) => ({
          ...row,
          validationId,
          status: "active",
          validatedBy: input.validatedBy,
          validatedAt: now,
          sourceDraftRevision: input.draftRevision,
        })),
      );
    }
    await tx.insert(auditLog).values({
      actor: input.validatedBy,
      module: "cutoff",
      action: "fae.validate",
      entity: "FAE",
      entityId: input.month,
      after: {
        validationId,
        rows: input.rows.length,
        superseded: superseded.length,
        draftRevision: input.draftRevision,
      },
    });
    return { validationId, inserted: input.rows.length, superseded: superseded.length };
  });
}

export type ActiveFaeValidation = {
  validationId: string;
  validatedBy: string;
  validatedAt: string;
  rows: number;
  totalHt: string;
  totalVat: string;
  totalTtc: string;
  draftRevision: number;
};

/** Validation active du mois (null si aucune). */
export async function activeFaeValidation(db: Db, month: IsoMonth): Promise<ActiveFaeValidation | null> {
  const [row] = await db
    .select({
      validationId: faeAccrual.validationId,
      validatedBy: sql<string>`max(${faeAccrual.validatedBy})`,
      validatedAt: sql<string>`to_char(max(${faeAccrual.validatedAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
      rows: sql<number>`count(*)::int`,
      totalHt: sql<string>`coalesce(sum(${faeAccrual.baseAmountExVat}), 0)::text`,
      totalVat: sql<string>`coalesce(sum(${faeAccrual.amountVat}), 0)::text`,
      totalTtc: sql<string>`coalesce(sum(${faeAccrual.amountIncVat}), 0)::text`,
      draftRevision: sql<number>`max(${faeAccrual.sourceDraftRevision})::int`,
    })
    .from(faeAccrual)
    .where(and(eq(faeAccrual.closingMonth, month), eq(faeAccrual.status, "active")))
    .groupBy(faeAccrual.validationId);
  return row ?? null;
}
