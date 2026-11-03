import { type IsoDate, toIsoDate } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";

/**
 * Lecture du classeur de référentiel clients / projets (« Customer_full.xlsx ») : dimensions maintenues
 * dans Excel, déjà arbitrées. Calcul pur (les feuilles sont lues dans le navigateur).
 *
 * - `Dim_Customer` : un client FINAL par ligne (code court, groupe, pays, actif, client facturé principal,
 *   autres noms) ;
 * - `Dim_Customer_Full` et `Prospects` : un PROJET par ligne (code de base, codes de facture SU / PS, nom,
 *   dates, client facturé) ;
 * - `Dim_Billable` : un client FACTURÉ par ligne, déjà rapproché de Pennylane (identifiant, dénomination légale) ;
 * - `billable_customer` : clients Pennylane (identifiant, conditions de paiement, pays).
 *
 * Aucune TVA ni périodicité n'y figure : elles viennent de Fact_Revenue. Les valeurs de formules sont lues
 * dans leur dernier résultat calculé. L'historique de 238 000 lignes (`Revenue_database`) n'est pas lu :
 * la base de la construction est le Fact_Revenue actuel.
 */

type Cell = string | number | boolean | Date | null | undefined;
export type Sheets = Record<string, Cell[][]>;
export type ImportProblem = { row: number; message: string };

export type DimensionEnd = {
  name: string;
  shortCode: string | null;
  groupName: string | null;
  country: string | null;
  /** Oui / non du classeur ; `null` = non renseigné. */
  active: boolean | null;
  mainBillable: string | null;
  /** Autres orthographes du client final (noms saisis à tort dans Fact_Revenue). */
  otherNames: string[];
};

export type DimensionProject = {
  endCustomer: string;
  /** Code de base (IDF-FR-XXX). */
  baseCode: string;
  /** Code de facture MRR (SUIDF-FR-XXX) et PS (PSIDF-FR-XXX). */
  suCode: string | null;
  psCode: string | null;
  name: string | null;
  shortCode: string | null;
  start: IsoDate | null;
  end: IsoDate | null;
  active: boolean | null;
  prospect: boolean;
  mainBillable: string | null;
};

export type DimensionBillable = {
  name: string;
  legalName: string | null;
  pennylaneId: string | null;
  city: string | null;
  country: string | null;
};

export type PennylaneCustomer = {
  id: string;
  name: string;
  paymentDays: number | null;
  city: string | null;
  country: string | null;
};

export type DimensionData = {
  endCustomers: DimensionEnd[];
  projects: DimensionProject[];
  billables: DimensionBillable[];
  pennylane: PennylaneCustomer[];
};

export const EMPTY_DIMENSION: DimensionData = {
  endCustomers: [],
  projects: [],
  billables: [],
  pennylane: [],
};

const SHEETS = {
  customer: "Dim_Customer",
  project: "Dim_Customer_Full",
  prospects: "Prospects",
  billable: "Dim_Billable",
  pennylane: "billable_customer",
} as const;

/** Le classeur est-il au format « référentiel clients et projets » ? */
export function isDimensionWorkbook(sheetNames: string[]): boolean {
  const names = new Set(sheetNames.map((n) => n.trim().toLowerCase()));
  return [SHEETS.customer, SHEETS.project, SHEETS.billable].some((name) => names.has(name.toLowerCase()));
}

/** Noms de feuilles à lire (pour ne pas charger les 238 000 lignes de l'historique). */
export const DIMENSION_SHEET_NAMES: string[] = Object.values(SHEETS);

type Row = Record<string, Cell>;

function table(rows: Cell[][] | undefined): { rows: Row[]; first: number } {
  if (!rows || rows.length === 0) return { rows: [], first: 2 };
  const header = rows[0].map((h) =>
    String(h ?? "")
      .trim()
      .toLowerCase(),
  );
  return {
    first: 2,
    rows: rows.slice(1).map((cells) => {
      const row: Row = {};
      header.forEach((h, i) => {
        if (h !== "" && !(h in row)) row[h] = cells[i];
      });
      return row;
    }),
  };
}

function sheet(sheets: Sheets, name: string): Cell[][] | undefined {
  const key = Object.keys(sheets).find((n) => n.trim().toLowerCase() === name.toLowerCase());
  return key ? sheets[key] : undefined;
}

const text = (value: Cell): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isNaN(value)) return null;
  const out = String(value).trim();
  return out === "" ? null : out;
};

const COUNTRIES: Record<string, string> = {
  france: "FR",
  portugal: "PT",
  brazil: "BR",
  "united states": "US",
  usa: "US",
  ireland: "IE",
  "new zealand": "NZ",
  spain: "ES",
  switzerland: "CH",
  belgium: "BE",
  czech: "CZ",
  "czech republic": "CZ",
  "united kingdom": "GB",
  uk: "GB",
  nigeria: "NG",
  canada: "CA",
  germany: "DE",
  italy: "IT",
  netherlands: "NL",
  luxembourg: "LU",
  tunisia: "TN",
  morocco: "MA",
  madagascar: "MG",
  croatia: "HR",
};

/** Code pays ISO à deux lettres si le nom est connu ; texte d'origine sinon ; rien si plusieurs pays. */
export function countryCode(value: Cell): string | null {
  const raw = text(value);
  if (raw === null) return null;
  if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
  if (raw.includes("/") || raw.includes(",") || raw.includes(";")) return null;
  return COUNTRIES[raw.toLowerCase()] ?? raw;
}

/** « 30_days » → 30 ; « custom » et le reste → inconnu. */
export function paymentDays(value: Cell): number | null {
  const match = /^(\d{1,3})_?days?$/i.exec(text(value) ?? "");
  return match ? Number(match[1]) : null;
}

const yes = (value: Cell) =>
  ["y", "yes", "oui", "true", "1"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );
const no = (value: Cell) =>
  ["n", "no", "non", "false", "0"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );
const flag = (value: Cell): boolean | null => (yes(value) ? true : no(value) ? false : null);

function date(value: Cell): IsoDate | null {
  try {
    return toIsoDate(value);
  } catch {
    return null;
  }
}

/** « Iliade (2056) ; Autre (12) » → [« Iliade », « Autre »] : le nombre entre parenthèses est un volume de lignes. */
export function splitNames(value: Cell): string[] {
  const out: string[] = [];
  for (const part of (text(value) ?? "").split(/[;|]/)) {
    const name = part.replace(/\s*\(\d+\)\s*$/, "").trim();
    if (name && !out.some((o) => norm(o) === norm(name))) out.push(name);
  }
  return out;
}

export function parseCustomerDimension(sheets: Sheets): {
  data: DimensionData;
  problems: ImportProblem[];
  /** Feuilles reconnues et lues. */
  recognized: string[];
} {
  const problems: ImportProblem[] = [];
  const ends = new Map<string, DimensionEnd>();
  const endOf = (name: string): DimensionEnd => {
    const key = norm(name);
    let entry = ends.get(key);
    if (!entry) {
      entry = {
        name: name.trim(),
        shortCode: null,
        groupName: null,
        country: null,
        active: null,
        mainBillable: null,
        otherNames: [],
      };
      ends.set(key, entry);
    }
    return entry;
  };
  const mergeEnd = (
    entry: DimensionEnd,
    row: Row,
    fields: { short: string; country: string; active: string },
  ) => {
    entry.shortCode ??= text(row[fields.short]);
    entry.groupName ??= text(row.group);
    entry.country ??= countryCode(row[fields.country]);
    entry.active ??= flag(row[fields.active]);
    entry.mainBillable ??= text(row["main billable customer"]);
    for (const name of splitNames(row["other names (billing / sources)"]))
      if (norm(name) !== norm(entry.name) && !entry.otherNames.some((o) => norm(o) === norm(name)))
        entry.otherNames.push(name);
  };

  // 1. Clients finaux.
  for (const row of table(sheet(sheets, SHEETS.customer)).rows) {
    const name = text(row["end customer"]);
    if (name) mergeEnd(endOf(name), row, { short: "short code", country: "country", active: "active" });
  }

  // 2. Projets (et clients finaux absents de la première feuille), puis prospects.
  const projects: DimensionProject[] = [];
  const seen = new Set<string>();
  const addProject = (row: Row, prospect: boolean, line: number, fields: { short: string }) => {
    const name = text(row["end customer"]);
    const base = text(row["long code"]);
    if (!name || !base) {
      if (name || base)
        problems.push({ row: line, message: "Projet ignoré : client final ou code projet manquant." });
      return;
    }
    if (seen.has(norm(base))) return;
    seen.add(norm(base));
    const entry = endOf(name);
    mergeEnd(entry, row, { short: fields.short, country: "customer country", active: "customer active" });
    if (!entry.country) entry.country = countryCode(row.country);
    projects.push({
      endCustomer: entry.name,
      baseCode: base,
      suCode: text(row["su code (invoice)"]),
      psCode: text(row["ps code (invoice)"]),
      name: text(row.project),
      shortCode: text(row[fields.short]),
      start: date(row["start date"]),
      end: date(row["end date"]),
      active: flag(row["project active"]),
      prospect,
      mainBillable: text(row["main billable customer"]),
    });
  };
  for (const [i, row] of table(sheet(sheets, SHEETS.project)).rows.entries())
    addProject(row, yes(row["is prospect"]), i + 2, { short: "customer short code" });
  for (const [i, row] of table(sheet(sheets, SHEETS.prospects)).rows.entries())
    addProject(row, true, i + 2, { short: "code prefix" });

  // 3. Clients facturés (rapprochés de Pennylane) et clients Pennylane.
  const billables: DimensionBillable[] = [];
  for (const row of table(sheet(sheets, SHEETS.billable)).rows) {
    const name = text(row["billable customer"]);
    if (!name) continue;
    const id = text(row["pennylane id"]);
    billables.push({
      name,
      legalName: text(row["pennylane legal entity"]),
      pennylaneId: id === null ? null : id.replace(/\.0+$/, ""),
      city: text(row.city),
      country: countryCode(row.country),
    });
  }
  const pennylane: PennylaneCustomer[] = [];
  for (const [i, row] of table(sheet(sheets, SHEETS.pennylane)).rows.entries()) {
    const name = text(row.name) ?? text(row.name2);
    if (!name) continue;
    const id = row.id === null || row.id === undefined ? null : String(row.id).replace(/\.0+$/, "");
    if (!id) {
      problems.push({ row: i + 2, message: `Client Pennylane « ${name} » sans identifiant : ignoré.` });
      continue;
    }
    pennylane.push({
      id,
      name,
      paymentDays: paymentDays(row.payment_conditions),
      city: text(row["billing_address.city"]),
      country: countryCode(row["billing_address.country_alpha2"]),
    });
  }

  return {
    data: { endCustomers: [...ends.values()], projects, billables, pennylane },
    problems,
    recognized: Object.values(SHEETS).filter((name) => sheet(sheets, name) !== undefined),
  };
}
