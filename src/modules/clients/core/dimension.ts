import { type IsoDate, todayParis, toIsoDate } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import type { ImportProblem, ParsedSheet } from "./excel";
import type { SeedCustomer, SeedLine } from "./seed";

/**
 * Lecture du classeur de référentiel clients / projets (« Customer_full.xlsx ») : dimensions
 * Power BI maintenues dans Excel. Calcul pur (les feuilles sont lues dans le navigateur).
 *
 * - `Dim_Customer` : un client final par ligne (code court, groupe, pays, actif, client facturé principal) ;
 * - `Dim_Customer_Full` et `Prospects` : un projet par ligne (code long, nom, dates, client facturé) ;
 * - `billable_customer` : clients de Pennylane (identifiant, conditions de paiement, pays).
 *
 * Aucune TVA, périodicité ni date de première facturation n'y figure : elles viennent de l'amorçage
 * depuis Fact_Revenue et le MRR. Les valeurs de formules sont lues dans leur dernier résultat calculé.
 */

type Cell = string | number | boolean | Date | null | undefined;
export type Sheets = Record<string, Cell[][]>;

const SHEETS = {
  customer: "Dim_Customer",
  project: "Dim_Customer_Full",
  prospects: "Prospects",
  billable: "billable_customer",
} as const;

/** Le classeur est-il au format « référentiel clients / projets » ? */
export function isDimensionWorkbook(sheetNames: string[]): boolean {
  const names = new Set(sheetNames.map((n) => n.trim().toLowerCase()));
  return names.has(SHEETS.customer.toLowerCase()) || names.has(SHEETS.project.toLowerCase());
}

type Row = Record<string, Cell>;

function table(rows: Cell[][] | undefined): Row[] {
  if (!rows || rows.length === 0) return [];
  const header = rows[0].map((h) =>
    String(h ?? "")
      .trim()
      .toLowerCase(),
  );
  return rows.slice(1).map((cells) => {
    const row: Row = {};
    header.forEach((h, i) => {
      if (h !== "" && !(h in row)) row[h] = cells[i];
    });
    return row;
  });
}

function sheet(sheets: Sheets, name: string): Cell[][] | undefined {
  const key = Object.keys(sheets).find((n) => n.trim().toLowerCase() === name.toLowerCase());
  return key ? sheets[key] : undefined;
}

const text = (value: Cell): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isNaN(value)) return null;
  const out = String(value).trim();
  return out === "" || out === "0" ? null : out;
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

function date(value: Cell): IsoDate | null {
  try {
    return toIsoDate(value);
  } catch {
    return null;
  }
}

export function parseCustomerDimension(sheets: Sheets, today: IsoDate = todayParis()): ParsedSheet {
  const problems: ImportProblem[] = [];
  const customers = new Map<string, SeedCustomer>();
  const prospectOnly = new Map<string, boolean>();
  let rows = 0;

  const customer = (name: string): SeedCustomer => {
    const key = norm(name);
    let entry = customers.get(key);
    if (!entry) {
      entry = {
        name: name.trim(),
        billableName: null,
        vatRate: null,
        paymentDelayDays: null,
        aliases: [],
        lines: [],
      };
      customers.set(key, entry);
    }
    return entry;
  };
  const setBillable = (entry: SeedCustomer, billable: string | null) => {
    if (billable && norm(billable) !== norm(entry.name)) entry.billableName = entry.billableName ?? billable;
  };

  // 1. Clients finaux.
  for (const row of table(sheet(sheets, SHEETS.customer))) {
    const name = text(row["end customer"]);
    if (!name) continue;
    rows++;
    const entry = customer(name);
    entry.shortCode = entry.shortCode ?? text(row["short code"]);
    entry.groupName = entry.groupName ?? text(row.group);
    entry.country = entry.country ?? countryCode(row.country);
    if (!entry.status) entry.status = no(row.active) ? "inactive" : "active";
    setBillable(entry, text(row["main billable customer"]));
  }

  // 2. Projets (clients inconnus de la première feuille inclus) puis prospects.
  const seenCodes = new Set<string>();
  const addProject = (row: Row, prospect: boolean, line: number) => {
    const name = text(row["end customer"]);
    const code = text(row["long code"]);
    if (!name || !code) {
      if (name || code)
        problems.push({ row: line, message: "Projet ignoré : client ou code projet manquant." });
      return;
    }
    if (seenCodes.has(norm(code))) return;
    seenCodes.add(norm(code));
    rows++;
    const entry = customer(name);
    entry.shortCode = entry.shortCode ?? text(row["customer short code"]);
    entry.groupName = entry.groupName ?? text(row.group);
    entry.country = entry.country ?? countryCode(row["customer country"] ?? row.country);
    if (!entry.status) entry.status = no(row["customer active"]) ? "inactive" : "active";
    setBillable(entry, text(row["main billable customer"]));
    prospectOnly.set(norm(name), (prospectOnly.get(norm(name)) ?? true) && prospect);
    const end = date(row["end date"]);
    const ended = end !== null && end < today && !yes(row["project active"]);
    const seed: SeedLine = {
      kind: "mrr",
      projectCode: code,
      projectName: text(row.project),
      product: "",
      frequency: null,
      vatRate: null,
      firstBillingDate: null,
      paymentDelayDays: null,
      revenueCategory: null,
      dealStatus: null,
      status: ended ? "ended" : "active",
    };
    entry.lines.push(seed);
  };
  const projects = sheet(sheets, SHEETS.project);
  for (const [i, row] of table(projects).entries()) addProject(row, yes(row["is prospect"]), i + 2);
  for (const [i, row] of table(sheet(sheets, SHEETS.prospects)).entries()) addProject(row, true, i + 2);
  for (const [key, onlyProspects] of prospectOnly) {
    const entry = customers.get(key);
    if (entry && onlyProspects) entry.status = "prospect";
  }

  // 3. Clients de Pennylane : identifiant, délai de paiement, pays.
  let billables = 0;
  table(sheet(sheets, SHEETS.billable)).forEach((row, i) => {
    const name = text(row.name) ?? text(row.name2);
    if (!name) return;
    const id = row.id === null || row.id === undefined ? null : String(row.id).replace(/\.0+$/, "");
    if (!id) {
      problems.push({ row: i + 2, message: `Client Pennylane « ${name} » sans identifiant : ignoré.` });
      return;
    }
    billables++;
    const entry = customer(name);
    entry.pennylaneCustomerId = entry.pennylaneCustomerId ?? id;
    entry.paymentDelayDays = entry.paymentDelayDays ?? paymentDays(row.payment_conditions);
    entry.country = entry.country ?? countryCode(row["billing_address.country_alpha2"]);
    if (!entry.status) entry.status = "active";
  });

  return {
    batch: { source: "import", customers: [...customers.values()] },
    problems,
    rows: rows + billables,
    recognized: Object.values(SHEETS).filter((name) => sheet(sheets, name) !== undefined),
    format: "dimension",
  };
}
