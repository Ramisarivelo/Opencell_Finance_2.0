import { isIsoDate } from "@/lib/core/dates";
import { D } from "@/lib/core/money";

/**
 * Conversion des réponses Pennylane API v2 (factures clients, lignes, clients) en lignes des tables
 * `pennylane_invoice`, `pennylane_invoice_line` et `pennylane_customer`. Fonctions pures : un champ
 * absent ou illisible donne `null` (jamais une valeur inventée) ; la réponse complète est gardée en `raw`.
 */

export type Raw = Record<string, unknown>;

const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const t = String(value).trim();
  return t === "" ? null : t;
};

const isTrue = (value: unknown) => value === true || value === "true" || value === 1;

/** Décimal en chaîne (`"12.50"`) ou `null` ; arrondi à `scale` décimales. */
export function decimalText(value: unknown, scale = 2): string | null {
  let t: string | null = null;
  if (typeof value === "number" && Number.isFinite(value)) t = String(value);
  else if (typeof value === "string" && /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(value.trim())) t = value.trim();
  return t === null ? null : new D(t).toDecimalPlaces(scale, D.ROUND_HALF_UP).toFixed(scale);
}

const dateOnly = (value: unknown): string | null => {
  const t = text(value)?.slice(0, 10) ?? null;
  return t && isIsoDate(t) ? t : null;
};

/** Identifiant d'une référence Pennylane (`{ id, url }` ou identifiant brut). */
const refId = (value: unknown): string | null =>
  value && typeof value === "object" ? text((value as Raw).id) : text(value);

export type InvoiceValues = {
  invoiceId: string;
  invoiceNumber: string | null;
  label: string | null;
  status: string | null;
  draft: boolean;
  creditNote: boolean;
  paid: boolean;
  customerId: string | null;
  currency: string | null;
  exchangeRate: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  amountInclVat: string | null;
  amountExVat: string | null;
  amountVat: string | null;
  remainingInclVat: string | null;
  amountInclVatEur: string | null;
  amountVatEur: string | null;
  creditedInvoiceId: string | null;
  externalReference: string | null;
  pdfInvoiceSubject: string | null;
  pennylaneCreatedAt: string | null;
  pennylaneUpdatedAt: string | null;
  archivedAt: string | null;
  raw: Raw;
};

/** Facture de la liste `/customer_invoices` ; `null` sans identifiant exploitable. */
export function toInvoiceValues(raw: Raw): InvoiceValues | null {
  const invoiceId = text(raw.id);
  if (!invoiceId) return null;
  const inclVat = decimalText(raw.currency_amount ?? raw.amount);
  const vat = decimalText(raw.currency_tax ?? raw.tax);
  const exVat =
    decimalText(raw.currency_amount_before_tax ?? raw.amount_before_tax) ??
    (inclVat !== null && vat !== null ? new D(inclVat).minus(vat).toFixed(2) : null);
  return {
    invoiceId,
    invoiceNumber: text(raw.invoice_number),
    label: text(raw.label),
    status: text(raw.status),
    draft: isTrue(raw.draft),
    creditNote: isTrue(raw.credit_note),
    paid: isTrue(raw.paid),
    customerId: refId(raw.customer),
    currency: text(raw.currency),
    exchangeRate: decimalText(raw.exchange_rate, 6),
    invoiceDate: dateOnly(raw.date),
    dueDate: dateOnly(raw.deadline),
    amountInclVat: inclVat,
    amountExVat: exVat,
    amountVat: vat,
    remainingInclVat: decimalText(raw.remaining_amount_with_tax ?? raw.remaining_amount),
    amountInclVatEur: decimalText(raw.amount),
    amountVatEur: decimalText(raw.tax),
    creditedInvoiceId: refId(raw.credited_invoice),
    externalReference: text(raw.external_reference),
    pdfInvoiceSubject: text(raw.pdf_invoice_subject),
    pennylaneCreatedAt: text(raw.created_at),
    pennylaneUpdatedAt: text(raw.updated_at),
    archivedAt: text(raw.archived_at),
    raw,
  };
}

export type InvoiceLineValues = {
  lineId: string;
  position: number;
  label: string | null;
  description: string | null;
  productId: string | null;
  quantity: string | null;
  unit: string | null;
  unitPrice: string | null;
  vatRate: string | null;
  currency: string | null;
  amountInclVat: string | null;
  amountExVat: string | null;
  amountVat: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  raw: Raw;
};

/** Ligne de `/customer_invoices/:id/invoice_lines` ; `null` sans identifiant. */
export function toLineValues(raw: Raw, position: number): InvoiceLineValues | null {
  const lineId = text(raw.id);
  if (!lineId) return null;
  const inclVat = decimalText(raw.currency_amount ?? raw.amount);
  const vat = decimalText(raw.currency_tax ?? raw.tax);
  const exVat =
    decimalText(raw.currency_amount_before_tax ?? raw.amount_before_tax ?? raw.amount_excl_tax) ??
    (inclVat !== null && vat !== null ? new D(inclVat).minus(vat).toFixed(2) : null);
  const dates =
    raw.imputation_dates && typeof raw.imputation_dates === "object" ? (raw.imputation_dates as Raw) : {};
  return {
    lineId,
    position,
    label: text(raw.label),
    description: text(raw.description),
    productId: refId(raw.product),
    quantity: decimalText(raw.quantity, 6),
    unit: text(raw.unit),
    unitPrice: decimalText(raw.raw_currency_unit_price ?? raw.currency_unit_price ?? raw.unit_price, 6),
    vatRate: text(raw.vat_rate),
    currency: text(raw.currency),
    amountInclVat: inclVat,
    amountExVat: exVat,
    amountVat: vat,
    periodStart: dateOnly(dates.start_date),
    periodEnd: dateOnly(dates.end_date),
    raw,
  };
}

export type CustomerValues = {
  customerId: string;
  name: string | null;
  vatNumber: string | null;
  paymentConditions: string | null;
  billingCity: string | null;
  billingCountry: string | null;
  raw: Raw;
};

/** Client de `/customers/:id`. */
export function toCustomerValues(customerId: string, raw: Raw): CustomerValues {
  const address =
    raw.billing_address && typeof raw.billing_address === "object" ? (raw.billing_address as Raw) : {};
  const person = [text(raw.first_name), text(raw.last_name)].filter(Boolean).join(" ");
  return {
    customerId,
    name: text(raw.name) ?? text(raw.company_name) ?? (person || null),
    vatNumber: text(raw.vat_number),
    paymentConditions: text(raw.payment_conditions),
    billingCity: text(address.city),
    billingCountry: text(address.country_alpha2),
    raw,
  };
}

export type CategoryValues = {
  categoryId: string;
  label: string | null;
  weight: string | null;
  categoryGroupId: string | null;
  analyticalCode: string | null;
  raw: Raw;
};

/** Catégorie analytique de `/customer_invoices/:id/categories` ; `null` sans identifiant. */
export function toCategoryValues(raw: Raw): CategoryValues | null {
  const categoryId = text(raw.id);
  if (!categoryId) return null;
  return {
    categoryId,
    label: text(raw.label),
    weight: decimalText(raw.weight, 6),
    categoryGroupId: refId(raw.category_group),
    analyticalCode: text(raw.analytical_code),
    raw,
  };
}

/**
 * Date de paiement, comme l'export CSV historique : le plus récent des paiements de la facture
 * (`/customer_invoices/:id/payments`), daté par `date`, à défaut `paid_at`, à défaut `created_at`
 * (l'API v2 ne documente que `created_at`). `null` sans paiement daté.
 */
export function latestPaymentDate(payments: Raw[]): string | null {
  let latest: string | null = null;
  for (const payment of payments) {
    const raw = [payment.date, payment.paid_at, payment.created_at].find((v) => text(v) !== null);
    // Jour tel qu'écrit par Pennylane (« AAAA-MM-JJ… ») : pas de conversion de fuseau.
    const day = dateOnly(raw);
    if (day && (latest === null || day > latest)) latest = day;
  }
  return latest;
}

/** Filtre `filter=` de la liste : factures modifiées depuis le filigrane (aucun filtre en complet). */
export function updatedSinceFilter(updatedSince: string | null): string | undefined {
  return updatedSince
    ? JSON.stringify([{ field: "updated_at", operator: "gteq", value: updatedSince }])
    : undefined;
}
