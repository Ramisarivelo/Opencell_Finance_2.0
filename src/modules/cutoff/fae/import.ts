import type { CellRaw, WorkbookData } from "../core/detection";
import { rawText } from "../core/import-helpers";
import { parseLooseDate } from "../core/parsing";
import type { Row } from "../core/types";
import { FAE_COLUMNS, FAE_REQUIRED_COLUMNS } from "./schema";

/**
 * Import contrôlé d'une saisie FAE (`cutoff/importer.py`) : la feuille FAE
 * est détectée (nom puis contenu), l'en-tête est la première ligne contenant
 * les colonnes obligatoires (synonymes acceptés), la lecture s'arrête à la
 * ligne TOTAL. Les colonnes inconnues deviennent des colonnes personnalisées.
 */

export class FaeImportError extends Error {}

function headerKey(value: unknown): string {
  return String(value ?? "")
    .replace(/ /g, " ")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replaceAll("º", "°");
}

const ALIASES: Record<string, string> = {
  client: "Client",
  customer: "Client",
  "libellé facture": "Libellé facture",
  "libelle facture": "Libellé facture",
  "invoice label": "Libellé facture",
  "montant ht": "Montant HT",
  "amount ex vat": "Montant HT",
  ht: "Montant HT",
  "code analytique": "Code analytique",
  "code analytic": "Code analytique",
  "analytic code": "Code analytique",
  "tva %": "TVA %",
  "tva%": "TVA %",
  "vat %": "TVA %",
  tva: "TVA",
  vat: "TVA",
  ttc: "TTC",
  "amount inc vat": "TTC",
  "n° compte": "N° compte",
  "n° de compte": "N° compte",
  "numero de compte": "N° compte",
  "numéro de compte": "N° compte",
  account: "N° compte",
  "date début": "Date début",
  "date debut": "Date début",
  "start date": "Date début",
  "date fin": "Date fin",
  "end date": "Date fin",
  "date facturation anticipée": "Date facturation anticipée",
  "date facturation anticipee": "Date facturation anticipée",
  "invoice date": "Date facturation anticipée",
  "date de facturation": "Date facturation anticipée",
  raisons: "Raisons",
  reason: "Raisons",
  actions: "Actions",
  action: "Actions",
};

function canonical(value: unknown): string {
  return ALIASES[headerKey(value)] ?? String(value ?? "").trim();
}

function findHeader(values: CellRaw[][]): { index: number; headers: string[] } {
  const required = new Set(FAE_REQUIRED_COLUMNS.map(headerKey));
  for (let index = 0; index < values.length; index++) {
    const headers = values[index].map(canonical);
    const keys = new Set(headers.map(headerKey));
    if ([...required].every((key) => keys.has(key))) return { index, headers };
  }
  throw new FaeImportError(
    "En-tête FAE introuvable : colonnes Client, Libellé facture, Montant HT et N° compte requises. Le code analytique est facultatif.",
  );
}

export type FaeImportInfo = {
  sourceName: string;
  sourceSheet: string;
  headerRow: number;
  sourceRows: number;
  customColumns: string[];
};

function selectSheet(workbook: WorkbookData, sheetName?: string): { values: CellRaw[][]; name: string } {
  const sheets = workbook.sheets;
  if (!sheets.length)
    throw new FaeImportError(`Le classeur ${workbook.sourceName} ne contient aucune feuille.`);
  if (sheetName) {
    const sheet = sheets.find((item) => item.name === sheetName);
    if (!sheet)
      throw new FaeImportError(`Feuille FAE introuvable dans ${workbook.sourceName} : ${sheetName}.`);
    return { values: sheet.values, name: sheet.name };
  }
  if (sheets.length === 1 && sheets[0].name === "CSV") return { values: sheets[0].values, name: "CSV" };
  // Priorité aux feuilles nommées FAE, puis analyse de toutes les autres.
  const preferred = sheets.filter((sheet) => ["fae", "fae input"].includes(headerKey(sheet.name).trimEnd()));
  for (const sheet of sheets) {
    if (headerKey(sheet.name).includes("fae") && !preferred.includes(sheet)) preferred.push(sheet);
  }
  const candidates = [...preferred, ...sheets.filter((sheet) => !preferred.includes(sheet))];
  for (const sheet of candidates) {
    try {
      findHeader(sheet.values);
      return { values: sheet.values, name: sheet.name };
    } catch {
      // Feuille suivante.
    }
  }
  throw new FaeImportError(
    `Aucun tableau FAE détecté dans ${workbook.sourceName} : les feuilles ont été analysées, mais aucune ne contient les colonnes obligatoires.`,
  );
}

const TEXT_COLUMNS = new Set([
  "Client",
  "Libellé facture",
  "Code analytique",
  "N° compte",
  "Raisons",
  "Actions",
]);
const DATE_COLUMNS = new Set(["Date début", "Date fin", "Date facturation anticipée"]);

function textValue(value: CellRaw): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return rawText(value);
  const text = String(value).trim();
  return text === "" ? null : text;
}

function dateValue(value: CellRaw): string | null {
  // `pd.to_datetime(errors="coerce", dayfirst=True)` : une date illisible devient vide.
  try {
    return parseLooseDate(value instanceof Date || typeof value === "number" ? value : textValue(value));
  } catch {
    return null;
  }
}

/** `load_fae_upload` : lignes FAE normalisées et informations d'import. */
export function loadFaeWorkbook(
  workbook: WorkbookData,
  sheetName?: string,
): { rows: Row[]; info: FaeImportInfo } {
  const { values, name } = selectSheet(workbook, sheetName);
  const { index, headers } = findHeader(values);
  const named = headers.filter(Boolean);
  const duplicated = [...new Set(named.filter((header, i) => named.indexOf(header) !== i))].sort();
  if (duplicated.length) throw new FaeImportError(`Colonnes FAE dupliquées : ${duplicated.join(", ")}.`);
  const clientIndex = headers.findIndex((header) => headerKey(header) === "client");
  const data: CellRaw[][] = [];
  for (const row of values.slice(index + 1)) {
    const client = row[clientIndex];
    if (client !== null && client !== undefined && String(client).trim().toLowerCase().startsWith("total"))
      break;
    data.push(row);
  }
  const missing = FAE_REQUIRED_COLUMNS.filter((column) => !headers.includes(column));
  if (missing.length) throw new FaeImportError(`Colonnes obligatoires absentes : ${missing.join(", ")}.`);
  const standard = new Set<string>(FAE_COLUMNS);
  const custom = named.filter((header) => !standard.has(header));
  const rows: Row[] = [];
  for (const raw of data) {
    const row: Row = {};
    headers.forEach((header, column) => {
      if (!header) return;
      const value = raw[column] ?? null;
      if (TEXT_COLUMNS.has(header)) row[header] = textValue(value);
      else if (DATE_COLUMNS.has(header)) row[header] = dateValue(value);
      else row[header] = rawText(value);
    });
    // `dropna(how="all")` : une ligne entièrement vide est ignorée.
    if (Object.values(row).every((value) => value === null || String(value).trim() === "")) continue;
    for (const column of FAE_COLUMNS) if (!(column in row)) row[column] = null;
    rows.push(row);
  }
  return {
    rows,
    info: {
      sourceName: workbook.sourceName,
      sourceSheet: name,
      headerRow: index + 1,
      sourceRows: rows.length,
      customColumns: custom,
    },
  };
}

/** `explain_import_error` : message actionnable pour l'interface. */
export function explainFaeImportError(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  let solution = "Corrigez le fichier selon le modèle FAE, puis réessayez l'import.";
  if (reason.includes("Format non pris en charge")) {
    solution = "Utilisez un fichier .xlsx, .xlsm ou .csv contenant la saisie FAE.";
  } else if (reason.includes("Aucun tableau FAE détecté") || reason.includes("En-tête FAE introuvable")) {
    solution =
      "Vérifiez qu'une feuille contient les colonnes Client, Libellé facture, Montant HT et N° compte, avec une ligne d'en-tête.";
  } else if (reason.includes("Colonnes FAE dupliquées")) {
    solution =
      "Renommez ou supprimez les colonnes en double dans la ligne d'en-tête, puis réimportez le fichier.";
  } else if (reason.includes("Feuille FAE introuvable")) {
    solution =
      "Sélectionnez une feuille existante contenant le tableau FAE, ou laissez la détection automatique analyser le classeur.";
  } else if (reason.includes("fichier Excel") || reason.includes("fichier CSV")) {
    solution =
      "Fermez le fichier dans Excel, vérifiez qu'il est lisible, puis réessayez avec une copie .xlsx ou .csv.";
  }
  return `Import impossible. Raison : ${reason} Solution : ${solution}`;
}
