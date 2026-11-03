import { toIsoDate } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import type { SeedBatch, SeedCustomer, SeedLine } from "./seed";
import type { BillingFrequency, CustomerStatus, LineKind, LineStatus, VatRegime } from "./types";
import { parseVatRate } from "./vat";

/**
 * Lecture et écriture du classeur Excel de la base clients (calcul pur : le navigateur lit le
 * fichier, le serveur ne reçoit que des données structurées).
 *
 * Format « à plat » : une ligne = un client, et au besoin une ligne de facturation. Les lignes qui
 * portent le même client sont regroupées. Les en-têtes sont reconnus en français ou en anglais,
 * sans tenir compte de la casse ni des accents ; seule la colonne « Client » est obligatoire.
 */

export const COLUMNS = [
  "client",
  "billable",
  "status",
  "country",
  "shortCode",
  "group",
  "currency",
  "vat",
  "vatRegime",
  "paymentDelay",
  "pennylane",
  "aliases",
  "kind",
  "projectCode",
  "projectName",
  "product",
  "frequency",
  "lineVat",
  "firstBilling",
  "revenueCategory",
  "dealStatus",
  "lineStatus",
  "notes",
] as const;
export type ColumnKey = (typeof COLUMNS)[number];

/** En-têtes écrits à l'export (français) ; l'import accepte aussi les synonymes ci-dessous. */
export const COLUMN_HEADERS: Record<ColumnKey, string> = {
  client: "Client",
  billable: "Client facturé",
  status: "Statut",
  country: "Pays",
  shortCode: "Code court",
  group: "Groupe",
  currency: "Devise",
  vat: "TVA",
  vatRegime: "Régime de TVA",
  paymentDelay: "Délai de paiement (j)",
  pennylane: "ID Pennylane",
  aliases: "Alias",
  kind: "Type de ligne",
  projectCode: "Code projet",
  projectName: "Nom du projet",
  product: "Produit",
  frequency: "Périodicité",
  lineVat: "TVA de la ligne",
  firstBilling: "Première facturation",
  revenueCategory: "Catégorie de revenu",
  dealStatus: "Deal status",
  lineStatus: "Statut de la ligne",
  notes: "Notes",
};

const SYNONYMS: Record<ColumnKey, string[]> = {
  client: ["client", "customer", "end customer", "client final", "nom", "nom client", "raison sociale"],
  billable: ["client facture", "billable customer", "facture a", "entite facturee", "client facturation"],
  status: ["statut", "status", "etat"],
  country: ["pays", "country"],
  shortCode: ["code court", "short code", "customer short code", "trigramme"],
  group: ["groupe", "group"],
  currency: ["devise", "currency"],
  vat: ["tva", "taux de tva", "taux tva", "vat", "vat rate", "vat %"],
  vatRegime: ["regime de tva", "regime tva", "vat regime"],
  paymentDelay: [
    "delai de paiement j",
    "delai de paiement",
    "delai paiement",
    "payment delay",
    "payment terms days",
    "delai",
  ],
  pennylane: ["id pennylane", "pennylane id", "pennylane"],
  aliases: ["alias", "autres noms", "aliases", "noms alternatifs"],
  kind: ["type de ligne", "type", "kind", "nature"],
  projectCode: ["code projet", "long code", "project code", "code"],
  projectName: ["nom du projet", "nom projet", "project name", "projet", "project"],
  product: ["produit", "product", "sous categorie", "revenue sub category", "sous categorie de revenu"],
  frequency: ["periodicite", "frequency", "billing mode", "mode de facturation", "frequence"],
  lineVat: ["tva de la ligne", "tva ligne", "line vat"],
  firstBilling: [
    "premiere facturation",
    "date de premiere facturation",
    "premiere facturation prevue",
    "first billing date",
    "first billing",
    "date de debut",
    "start date",
    "date d ancrage",
  ],
  revenueCategory: ["categorie de revenu", "categorie", "revenue category"],
  dealStatus: ["deal status", "statut deal", "statut du deal"],
  lineStatus: ["statut de la ligne", "statut ligne", "line status"],
  notes: ["notes", "note", "commentaire", "commentaires", "comments"],
};

const STATUS: Record<string, CustomerStatus> = {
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
  biannual: "Semi-annual",
  annuel: "Annual",
  annuelle: "Annual",
  annual: "Annual",
  yearly: "Annual",
};
const KIND: Record<string, LineKind> = {
  mrr: "mrr",
  licence: "mrr",
  licences: "mrr",
  licensing: "mrr",
  license: "mrr",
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
  intra_eu: "intra_eu",
  "intra ue": "intra_eu",
  autoliquidation: "reverse_charge",
  "reverse charge": "reverse_charge",
  reverse_charge: "reverse_charge",
  exonere: "exempt",
  exempt: "exempt",
};

export type ImportProblem = { row: number; message: string };
export type ParsedSheet = {
  batch: SeedBatch;
  problems: ImportProblem[];
  rows: number;
  recognized: string[];
  format: "table" | "dimension";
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

export function parseCustomerRows(rows: Cell[][]): ParsedSheet {
  const problems: ImportProblem[] = [];
  const headerIndex = rows.findIndex((row) => mapHeaders(row).has("client"));
  if (headerIndex < 0) {
    return {
      batch: { source: "import", customers: [] },
      problems: [{ row: 1, message: "Colonne « Client » introuvable dans la première ligne du classeur." }],
      rows: 0,
      recognized: [],
      format: "table",
    };
  }
  const columns = mapHeaders(rows[headerIndex]);
  const get = (row: Cell[], key: ColumnKey): string | null =>
    columns.has(key) ? text(row[columns.get(key) as number]) : null;
  const customers = new Map<string, SeedCustomer>();
  let count = 0;

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    const line = i + 1;
    const name = get(row, "client");
    if (!name) {
      if (row.some((cell) => text(cell) !== null))
        problems.push({ row: line, message: "Ligne ignorée : le nom du client est vide." });
      continue;
    }
    count++;
    const fail = (message: string) => problems.push({ row: line, message });
    const key = norm(name);
    let customer = customers.get(key);
    if (!customer) {
      customer = { name, billableName: null, vatRate: null, paymentDelayDays: null, aliases: [], lines: [] };
      customers.set(key, customer);
    }

    const billable = get(row, "billable");
    if (billable && norm(billable) !== key) customer.billableName = customer.billableName ?? billable;
    const vat = get(row, "vat");
    if (vat) {
      const ratio = parseVatRate(vat);
      if (ratio === null) fail(`TVA illisible « ${vat} » (attendu : 20, 20 % ou 0,2).`);
      else customer.vatRate = customer.vatRate ?? ratio;
    }
    const status = get(row, "status");
    if (status) {
      const parsed = STATUS[norm(status)];
      if (parsed) customer.status = customer.status ?? parsed;
      else fail(`Statut inconnu « ${status} » (actif, inactif ou prospect).`);
    }
    const regime = get(row, "vatRegime");
    if (regime) {
      const parsed = REGIME[norm(regime)];
      if (parsed) customer.vatRegime = customer.vatRegime ?? parsed;
      else fail(`Régime de TVA inconnu « ${regime} ».`);
    }
    const delay = get(row, "paymentDelay");
    if (delay) {
      const days = Number(delay.replace(",", "."));
      if (Number.isInteger(days) && days >= 0 && days <= 730)
        customer.paymentDelayDays = customer.paymentDelayDays ?? days;
      else fail(`Délai de paiement illisible « ${delay} » (nombre de jours entier).`);
    }
    customer.country = customer.country ?? get(row, "country");
    customer.shortCode = customer.shortCode ?? get(row, "shortCode");
    customer.groupName = customer.groupName ?? get(row, "group");
    customer.currency = customer.currency ?? get(row, "currency")?.toUpperCase() ?? null;
    customer.pennylaneCustomerId = customer.pennylaneCustomerId ?? get(row, "pennylane");
    customer.notes =
      customer.notes ?? (get(row, "kind") || get(row, "projectCode") ? null : get(row, "notes"));
    for (const alias of (get(row, "aliases") ?? "").split(/[;|]/)) {
      const clean = alias.trim();
      if (clean && norm(clean) !== key && !customer.aliases.some((a) => norm(a) === norm(clean)))
        customer.aliases.push(clean);
    }

    const projectCode = get(row, "projectCode") ?? "";
    const product = get(row, "product") ?? "";
    const kindText = get(row, "kind");
    if (!projectCode && !product && !kindText) continue;
    const kind = kindText ? KIND[norm(kindText)] : "mrr";
    if (!kind) {
      fail(`Type de ligne inconnu « ${kindText} » (MRR ou PS).`);
      continue;
    }
    const freqText = get(row, "frequency");
    const frequency = freqText ? (FREQ[norm(freqText)] ?? null) : null;
    if (freqText && !frequency) fail(`Périodicité inconnue « ${freqText} ».`);
    let firstBillingDate: string | null = null;
    const rawDate = columns.has("firstBilling") ? row[columns.get("firstBilling") as number] : null;
    if (rawDate !== null && rawDate !== undefined && text(rawDate) !== null) {
      try {
        firstBillingDate = toIsoDate(rawDate);
      } catch {
        fail(`Date de première facturation illisible « ${text(rawDate)} ».`);
      }
    }
    const lineVatText = get(row, "lineVat");
    const lineVat = lineVatText ? parseVatRate(lineVatText) : null;
    if (lineVatText && lineVat === null) fail(`TVA de la ligne illisible « ${lineVatText} ».`);
    const lineStatusText = get(row, "lineStatus");
    const lineStatus = lineStatusText ? LINE_STATUS[norm(lineStatusText)] : "active";
    if (!lineStatus) fail(`Statut de ligne inconnu « ${lineStatusText} » (active ou terminée).`);
    const seedLine: SeedLine = {
      kind,
      projectCode,
      projectName: get(row, "projectName"),
      product,
      frequency,
      vatRate: lineVat,
      firstBillingDate,
      paymentDelayDays: null,
      revenueCategory: get(row, "revenueCategory"),
      dealStatus: get(row, "dealStatus"),
      status: lineStatus ?? "active",
      notes: get(row, "notes"),
    };
    customer.lines.push(seedLine);
  }
  return {
    batch: { source: "import", customers: [...customers.values()] },
    problems,
    rows: count,
    recognized: [...columns.keys()],
    format: "table",
  };
}

/** Lignes du classeur d'export / modèle : en-têtes, puis une ligne par ligne de facturation (ou par client sans ligne). */
export function customersToRows(
  customers: {
    name: string;
    billableCustomerName: string | null;
    status: string;
    country: string | null;
    shortCode: string | null;
    groupName: string | null;
    currency: string;
    vatRate: string | null;
    vatRegime: string | null;
    paymentDelayDays: number | null;
    pennylaneCustomerId: string | null;
    aliases: { alias: string }[];
    notes: string | null;
    lines: {
      kind: string;
      projectCode: string;
      projectName: string | null;
      product: string;
      frequency: string | null;
      vatRate: string | null;
      firstBillingDate: string | null;
      revenueCategory: string | null;
      dealStatus: string | null;
      status: string;
      notes: string | null;
    }[];
  }[],
): (string | number | null)[][] {
  const header = COLUMNS.map((c) => COLUMN_HEADERS[c]);
  const pct = (ratio: string | null) => {
    const ratioValue = parseVatRate(ratio);
    return ratioValue === null ? null : Number((Number(ratioValue) * 100).toFixed(4));
  };
  const rows: (string | number | null)[][] = [header];
  for (const c of customers) {
    const base = {
      client: c.name,
      billable: c.billableCustomerName,
      status: c.status,
      country: c.country,
      shortCode: c.shortCode,
      group: c.groupName,
      currency: c.currency,
      vat: pct(c.vatRate),
      vatRegime: c.vatRegime,
      paymentDelay: c.paymentDelayDays,
      pennylane: c.pennylaneCustomerId,
      aliases: c.aliases.map((a) => a.alias).join("; ") || null,
    };
    const lines = c.lines.length > 0 ? c.lines : [null];
    lines.forEach((l, index) => {
      const values: Record<ColumnKey, string | number | null> = {
        ...base,
        // Les alias et notes du client ne sont écrits que sur la première ligne.
        aliases: index === 0 ? base.aliases : null,
        kind: l ? l.kind.toUpperCase() : null,
        projectCode: l?.projectCode || null,
        projectName: l?.projectName ?? null,
        product: l?.product || null,
        frequency: l?.frequency ?? null,
        lineVat: l ? pct(l.vatRate) : null,
        firstBilling: l?.firstBillingDate ?? null,
        revenueCategory: l?.revenueCategory ?? null,
        dealStatus: l?.dealStatus ?? null,
        lineStatus: l?.status ?? null,
        notes: l ? l.notes : index === 0 ? c.notes : null,
      };
      rows.push(COLUMNS.map((column) => values[column]));
    });
  }
  return rows;
}
