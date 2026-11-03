import { toIsoDate } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import { kindOfCode } from "./codes";
import type { ImportProblem } from "./dimension";
import type { BillRecord, ReferentialRows } from "./records";
import type { ReferentialSeed, SeedBillable, SeedEnd, SeedLine } from "./seed";
import type { LineRow } from "./types";
import {
  type BillingFrequency,
  type EndCustomerStatus,
  type LineKind,
  type LineStatus,
  VAT_REGIMES,
  type VatRegime,
} from "./types";
import { parseVatRate, vatPercent } from "./vat";

/**
 * Classeur Excel « à plat » de la base clients (calcul pur : le navigateur lit le fichier, le serveur ne
 * reçoit que des données structurées). Une ligne = une ligne de facturation, avec son client final et son
 * client facturé ; les lignes qui portent le même client sont regroupées. Une ligne sans code long décrit un
 * client final seul (ou, sans client final, un client facturé seul).
 *
 * Les en-têtes sont reconnus en français ou en anglais, sans tenir compte de la casse ni des accents.
 * Au moins l'une des colonnes « Client final » ou « Client facturé » est obligatoire.
 */

export const COLUMNS = [
  "endCustomer",
  "endShortCode",
  "endGroup",
  "endCountry",
  "endStatus",
  "endAliases",
  "billable",
  "legalName",
  "pennylaneId",
  "billableCountry",
  "billableVat",
  "billableRegime",
  "billableDelay",
  "billableAliases",
  "kind",
  "longCode",
  "projectCode",
  "projectName",
  "product",
  "lineBillable",
  "frequency",
  "firstBilling",
  "lineVat",
  "lineDelay",
  "category",
  "dealStatus",
  "lineStatus",
  "notes",
] as const;
export type ColumnKey = (typeof COLUMNS)[number];

/** En-têtes écrits à l'export (français) ; l'import accepte aussi les synonymes ci-dessous. */
export const COLUMN_HEADERS: Record<ColumnKey, string> = {
  endCustomer: "Client final",
  endShortCode: "Code court (trigramme)",
  endGroup: "Groupe",
  endCountry: "Pays du client final",
  endStatus: "Statut du client final",
  endAliases: "Alias du client final",
  billable: "Client facturé",
  legalName: "Dénomination légale",
  pennylaneId: "ID Pennylane",
  billableCountry: "Pays du client facturé",
  billableVat: "TVA du client facturé (%)",
  billableRegime: "Régime de TVA",
  billableDelay: "Délai de paiement (j)",
  billableAliases: "Alias du client facturé",
  kind: "Type",
  longCode: "Code long",
  projectCode: "Code projet",
  projectName: "Projet",
  product: "Produit",
  lineBillable: "Client facturé de la ligne",
  frequency: "Périodicité",
  firstBilling: "Première facturation",
  lineVat: "TVA de la ligne (%)",
  lineDelay: "Délai de la ligne (j)",
  category: "Catégorie de revenu",
  dealStatus: "Deal status",
  lineStatus: "Statut de la ligne",
  notes: "Notes",
};

const SYNONYMS: Record<ColumnKey, string[]> = {
  endCustomer: ["client final", "end customer", "client", "customer"],
  endShortCode: ["code court trigramme", "code court", "trigramme", "short code", "customer short code"],
  endGroup: ["groupe", "group"],
  endCountry: ["pays du client final", "pays", "country"],
  endStatus: ["statut du client final", "statut", "status"],
  endAliases: ["alias du client final", "alias", "autres noms", "other names"],
  billable: ["client facture", "billable customer", "client facturation"],
  legalName: ["denomination legale", "legal name", "pennylane legal entity", "raison sociale"],
  pennylaneId: ["id pennylane", "pennylane id", "pennylane"],
  billableCountry: ["pays du client facture", "billable country"],
  billableVat: ["tva du client facture", "tva", "taux de tva", "vat", "vat rate"],
  billableRegime: ["regime de tva", "regime tva", "vat regime"],
  billableDelay: ["delai de paiement j", "delai de paiement", "payment delay", "payment terms days"],
  billableAliases: ["alias du client facture", "billable aliases"],
  kind: ["type", "type de ligne", "kind"],
  longCode: ["code long", "long code", "code de facturation", "code"],
  projectCode: ["code projet", "project code", "code projet de base"],
  projectName: ["projet", "nom du projet", "project", "project name"],
  product: ["produit", "product", "sous categorie", "revenue sub category"],
  lineBillable: ["client facture de la ligne", "line billable"],
  frequency: ["periodicite", "frequency", "billing mode", "frequence"],
  firstBilling: [
    "premiere facturation",
    "premiere facturation prevue",
    "date de premiere facturation",
    "first billing date",
    "first billing",
    "date d ancrage",
  ],
  lineVat: ["tva de la ligne", "line vat"],
  lineDelay: ["delai de la ligne j", "delai de la ligne", "line delay"],
  category: ["categorie de revenu", "categorie", "revenue category"],
  dealStatus: ["deal status", "statut deal"],
  lineStatus: ["statut de la ligne", "statut ligne", "line status"],
  notes: ["notes", "note", "commentaire", "commentaires", "comments"],
};

const END_STATUS: Record<string, EndCustomerStatus> = {
  actif: "active",
  active: "active",
  inactif: "inactive",
  inactive: "inactive",
  prospect: "prospect",
};
const FREQ: Record<string, BillingFrequency> = {
  mensuel: "Monthly",
  mensuelle: "Monthly",
  monthly: "Monthly",
  trimestriel: "Quarterly",
  trimestrielle: "Quarterly",
  quarterly: "Quarterly",
  semestriel: "Semi-annual",
  semestrielle: "Semi-annual",
  "semi annual": "Semi-annual",
  semiannual: "Semi-annual",
  annuel: "Annual",
  annuelle: "Annual",
  annual: "Annual",
  yearly: "Annual",
};
const KIND: Record<string, LineKind> = {
  mrr: "mrr",
  su: "mrr",
  licence: "mrr",
  licensing: "mrr",
  ps: "ps",
  service: "ps",
  services: "ps",
  "professional services": "ps",
};
const LINE_STATUS: Record<string, LineStatus> = {
  active: "active",
  actif: "active",
  ended: "ended",
  terminee: "ended",
  termine: "ended",
};
const REGIME: Record<string, VatRegime> = {
  standard: "standard",
  normal: "standard",
  export: "export",
  intracom: "intra_eu",
  "intra eu": "intra_eu",
  "intra ue": "intra_eu",
  autoliquidation: "reverse_charge",
  "reverse charge": "reverse_charge",
  exonere: "exempt",
  exempt: "exempt",
};

export type ParsedSheet = {
  seed: ReferentialSeed;
  problems: ImportProblem[];
  /** Lignes de données lues dans le classeur. */
  rows: number;
  /** Colonnes reconnues. */
  recognized: string[];
};

type Cell = string | number | boolean | Date | null | undefined;

const text = (value: Cell): string | null => {
  if (value === null || value === undefined) return null;
  const out = String(value).trim();
  return out === "" ? null : out;
};

/** Associe chaque colonne de la première ligne non vide à une clé connue. */
export function mapHeaders(header: Cell[]): Map<ColumnKey, number> {
  const out = new Map<ColumnKey, number>();
  header.forEach((cell, index) => {
    const key = norm(cell);
    if (key === "") return;
    for (const column of COLUMNS) {
      if (!out.has(column) && SYNONYMS[column].includes(key)) {
        out.set(column, index);
        break;
      }
    }
  });
  return out;
}

const splitAliases = (value: string | null): string[] =>
  (value ?? "")
    .split(/[;|]/)
    .map((a) => a.trim())
    .filter(Boolean);

export function parseFlatRows(rows: Cell[][]): ParsedSheet {
  const problems: ImportProblem[] = [];
  const headerIndex = rows.findIndex((row) => {
    const map = mapHeaders(row);
    return map.has("endCustomer") || map.has("billable");
  });
  if (headerIndex < 0) {
    return {
      seed: { endCustomers: [], billables: [], lines: [] },
      problems: [
        {
          row: 1,
          message: "Colonne « Client final » ou « Client facturé » introuvable dans la première ligne.",
        },
      ],
      rows: 0,
      recognized: [],
    };
  }
  const columns = mapHeaders(rows[headerIndex]);
  const get = (row: Cell[], key: ColumnKey): string | null =>
    columns.has(key) ? text(row[columns.get(key) as number]) : null;
  const ends = new Map<string, SeedEnd>();
  const bills = new Map<string, SeedBillable>();
  const lines: SeedLine[] = [];
  let count = 0;

  const endOf = (name: string): SeedEnd => {
    const key = norm(name);
    let entry = ends.get(key);
    if (!entry) {
      entry = { name, aliases: [] };
      ends.set(key, entry);
    }
    return entry;
  };
  const billOf = (name: string): SeedBillable => {
    const key = norm(name);
    let entry = bills.get(key);
    if (!entry) {
      entry = { name, aliases: [] };
      bills.set(key, entry);
    }
    return entry;
  };

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    const line = i + 1;
    const endName = get(row, "endCustomer");
    const billName = get(row, "billable");
    if (!endName && !billName) {
      if (row.some((cell) => text(cell) !== null))
        problems.push({ row: line, message: "Ligne ignorée : ni client final ni client facturé." });
      continue;
    }
    count++;
    const fail = (message: string) => problems.push({ row: line, message });

    if (billName) {
      const b = billOf(billName);
      b.legalName ??= get(row, "legalName");
      b.pennylaneCustomerId ??= get(row, "pennylaneId");
      b.country ??= get(row, "billableCountry");
      const vat = get(row, "billableVat");
      if (vat) {
        const parsed = parseVatRate(vat);
        if (parsed === null) fail(`TVA du client facturé illisible « ${vat} » (attendu : 20, 20 % ou 0,2).`);
        else b.vatRate ??= parsed;
      }
      const regime = get(row, "billableRegime");
      if (regime) {
        const parsed =
          REGIME[norm(regime)] ??
          ((VAT_REGIMES as readonly string[]).includes(regime) ? (regime as VatRegime) : undefined);
        if (parsed) b.vatRegime ??= parsed;
        else fail(`Régime de TVA inconnu « ${regime} ».`);
      }
      const delay = get(row, "billableDelay");
      if (delay) {
        const days = Number(delay.replace(",", "."));
        if (Number.isInteger(days) && days >= 0 && days <= 730) b.paymentDelayDays ??= days;
        else fail(`Délai de paiement illisible « ${delay} » (nombre de jours entier).`);
      }
      for (const alias of splitAliases(get(row, "billableAliases")))
        if (norm(alias) !== norm(b.name) && !b.aliases.some((a) => norm(a.alias) === norm(alias)))
          b.aliases.push({ alias, source: "excel" });
      // Un client facturé seul (sans client final) : sa colonne « Notes » est la sienne (comme à l'export).
      if (!endName) b.notes ??= get(row, "notes");
    }

    if (!endName) continue;
    const e = endOf(endName);
    e.shortCode ??= get(row, "endShortCode");
    e.groupName ??= get(row, "endGroup");
    e.country ??= get(row, "endCountry");
    if (billName) e.billable ??= billName;
    const status = get(row, "endStatus");
    if (status) {
      const parsed = END_STATUS[norm(status)];
      if (parsed) e.status ??= parsed;
      else fail(`Statut du client final inconnu « ${status} » (actif, inactif ou prospect).`);
    }
    for (const alias of splitAliases(get(row, "endAliases")))
      if (norm(alias) !== norm(e.name) && !e.aliases.some((a) => norm(a.alias) === norm(alias)))
        e.aliases.push({ alias, source: "excel" });

    const longCode = get(row, "longCode");
    if (!longCode) {
      // Un client final seul (sans ligne) : sa colonne « Notes » est la sienne (comme à l'export).
      e.notes ??= get(row, "notes");
      continue;
    }
    const kindText = get(row, "kind");
    const kind = kindText ? KIND[norm(kindText)] : (kindOfCode(longCode) ?? "mrr");
    if (!kind) {
      fail(`Type de ligne inconnu « ${kindText} » (MRR ou PS).`);
      continue;
    }
    const freqText = get(row, "frequency");
    const frequency = freqText ? (FREQ[norm(freqText)] ?? null) : null;
    if (freqText && !frequency) fail(`Périodicité inconnue « ${freqText} ».`);
    let firstBillingDate: string | null = null;
    const rawDate = columns.has("firstBilling") ? row[columns.get("firstBilling") as number] : null;
    if (text(rawDate) !== null) {
      try {
        firstBillingDate = toIsoDate(rawDate);
      } catch {
        fail(`Date de première facturation illisible « ${text(rawDate)} ».`);
      }
    }
    const lineVatText = get(row, "lineVat");
    const lineVat = lineVatText ? parseVatRate(lineVatText) : null;
    if (lineVatText && lineVat === null) fail(`TVA de la ligne illisible « ${lineVatText} ».`);
    const delayText = get(row, "lineDelay");
    const lineDelay = delayText ? Number(delayText.replace(",", ".")) : null;
    if (delayText && !(Number.isInteger(lineDelay) && (lineDelay as number) >= 0))
      fail(`Délai de la ligne illisible « ${delayText} ».`);
    const statusText = get(row, "lineStatus");
    const lineStatus = statusText ? LINE_STATUS[norm(statusText)] : "active";
    if (!lineStatus) fail(`Statut de ligne inconnu « ${statusText} » (active ou terminée).`);
    lines.push({
      endCustomer: endName,
      billable: get(row, "lineBillable"),
      kind,
      longCode,
      projectCode: get(row, "projectCode"),
      projectName: get(row, "projectName"),
      product: get(row, "product") ?? "",
      frequency,
      firstBillingDate,
      firstBillingSource: firstBillingDate ? "manual" : null,
      vatRate: lineVat,
      paymentDelayDays: delayText && Number.isInteger(lineDelay) ? lineDelay : null,
      revenueCategory: get(row, "category"),
      dealStatus: get(row, "dealStatus"),
      status: lineStatus ?? "active",
      notes: get(row, "notes"),
    });
  }
  return {
    seed: { endCustomers: [...ends.values()], billables: [...bills.values()], lines },
    problems,
    rows: count,
    recognized: [...columns.keys()].map((key) => COLUMN_HEADERS[key]),
  };
}

type Row = string | number | null;

/** Lignes du classeur d'export / modèle : en-têtes, puis une ligne par ligne de facturation (ou par client sans ligne). */
export function referentialToRows(
  rows: ReferentialRows,
  lineRows: LineRow[] = [],
  options: { onlyHeader?: boolean } = {},
): Row[][] {
  const header: Row[] = COLUMNS.map((c) => COLUMN_HEADERS[c]);
  if (options.onlyHeader) return [header];
  const billById = new Map<string, BillRecord>(rows.billables.map((b) => [b.id, b]));
  const pct = (ratio: string | null): number | null => {
    const value = vatPercent(parseVatRate(ratio));
    return value === null ? null : Number(value);
  };
  const out: Row[][] = [header];
  const usedBills = new Set<string>();
  const linesOf = new Map<string, LineRow[]>();
  for (const l of lineRows) linesOf.set(l.endCustomerId, [...(linesOf.get(l.endCustomerId) ?? []), l]);

  const billPart = (b: BillRecord | undefined): Partial<Record<ColumnKey, Row>> =>
    b
      ? {
          billable: b.name,
          legalName: b.legalName,
          pennylaneId: b.pennylaneId,
          billableCountry: b.country,
          billableVat: pct(b.vatRate),
          billableRegime: b.vatRegime,
          billableDelay: b.delay,
          billableAliases: b.aliases.map((a) => a.alias).join("; ") || null,
        }
      : {};

  for (const end of rows.ends) {
    const main = end.billableId ? billById.get(end.billableId) : undefined;
    if (main) usedBills.add(main.id);
    const own = linesOf.get(end.id) ?? [];
    const base: Partial<Record<ColumnKey, Row>> = {
      endCustomer: end.name,
      endShortCode: end.shortCode,
      endGroup: end.groupName,
      endCountry: end.country,
      endStatus: end.status,
      ...billPart(main),
    };
    const items: (LineRow | null)[] = own.length > 0 ? own : [null];
    items.forEach((l, index) => {
      const values: Partial<Record<ColumnKey, Row>> = {
        ...base,
        // Les alias ne sont écrits que sur la première ligne du client.
        endAliases: index === 0 ? end.aliases.map((a) => a.alias).join("; ") || null : null,
        ...(index > 0 ? { billableAliases: null } : {}),
      };
      if (l) {
        if (l.billableCustomerId) usedBills.add(l.billableCustomerId);
        Object.assign(values, {
          kind: l.kind.toUpperCase(),
          longCode: l.longCode,
          projectCode: l.projectCode,
          projectName: l.projectName,
          product: l.product || null,
          lineBillable: l.billableCustomerId ? (billById.get(l.billableCustomerId)?.name ?? null) : null,
          frequency: l.frequency,
          firstBilling: l.firstBillingDate,
          lineVat: pct(l.vatRate),
          lineDelay: l.paymentDelayDays,
          category: l.revenueCategory,
          dealStatus: l.dealStatus,
          lineStatus: l.status,
          notes: l.notes,
        });
      } else values.notes = end.notes;
      out.push(COLUMNS.map((column) => values[column] ?? null));
    });
  }
  // Clients facturés sans client final : une ligne chacun.
  for (const b of rows.billables) {
    if (usedBills.has(b.id)) continue;
    const values: Partial<Record<ColumnKey, Row>> = { ...billPart(b), notes: b.notes };
    out.push(COLUMNS.map((column) => values[column] ?? null));
  }
  return out;
}
