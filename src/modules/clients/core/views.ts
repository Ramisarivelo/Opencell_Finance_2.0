import { norm } from "@/lib/core/text";
import { shortCodeOf } from "./codes";
import { billableGaps, lineGaps } from "./completeness";
import type { ReferentialRows } from "./records";
import type { BillableSummary, EndCustomerSummary, Gap, LineFilter, LineRow, LinesPage } from "./types";
import { parseVatRate } from "./vat";

/**
 * Vues calculées de la base : lignes avec valeurs EFFECTIVES (la ligne, à défaut le client facturé, à
 * défaut le client final) et données manquantes, résumés des clients finaux et facturés, filtre des lignes.
 * Calcul pur sur les lignes lues par le dépôt.
 */

export function buildLineRows(rows: ReferentialRows): LineRow[] {
  const endById = new Map(rows.ends.map((e) => [e.id, e]));
  const billById = new Map(rows.billables.map((b) => [b.id, b]));
  const out: LineRow[] = [];
  for (const line of rows.lines) {
    const end = endById.get(line.endId);
    if (!end) continue;
    const own = line.billableId ? (billById.get(line.billableId) ?? null) : null;
    const effective = own ?? (end.billableId ? (billById.get(end.billableId) ?? null) : null);
    const effectiveVatRate = parseVatRate(line.vatRate) ?? effective?.vatRate ?? null;
    out.push({
      id: line.id,
      endCustomerId: end.id,
      endCustomerName: end.name,
      billableCustomerId: own?.id ?? null,
      effectiveBillableId: effective?.id ?? null,
      effectiveBillableName: effective?.name ?? null,
      kind: line.kind,
      longCode: line.longCode,
      shortCode: shortCodeOf(line.longCode),
      projectCode: line.projectCode,
      projectName: line.projectName,
      product: line.product,
      frequency: line.frequency,
      firstBillingDate: line.firstBillingDate,
      firstBillingSource: line.firstBillingSource,
      vatRate: parseVatRate(line.vatRate),
      effectiveVatRate,
      paymentDelayDays: line.delay,
      effectiveDelayDays: line.delay ?? effective?.delay ?? null,
      revenueCategory: line.revenueCategory,
      dealStatus: line.dealStatus,
      status: line.status,
      notes: line.notes,
      gaps: lineGaps({
        kind: line.kind,
        status: line.status,
        hasBillable: effective !== null,
        effectiveVatRate,
        frequency: line.frequency,
        firstBillingDate: line.firstBillingDate,
      }),
      updatedAt: line.updatedAt,
      updatedBy: line.updatedBy,
    });
  }
  return out.sort(
    (a, b) =>
      a.endCustomerName.localeCompare(b.endCustomerName, "fr") ||
      a.kind.localeCompare(b.kind) ||
      a.longCode.localeCompare(b.longCode, "fr") ||
      a.product.localeCompare(b.product, "fr"),
  );
}

export function buildEndSummaries(rows: ReferentialRows, lineRows: LineRow[]): EndCustomerSummary[] {
  const billById = new Map(rows.billables.map((b) => [b.id, b]));
  const byEnd = new Map<string, LineRow[]>();
  for (const l of lineRows) byEnd.set(l.endCustomerId, [...(byEnd.get(l.endCustomerId) ?? []), l]);
  return rows.ends
    .map((end) => {
      const own = byEnd.get(end.id) ?? [];
      const active = own.filter((l) => l.status === "active");
      return {
        id: end.id,
        name: end.name,
        status: end.status,
        shortCode: end.shortCode,
        groupName: end.groupName,
        country: end.country,
        billableCustomerId: end.billableId,
        billableName: end.billableId ? (billById.get(end.billableId)?.name ?? null) : null,
        aliasNames: end.aliases.map((a) => a.alias),
        codes: [...new Set(own.map((l) => l.shortCode).filter(Boolean))].sort(),
        mrrLines: active.filter((l) => l.kind === "mrr").length,
        psLines: active.filter((l) => l.kind === "ps").length,
        gapLines: active.filter((l) => l.gaps.length > 0).length,
        updatedAt: end.updatedAt,
        updatedBy: end.updatedBy,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

export function buildBillableSummaries(rows: ReferentialRows, lineRows: LineRow[]): BillableSummary[] {
  const endById = new Map(rows.ends.map((e) => [e.id, e]));
  const endsOf = new Map<string, Set<string>>();
  const linesOf = new Map<string, number>();
  const link = (billableId: string | null, endId: string) => {
    if (!billableId) return;
    endsOf.set(billableId, (endsOf.get(billableId) ?? new Set()).add(endId));
  };
  for (const end of rows.ends) link(end.billableId, end.id);
  for (const l of lineRows) {
    link(l.effectiveBillableId, l.endCustomerId);
    if (l.effectiveBillableId)
      linesOf.set(l.effectiveBillableId, (linesOf.get(l.effectiveBillableId) ?? 0) + 1);
  }
  return rows.billables
    .map((b) => ({
      id: b.id,
      name: b.name,
      legalName: b.legalName,
      status: b.status,
      pennylaneCustomerId: b.pennylaneId,
      country: b.country,
      vatRate: b.vatRate,
      vatRegime: b.vatRegime,
      paymentDelayDays: b.delay,
      aliasNames: b.aliases.map((a) => a.alias),
      endCustomerNames: [...(endsOf.get(b.id) ?? [])]
        .map((id) => endById.get(id)?.name ?? "")
        .filter(Boolean)
        .sort((x, y) => x.localeCompare(y, "fr")),
      lineCount: linesOf.get(b.id) ?? 0,
      gaps: billableGaps(b),
      updatedAt: b.updatedAt,
      updatedBy: b.updatedBy,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

/** Filtre et pagine les lignes (recherche sans accents ni casse dans clients, codes, projet et produit). */
export function filterLineRows(all: LineRow[], filter: LineFilter): LinesPage {
  const q = norm(filter.search);
  const gap: Gap | "any" | undefined = filter.gap;
  const rows = all.filter((l) => {
    if (filter.kind && l.kind !== filter.kind) return false;
    if (filter.status && l.status !== filter.status) return false;
    if (filter.endCustomerId && l.endCustomerId !== filter.endCustomerId) return false;
    if (filter.billableCustomerId && l.effectiveBillableId !== filter.billableCustomerId) return false;
    if (gap === "any" && l.gaps.length === 0) return false;
    if (gap && gap !== "any" && !l.gaps.includes(gap)) return false;
    if (q === "") return true;
    return norm(
      [
        l.endCustomerName,
        l.effectiveBillableName,
        l.longCode,
        l.projectCode,
        l.projectName,
        l.product,
        l.shortCode,
      ].join(" "),
    ).includes(q);
  });
  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.max(filter.offset ?? 0, 0);
  return { rows: rows.slice(offset, offset + limit), total: rows.length, offset };
}
