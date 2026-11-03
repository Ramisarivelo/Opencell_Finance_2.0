import { and, eq, sql } from "drizzle-orm";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { type IsoDate, type IsoMonth, lastDay } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import type { Db } from "@/lib/db";
import { auditLog, faeAccrual } from "@/lib/db/schema";
import { computePaymentDelays } from "@/modules/billing/engine/reference/invoice-reference";
import { accountText, cleanText, isBlank, parseDate, roundMoney, toDec } from "./core/parsing";
import type { Row } from "./core/types";
import { buildVatReferential, type ReferentialVat, withReferentialVat } from "./core/vat";
import { type AccrualOverride, defaultInvoiceDate, resolveAccrualDates } from "./fae/accrual-dates";
import { computeFaeRow } from "./fae/calc";

/**
 * Accruals FAE pour Power BI (table `fae_accrual`), générés depuis les accruals Pennylane.
 *
 * Remplacement à la régénération : les lignes `active` du mois deviennent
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

export type AccrualFlag = "delayGlobal" | "delayMissing" | "noFactMatch" | "vatMissing";

/** Accrual Pennylane (ligne FAE du grand livre) prêt pour Power BI. Montants en chaînes décimales. */
export type PowerBiAccrual = {
  /** Identifiant stable de la ligne (référence de la ligne du grand livre). */
  key: string;
  endCustomer: string | null;
  billableCustomer: string | null;
  shortCode: string | null;
  longCode: string | null;
  project: string | null;
  revenueCategory: string | null;
  revenueSubCategory: string | null;
  label: string | null;
  periodStartDate: IsoDate | null;
  periodEndDate: IsoDate | null;
  vatRate: string | null;
  baseAmountExVat: string;
  amountVat: string;
  amountIncVat: string;
  account: string | null;
  /** Délai moyen de paiement du client (jours), null si inconnu. */
  delayDays: number | null;
  invoiceDate: IsoDate;
  /** Date de facturation + délai moyen du client, ou saisie. */
  datePaymentExpected: IsoDate | null;
  flags: AccrualFlag[];
};

/** Médianes partagées avec la Base de facturation, incluant l'historique Legacy et Pennylane. */
export function paymentDelaysFor(facts: FactRevenueLine[], today?: IsoDate) {
  return computePaymentDelays(facts, today);
}

/**
 * Accruals Power BI à partir des lignes FAE du grand livre Pennylane (`faeRowsFromLedger`).
 * Indépendant du brouillon et de l'écriture : seuls les champs Fact_Revenue (client facturé, codes,
 * catégories), la date de facturation et la date de paiement prévue sont ajoutés.
 * Date de paiement prévue = date de facturation + médiane client, catégorie ou globale
 * (Fact_Revenue Pennylane et Legacy) ; le repli global est signalé.
 */
export function buildPowerBiAccruals(input: {
  month: IsoMonth;
  rows: Row[];
  facts: FactRevenueLine[];
  /** TVA de la base clients : comble uniquement les clients sans facture. */
  referentialVat?: ReferentialVat[];
  /** Date de facturation de toutes les lignes sans saisie propre ; défaut : fin du mois suivant. */
  invoiceDate?: IsoDate | null;
  overrides?: Record<string, AccrualOverride>;
  today?: IsoDate;
}): PowerBiAccrual[] {
  const lookup = factAttributesIndex(input.facts);
  const referential = withReferentialVat(buildVatReferential(input.facts), input.referentialVat ?? []);
  const delays = paymentDelaysFor(input.facts, input.today);
  const fallbackDate = input.invoiceDate ?? defaultInvoiceDate(input.month);
  return input.rows.map((row, index) => {
    const flags: AccrualFlag[] = [];
    const key = text(row.Source) ?? `ligne ${index + 1}`;
    const attributes = lookup(row.Client, row["Code analytique"]);
    if (Object.values(attributes).every((value) => value === null)) flags.push("noFactMatch");
    let ht = toDec(row["Montant HT"]) ?? new D(0);
    ht = roundMoney(ht);
    const computed = computeFaeRow(row, referential);
    let vat = computed.vat;
    if (vat === null) {
      vat = new D(0);
      flags.push("vatMissing");
    }
    // Priorité au client, à la catégorie, puis au global, sur l'historique des factures payées.
    const customerKey = [norm(row.Client), norm(attributes.billableCustomer)].find(
      (name) => name && Object.hasOwn(delays.lookup, name),
    );
    let delayDays: number | null = customerKey ? delays.lookup[customerKey] : null;
    const categoryDelay = delays.categoryLookup[norm(attributes.revenueCategory)];
    if (delayDays === null && categoryDelay !== undefined) delayDays = categoryDelay;
    if (delayDays === null && delays.globalDays !== null) {
      delayDays = delays.globalDays;
      flags.push("delayGlobal");
    }
    if (delayDays === null) flags.push("delayMissing");
    const { invoiceDate, datePaymentExpected } = resolveAccrualDates({
      delayDays,
      fallbackInvoiceDate: fallbackDate,
      override: input.overrides?.[key],
    });
    return {
      key,
      endCustomer: text(row.Client),
      ...attributes,
      longCode: text(row["Code analytique"]),
      label: text(row["Libellé facture"]),
      periodStartDate: isoOrNull(row["Date début"]),
      periodEndDate: isoOrNull(row["Date fin"]),
      vatRate: computed.rate === null ? null : computed.rate.toFixed(),
      baseAmountExVat: ht.toFixed(2),
      amountVat: vat.toFixed(2),
      amountIncVat: ht.plus(vat).toFixed(2),
      account: accountText(row["N° compte"]) || null,
      delayDays,
      invoiceDate,
      datePaymentExpected,
      flags,
    };
  });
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

/** Lignes `fae_accrual` d'un jeu d'accruals Power BI. */
export function accrualInsertRows(
  month: IsoMonth,
  accruals: PowerBiAccrual[],
): Omit<AccrualRow, "validationId" | "validatedBy" | "sourceDraftRevision">[] {
  const accrualDate = lastDay(month);
  return accruals.map((line, index) => ({
    closingMonth: month,
    accrualDate,
    endCustomer: line.endCustomer,
    billableCustomer: line.billableCustomer,
    shortCode: line.shortCode,
    project: line.project,
    revenueCategory: line.revenueCategory,
    revenueSubCategory: line.revenueSubCategory,
    invoiceLabel: line.label,
    longCode: line.longCode,
    baseAmountExVat: line.baseAmountExVat,
    vatRate: line.vatRate === null ? null : new D(line.vatRate).toFixed(6),
    amountVat: line.amountVat,
    amountIncVat: line.amountIncVat,
    currency: "EUR",
    periodStartDate: line.periodStartDate,
    periodEndDate: line.periodEndDate,
    invoiceDate: line.invoiceDate,
    paymentDelayDays: line.delayDays,
    datePaymentExpected: line.datePaymentExpected,
    account: line.account,
    source: line.key,
    lineNo: index + 1,
  }));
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

/** Accruals de la génération active du mois (pour les modifier), dans l'ordre de la grille. */
export async function activeFaeAccruals(db: Db, month: IsoMonth): Promise<PowerBiAccrual[]> {
  const rows = await db
    .select()
    .from(faeAccrual)
    .where(and(eq(faeAccrual.closingMonth, month), eq(faeAccrual.status, "active")))
    .orderBy(faeAccrual.lineNo);
  return rows.map((row) => ({
    key: row.source ?? `ligne ${row.lineNo}`,
    endCustomer: row.endCustomer,
    billableCustomer: row.billableCustomer,
    shortCode: row.shortCode,
    longCode: row.longCode,
    project: row.project,
    revenueCategory: row.revenueCategory,
    revenueSubCategory: row.revenueSubCategory,
    label: row.invoiceLabel,
    periodStartDate: row.periodStartDate,
    periodEndDate: row.periodEndDate,
    vatRate: row.vatRate === null ? null : new D(row.vatRate).toFixed(),
    baseAmountExVat: new D(row.baseAmountExVat).toFixed(2),
    amountVat: new D(row.amountVat).toFixed(2),
    amountIncVat: new D(row.amountIncVat).toFixed(2),
    account: row.account,
    delayDays: row.paymentDelayDays,
    invoiceDate: row.invoiceDate ?? lastDay(month),
    datePaymentExpected: row.datePaymentExpected,
    flags: [],
  }));
}
