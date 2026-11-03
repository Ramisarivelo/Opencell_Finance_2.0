import { norm } from "@/lib/core/text";
import {
  completionKey,
  type ManualCompletion,
  type ManualValues,
} from "@/modules/billing/engine/reference/manual";
import type { BillRecord, LineRecord, ReferentialRows } from "./records";
import { parseVatRate } from "./vat";

/**
 * Projection de la base clients vers la structure des « compléments » de la Base de facturation
 * (`Record<clé, ManualCompletion>`), pour que le moteur de reclassement la lise sans changement.
 *
 * Pour chaque ligne active (code long de facturation) :
 * - une entrée par nom et alias du client final (clé `code|client`) ;
 * - une entrée PAR CODE SEUL (clé `code|`) : le code désigne le client de façon fiable, même quand le nom de
 *   la ligne MRR est une orthographe inconnue ;
 * - une entrée par code projet de base, si libre (relie les lignes SU et PS d'un même projet).
 * Puis une entrée de niveau client par nom et alias (clé `|client`) : client facturé principal, TVA, délai.
 *
 * Valeurs : client facturé = celui de la ligne, sinon celui du client final ; TVA et délai = ceux de la ligne,
 * sinon du client facturé ; périodicité, produit, catégorie, Deal status de la ligne. La première facturation
 * ne sert d'ancre que si elle est SAISIE : une date observée dans les factures est déjà connue du moteur.
 * Plusieurs lignes d'un même code : par champ, la première valeur renseignée l'emporte (MRR avant PS).
 */

function compact(values: ManualValues): ManualValues {
  return Object.fromEntries(
    Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== ""),
  ) as ManualValues;
}

function firstDefined(parts: ManualValues[]): ManualValues {
  const out: Record<string, unknown> = {};
  for (const part of parts) for (const [k, v] of Object.entries(part)) if (!(k in out)) out[k] = v;
  return out as ManualValues;
}

function lineValues(
  main: BillRecord | null,
  billables: Map<string, BillRecord>,
  line: LineRecord,
): ManualValues {
  const own = line.billableId ? (billables.get(line.billableId) ?? null) : null;
  const billable = own ?? main;
  return compact({
    billableCustomer: billable?.name,
    vatRate: parseVatRate(line.vatRate) ?? billable?.vatRate ?? undefined,
    paymentDelayDays: line.delay ?? billable?.delay ?? undefined,
    revenueCategory: line.revenueCategory ?? undefined,
    revenueSubCategory: line.product || undefined,
    dealStatus: line.dealStatus ?? undefined,
    billingMode: line.frequency ?? undefined,
    anchorDate: line.firstBillingSource === "invoice" ? undefined : (line.firstBillingDate ?? undefined),
  });
}

const byPriority = (a: LineRecord, b: LineRecord) =>
  a.kind.localeCompare(b.kind) ||
  (a.firstBillingDate ?? "9999").localeCompare(b.firstBillingDate ?? "9999") ||
  a.product.localeCompare(b.product);

export function projectReferential(rows: ReferentialRows): Record<string, ManualCompletion> {
  const out: Record<string, ManualCompletion> = {};
  const billables = new Map(rows.billables.map((b) => [b.id, b]));
  const linesOf = new Map<string, LineRecord[]>();
  for (const l of rows.lines) {
    if (l.status !== "active") continue;
    linesOf.set(l.endId, [...(linesOf.get(l.endId) ?? []), l]);
  }

  const put = (
    code: string | null,
    name: string | null,
    values: ManualValues,
    at: string,
    by: string,
    products: number,
    onlyIfFree = false,
  ) => {
    const key = completionKey(code, name);
    if (onlyIfFree && out[key]) return;
    const clean = { ...values };
    // Un code couvrant plusieurs produits : la sous-catégorie d'une seule ligne serait fausse.
    if (products > 1) delete clean.revenueSubCategory;
    const current = out[key];
    out[key] = {
      key,
      projectCode: code,
      customer: name ?? "",
      values: { ...(current?.values ?? {}), ...clean },
      updatedAt: current && current.updatedAt > at ? current.updatedAt : at,
      updatedBy: by,
      referential: true,
    };
  };

  for (const end of rows.ends) {
    const names = [...new Set([end.name, ...end.aliases.map((a) => a.alias)])].filter((n) => norm(n) !== "");
    const main = end.billableId ? (billables.get(end.billableId) ?? null) : null;
    const clientLevel = compact({
      billableCustomer: main?.name,
      vatRate: main?.vatRate ?? undefined,
      paymentDelayDays: main?.delay ?? undefined,
    });
    for (const name of names) put(null, name, clientLevel, end.updatedAt, end.updatedBy, 0);

    const groups = new Map<string, LineRecord[]>();
    for (const line of [...(linesOf.get(end.id) ?? [])].sort(byPriority)) {
      const key = norm(line.longCode);
      if (key === "") continue;
      groups.set(key, [...(groups.get(key) ?? []), line]);
    }
    for (const group of groups.values()) {
      const values = firstDefined(group.map((line) => lineValues(main, billables, line)));
      const at = group.reduce((m, l) => (l.updatedAt > m ? l.updatedAt : m), end.updatedAt);
      const by = group.find((l) => l.updatedAt === at)?.updatedBy ?? end.updatedBy;
      const products = new Set(group.map((l) => norm(l.product)).filter(Boolean)).size;
      const code = group[0].longCode;
      for (const name of names) put(code, name, values, at, by, products);
      put(code, null, values, at, by, products);
      const base = group.find((l) => l.projectCode && norm(l.projectCode) !== norm(code))?.projectCode;
      if (base) put(base, null, values, at, by, products, true);
    }
  }
  return out;
}

/**
 * Base clients par-dessus les compléments historiques de la même clé : champ par champ, la base prime ;
 * les clés connues d'un seul côté sont reprises telles quelles.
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

/** Un taux de TVA par nom : client final (TVA de son client facturé) et client facturé (nom, dénomination légale, alias). */
export function referentialVat(rows: ReferentialRows): { name: string; rate: string }[] {
  const billables = new Map(rows.billables.map((b) => [b.id, b]));
  const out: { name: string; rate: string }[] = [];
  const push = (rate: string | null | undefined, names: (string | null)[]) => {
    const ratio = parseVatRate(rate);
    if (ratio === null) return;
    for (const name of names) if (name && norm(name) !== "") out.push({ name, rate: ratio });
  };
  for (const b of rows.billables) push(b.vatRate, [b.name, b.legalName, ...b.aliases.map((a) => a.alias)]);
  for (const e of rows.ends) {
    const main = e.billableId ? billables.get(e.billableId) : undefined;
    push(main?.vatRate, [e.name, ...e.aliases.map((a) => a.alias)]);
  }
  return out;
}
