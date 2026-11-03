import { norm } from "@/lib/core/text";
import { codeSubKey, type InvoiceProfile, type InvoiceReference } from "./invoice-reference";
import { completionKey, type ManualCompletion, type ManualValues } from "./manual";

/**
 * Reclassement d'une ligne MRR depuis les factures réelles, puis les compléments
 * saisis. Chaque champ indique sa source : facture, saisie, MRR ou valeur par défaut.
 */

export type FieldSource = "invoice" | "manual" | "mrr" | "default";
export type Resolved = { value: string | null; source: FieldSource | null };
export type MatchLevel = "code+sub" | "code" | "customer+sub" | "customer-services";

export const MATCH_LABELS: Record<MatchLevel, string> = {
  "code+sub": "Code projet et sous-catégorie",
  code: "Code projet",
  "customer+sub": "Client et sous-catégorie",
  "customer-services": "Client (services)",
};

export const SOURCE_LABELS: Record<FieldSource, string> = {
  invoice: "Facture",
  manual: "Saisie",
  mrr: "MRR",
  default: "Par défaut",
};

export type LineInput = {
  kind: "licensing" | "services";
  customer: string;
  projectCode: string | null;
  subCategory: string | null;
};

export type ProfileField =
  | "endCustomer"
  | "billableCustomer"
  | "vatRate"
  | "revenueCategory"
  | "revenueSubCategory"
  | "shortCode"
  | "longCode"
  | "project"
  | "dealStatus"
  | "salesStatus"
  | "paymentTerms";

export type LineProfile = {
  key: string;
  match: MatchLevel | null;
  /** Profil de la ligne exacte (code + sous-catégorie) : périodicité et ancrage déduits. */
  lineInvoice: InvoiceProfile | null;
  /** Profils retenus, du plus précis au plus large. */
  invoices: InvoiceProfile[];
  manual: ManualValues | null;
  fields: Record<ProfileField, Resolved>;
};

const FIELDS: ProfileField[] = [
  "endCustomer",
  "billableCustomer",
  "vatRate",
  "revenueCategory",
  "revenueSubCategory",
  "shortCode",
  "longCode",
  "project",
  "dealStatus",
  "salesStatus",
  "paymentTerms",
];

const MANUAL_FOR: Partial<Record<ProfileField, keyof ManualValues>> = {
  billableCustomer: "billableCustomer",
  vatRate: "vatRate",
  revenueCategory: "revenueCategory",
  revenueSubCategory: "revenueSubCategory",
  dealStatus: "dealStatus",
};

function pick(
  invoices: InvoiceProfile[],
  field: ProfileField,
  sameProduct: InvoiceProfile | null,
): string | null {
  for (const invoice of invoices) {
    if (field === "revenueSubCategory") {
      // Un code projet couvre parfois plusieurs produits : la sous-catégorie n'est reprise
      // que d'une facture du même produit, ou d'un code qui n'en facture qu'un.
      const single = new Set(invoice.subCategories.map(norm)).size === 1;
      if ((invoice === sameProduct || single) && invoice.revenueSubCategory)
        return invoice.revenueSubCategory;
      continue;
    }
    const value = invoice[field];
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}

export function resolveLineProfile(
  input: LineInput,
  reference: InvoiceReference,
  manual: Record<string, ManualCompletion>,
): LineProfile {
  const key = completionKey(input.projectCode, input.customer);
  const code = norm(input.projectCode);
  let match: MatchLevel | null = null;
  let invoices: InvoiceProfile[] = [];
  let lineInvoice: InvoiceProfile | null = null;
  if (code) {
    const exact = reference.byCodeSub[codeSubKey(input.projectCode, input.subCategory)];
    const byCode = reference.byCode[code];
    if (exact) {
      match = "code+sub";
      lineInvoice = exact;
      invoices = byCode ? [exact, byCode] : [exact];
    } else if (byCode) {
      match = "code";
      invoices = [byCode];
    }
  }
  if (!match) {
    const bySub = norm(input.subCategory)
      ? reference.byCustomerSub[codeSubKey(input.customer, input.subCategory)]
      : undefined;
    if (bySub) {
      match = "customer+sub";
      invoices = [bySub];
    } else if (input.kind === "services") {
      const services = reference.byCustomerServices[norm(input.customer)];
      if (services) {
        match = "customer-services";
        invoices = [services];
      }
    }
  }
  // Base clients : le CODE désigne la ligne de façon fiable (le nom du client d'une ligne MRR peut être une
  // orthographe inconnue) ; les valeurs de niveau client (TVA, client facturé, délai) complètent celles de la ligne.
  const byCode = code ? manual[completionKey(input.projectCode, null)] : undefined;
  const own = manual[key] ?? (byCode?.referential ? byCode : undefined);
  const clientLevel = manual[completionKey(null, input.customer)];
  const inherited = clientLevel?.referential ? clientLevel.values : null;
  const values = own || inherited ? { ...(inherited ?? {}), ...(own?.values ?? {}) } : null;
  const fields = {} as Record<ProfileField, Resolved>;
  const sameProduct = match === "code+sub" || match === "customer+sub" ? invoices[0] : null;
  // Client facturé et TVA : facture la plus récente du CODE PROJET, quelle que soit la sous-catégorie
  // (ils suivent le contrat, pas le produit) ; à défaut, valeurs habituelles du client.
  const codeLevel = code ? reference.byCode[code] : undefined;
  const hint = reference.customerHints[norm(input.customer)];
  for (const field of FIELDS) {
    const contractLevel = field === "billableCustomer" || field === "vatRate";
    let fromInvoice = pick(
      contractLevel && codeLevel ? [codeLevel, ...invoices] : invoices,
      field,
      sameProduct,
    );
    if (fromInvoice === null && contractLevel) fromInvoice = hint?.[field] ?? null;
    if (fromInvoice !== null) {
      fields[field] = { value: fromInvoice, source: "invoice" };
      continue;
    }
    const manualField = MANUAL_FOR[field];
    const fromManual = manualField ? values?.[manualField] : undefined;
    if (typeof fromManual === "string" && fromManual !== "") {
      fields[field] = { value: fromManual, source: "manual" };
      continue;
    }
    fields[field] = { value: null, source: null };
  }
  return { key, match, lineInvoice, invoices, manual: values, fields };
}

/** Valeur et source d'un champ, avec repli MRR puis valeur par défaut. */
export function withFallback(
  resolved: Resolved,
  mrr: string | null | undefined,
  fallback?: string | null,
): Resolved {
  if (resolved.value !== null) return resolved;
  if (mrr !== null && mrr !== undefined && mrr !== "") return { value: mrr, source: "mrr" };
  if (fallback !== null && fallback !== undefined) return { value: fallback, source: "default" };
  return { value: null, source: null };
}
