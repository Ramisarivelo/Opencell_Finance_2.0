import { norm } from "@/lib/core/text";
import {
  completionKey,
  type ManualCompletion,
  type ManualValues,
} from "@/modules/billing/engine/reference/manual";
import type { BillingLine, Customer } from "./types";
import { parseVatRate } from "./vat";

/**
 * Projection du référentiel client vers la structure des « compléments » de la Base de facturation
 * (`Record<clé, ManualCompletion>`), pour que le moteur de reclassement la lise sans changement :
 *
 * - une entrée de niveau client par nom et alias (clé `|client`) : client facturé, TVA, délai ;
 * - une entrée par code projet et par nom (clé `code|client`) : périodicité, première facturation
 *   (= date d'ancrage), TVA et délai de la ligne, catégorie, deal status, produit.
 *
 * Plusieurs lignes d'un même code projet : par champ, la première valeur renseignée l'emporte
 * (lignes triées par première facturation croissante, MRR avant PS).
 */

function compact(values: ManualValues): ManualValues {
  return Object.fromEntries(
    Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== ""),
  ) as ManualValues;
}

function customerValues(customer: Customer): ManualValues {
  return compact({
    billableCustomer: customer.billableCustomerName ?? undefined,
    vatRate: parseVatRate(customer.vatRate) ?? undefined,
    paymentDelayDays: customer.paymentDelayDays ?? undefined,
  });
}

function lineValues(customer: Customer, line: BillingLine): ManualValues {
  return compact({
    billableCustomer: customer.billableCustomerName ?? undefined,
    vatRate: parseVatRate(line.vatRate) ?? parseVatRate(customer.vatRate) ?? undefined,
    paymentDelayDays: line.paymentDelayDays ?? customer.paymentDelayDays ?? undefined,
    revenueCategory: line.revenueCategory ?? undefined,
    revenueSubCategory: line.product || undefined,
    dealStatus: line.dealStatus ?? undefined,
    billingMode: line.frequency ?? undefined,
    anchorDate: line.firstBillingDate ?? undefined,
  });
}

/** Première valeur renseignée par champ, dans l'ordre des lignes. */
function firstDefined(parts: ManualValues[]): ManualValues {
  const out: Record<string, unknown> = {};
  for (const part of parts) for (const [k, v] of Object.entries(part)) if (!(k in out)) out[k] = v;
  return out as ManualValues;
}

const byPriority = (a: BillingLine, b: BillingLine) =>
  a.kind.localeCompare(b.kind) ||
  (a.firstBillingDate ?? "9999").localeCompare(b.firstBillingDate ?? "9999") ||
  a.product.localeCompare(b.product);

export function projectReferential(customers: Customer[]): Record<string, ManualCompletion> {
  const out: Record<string, ManualCompletion> = {};
  const put = (
    projectCode: string | null,
    name: string,
    values: ManualValues,
    at: string,
    by: string,
    products: number,
  ) => {
    const key = completionKey(projectCode, name);
    const clean = { ...values };
    // Un code projet couvrant plusieurs produits : la sous-catégorie d'une seule ligne serait fausse.
    if (products > 1) delete clean.revenueSubCategory;
    const current = out[key];
    out[key] = {
      key,
      projectCode,
      customer: name,
      values: { ...(current?.values ?? {}), ...clean },
      updatedAt: current && current.updatedAt > at ? current.updatedAt : at,
      updatedBy: by,
      referential: true,
    };
  };

  const byId = new Map(customers.map((c) => [c.id, c]));
  for (const own of customers) {
    // TVA et délai : à défaut, ceux de l'entité facturée (la TVA et les conditions de paiement la suivent).
    const billable = own.billableCustomerId ? byId.get(own.billableCustomerId) : undefined;
    const customer: Customer = {
      ...own,
      vatRate: own.vatRate ?? billable?.vatRate ?? null,
      paymentDelayDays: own.paymentDelayDays ?? billable?.paymentDelayDays ?? null,
    };
    const names = [...new Set([customer.name, ...customer.aliases.map((a) => a.alias)])].filter(
      (name) => norm(name) !== "",
    );
    const lines = customer.lines.filter((line) => line.status === "active").sort(byPriority);
    const groups = new Map<string, BillingLine[]>();
    for (const line of lines) {
      const code = norm(line.projectCode);
      groups.set(code, [...(groups.get(code) ?? []), line]);
    }
    for (const name of names) {
      put(null, name, customerValues(customer), customer.updatedAt, customer.updatedBy, 0);
      for (const [code, group] of groups) {
        const values = firstDefined(group.map((line) => lineValues(customer, line)));
        const at = group.reduce((m, l) => (l.updatedAt > m ? l.updatedAt : m), customer.updatedAt);
        const by = group.find((l) => l.updatedAt === at)?.updatedBy ?? customer.updatedBy;
        const products = new Set(group.map((l) => norm(l.product)).filter(Boolean)).size;
        put(code === "" ? null : group[0].projectCode, name, values, at, by, products);
      }
    }
  }
  return out;
}

/**
 * Référentiel par-dessus les compléments historiques de la même clé : champ par champ, le
 * référentiel prime ; les clés connues d'un seul côté sont reprises telles quelles.
 */
export function mergeCompletions(
  legacy: Record<string, ManualCompletion>,
  referential: Record<string, ManualCompletion>,
): Record<string, ManualCompletion> {
  const out: Record<string, ManualCompletion> = { ...legacy };
  for (const [key, entry] of Object.entries(referential)) {
    const old = legacy[key];
    out[key] = old ? { ...entry, values: { ...old.values, ...entry.values } } : entry;
  }
  return out;
}
