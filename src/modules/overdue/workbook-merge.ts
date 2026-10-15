import { DOMParser, type Document, type Element, onErrorStopParsing, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";
import { addDays, fromEpochDay, type IsoDate, isIsoDate } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { EXPECTED } from "./edits";
import { businessDate } from "./rules";
import type { OverdueLine, PublicationCounts, PublicationPreviewRow } from "./types";

/**
 * Modification ciblée du XML Excel (port de `overdue_cloud_workbook.py`) :
 * seule la feuille `overdue_invoices` (et sa table) est réécrite, les autres
 * parties du classeur restent identiques octet pour octet. Toutes les lignes
 * sont comparées avant toute écriture ; un conflit bloque le lot.
 */

export const FIELDS = [
  "Invoice ID",
  "Invoice Line ID",
  "Amount Incl VAT",
  "Base Amount Ex VAT",
  "Invoice date",
  "Due date",
  "Billable customer",
  EXPECTED,
] as const;
type Field = (typeof FIELDS)[number];
const KEYS = FIELDS.slice(0, 2) as Field[];
const DATE_FIELDS = new Set<Field>(["Invoice date", "Due date", EXPECTED]);
const AMOUNT_FIELDS = new Set<Field>(["Amount Incl VAT", "Base Amount Ex VAT"]);
const MAX_EXCEL_ROWS = 1_048_576;

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

/** Valeur typée d'une cellule, comme la lit openpyxl (`data_only=False`). */
export type CellValue =
  | { kind: "string"; text: string }
  | { kind: "number"; text: string }
  | { kind: "date"; iso: IsoDate }
  | { kind: "bool"; value: boolean }
  | { kind: "error"; text: string }
  | null;

type Cell = { value: CellValue; formula: boolean };

// ---------------------------------------------------------------- XML utilitaires

function parseXml(text: string): Document {
  return new DOMParser({ onError: onErrorStopParsing, locator: false }).parseFromString(text, "text/xml");
}

function serialize(doc: Document): string {
  return new XMLSerializer().serializeToString(doc);
}

function children(parent: Element, localName: string, ns = NS): Element[] {
  const out: Element[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    const element = node as Element;
    if (node.nodeType === 1 && element.localName === localName && element.namespaceURI === ns)
      out.push(element);
  }
  return out;
}

function descendants(parent: Document | Element, localName: string, ns = NS): Element[] {
  return Array.from(parent.getElementsByTagNameNS(ns, localName)) as Element[];
}

function textOf(element: Element | undefined): string {
  return element?.textContent ?? "";
}

/** Texte d'une chaîne partagée ou en ligne (`<t>` directs et des `<r>`, sans phonétique). */
function richText(element: Element): string {
  const direct = children(element, "t");
  if (direct.length) return direct.map(textOf).join("");
  return children(element, "r")
    .map((run) => children(run, "t").map(textOf).join(""))
    .join("");
}

export function columnIndex(letters: string): number {
  let index = 0;
  for (const char of letters.toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index;
}

export function columnLetter(index: number): string {
  let out = "";
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

function parseCoordinate(ref: string): { col: number; row: number } {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref);
  if (!match) throw new Error("Feuille sans coordonnées de cellules : classeur non pris en charge.");
  return { col: columnIndex(match[1]), row: Number(match[2]) };
}

function rangeBounds(ref: string): [number, number, number, number] {
  const [start, end = start] = ref.split(":");
  const a = parseCoordinate(start);
  const b = parseCoordinate(end);
  return [a.col, a.row, b.col, b.row];
}

/** Port de `openpyxl.styles.numbers.is_date_format`. */
export function isDateFormat(format: string | undefined): boolean {
  if (!format) return false;
  const first = format.split(";")[0];
  const stripped = first.replace(/".*?"|\[(?!hh?\]|h\]|mm?\]|ss?\])[^\]]*\]/g, "");
  return /(?<![_\\])[dmhysDMHYS]/.test(stripped);
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** Nombre au format `str()` de Python (entier ou flottant). */
function pythonNumber(text: string): string {
  const trimmed = text.trim();
  if (/^[+-]?\d+$/.test(trimmed)) return BigInt(trimmed).toString();
  const value = Number(trimmed);
  if (Number.isInteger(value) && Math.abs(value) < 1e16) return `${value}.0`;
  return String(value);
}

// ---------------------------------------------------------------- Lecture

type Workbook = {
  zip: JSZip;
  sheetPart: string;
  sheetName: string;
  sharedStrings: string[];
  dateStyles: Set<number>;
  date1904: boolean;
};

async function readPart(zip: JSZip, name: string): Promise<string | null> {
  const file = zip.file(name);
  return file ? file.async("string") : null;
}

function resolveTarget(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== "." && segment !== "") parts.push(segment);
  }
  return parts.join("/");
}

function relsPath(part: string): string {
  const index = part.lastIndexOf("/");
  return `${part.slice(0, index)}/_rels/${part.slice(index + 1)}.rels`;
}

async function relationships(
  zip: JSZip,
  part: string,
): Promise<{ id: string; type: string; target: string }[]> {
  const xml = await readPart(zip, relsPath(part));
  if (!xml) return [];
  return descendants(parseXml(xml), "Relationship", PKG_REL_NS).map((rel) => ({
    id: rel.getAttribute("Id") ?? "",
    type: rel.getAttribute("Type") ?? "",
    target: resolveTarget(part, rel.getAttribute("Target") ?? ""),
  }));
}

async function openWorkbook(content: Uint8Array, sheetName: string): Promise<Workbook> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(content);
  } catch {
    throw new Error("Classeur Revenue illisible : fichier Excel attendu.");
  }
  const bookXml = await readPart(zip, "xl/workbook.xml");
  if (!bookXml) throw new Error("Classeur Revenue illisible : fichier Excel attendu.");
  const book = parseXml(bookXml);
  const sheets = descendants(book, "sheet");
  const matched = sheets.filter(
    (s) => (s.getAttribute("name") ?? "").toLowerCase() === sheetName.toLowerCase(),
  );
  if (matched.length !== 1) throw new Error(`Feuille absente ou ambiguë : ${sheetName}`);
  const sheet = matched[0];
  const relId = sheet.getAttributeNS(REL_NS, "id") ?? sheet.getAttribute("r:id");
  const rel = (await relationships(zip, "xl/workbook.xml")).find((r) => r.id === relId);
  if (!rel || !zip.file(rel.target)) throw new Error(`Feuille absente ou ambiguë : ${sheetName}`);
  const pr = descendants(book, "workbookPr")[0];
  const date1904 = ["1", "true"].includes(pr?.getAttribute("date1904") ?? "");

  const sharedStrings: string[] = [];
  const sstXml = await readPart(zip, "xl/sharedStrings.xml");
  if (sstXml) for (const si of descendants(parseXml(sstXml), "si")) sharedStrings.push(richText(si));

  const dateStyles = new Set<number>();
  const stylesXml = await readPart(zip, "xl/styles.xml");
  if (stylesXml) {
    const styles = parseXml(stylesXml);
    const custom = new Map<number, string>();
    for (const fmt of descendants(styles, "numFmt")) {
      custom.set(Number(fmt.getAttribute("numFmtId")), fmt.getAttribute("formatCode") ?? "");
    }
    const cellXfs = descendants(styles, "cellXfs")[0];
    if (cellXfs) {
      children(cellXfs, "xf").forEach((xf, index) => {
        const id = Number(xf.getAttribute("numFmtId") ?? 0);
        if (BUILTIN_DATE_FORMATS.has(id) || isDateFormat(custom.get(id))) dateStyles.add(index);
      });
    }
  }
  return {
    zip,
    sheetPart: rel.target,
    sheetName: sheet.getAttribute("name") ?? sheetName,
    sharedStrings,
    dateStyles,
    date1904,
  };
}

function serialToDate(serial: number, date1904: boolean): IsoDate {
  const whole = Math.floor(serial);
  if (date1904) return fromEpochDay(whole - 24_107);
  // Calendrier 1900 : le 29/02/1900 fictif décale les numéros < 61.
  return whole < 61 ? addDays("1899-12-31", whole) : fromEpochDay(whole - 25_569);
}

function readCell(element: Element, book: Workbook): Cell {
  const type = element.getAttribute("t") || "n";
  const formula = children(element, "f").length > 0;
  const v = children(element, "v")[0];
  let value: CellValue = null;
  if (type === "inlineStr") {
    const inline = children(element, "is")[0];
    value = inline ? { kind: "string", text: richText(inline) } : null;
  } else if (v !== undefined) {
    const raw = textOf(v);
    if (type === "s") value = { kind: "string", text: book.sharedStrings[Number(raw)] ?? "" };
    else if (type === "str") value = { kind: "string", text: raw };
    else if (type === "b") value = { kind: "bool", value: raw.trim() !== "0" };
    else if (type === "e") value = { kind: "error", text: raw };
    else if (type === "d") {
      const iso = raw.trim().slice(0, 10);
      value = isIsoDate(iso) ? { kind: "date", iso } : { kind: "string", text: raw };
    } else if (raw.trim() !== "") {
      const style = Number(element.getAttribute("s") ?? 0);
      value = book.dateStyles.has(style)
        ? { kind: "date", iso: serialToDate(Number(raw), book.date1904) }
        : { kind: "number", text: raw.trim() };
    }
  }
  return { value, formula };
}

type Sheet = {
  doc: Document;
  sheetData: Element;
  rows: Map<number, Element>;
  cells: Map<string, Cell>;
  maxRow: number;
  maxColumn: number;
};

function readSheet(xml: string, book: Workbook): Sheet {
  const doc = parseXml(xml);
  const sheetData = descendants(doc, "sheetData")[0];
  if (!sheetData) throw new Error("Feuille Revenue illisible.");
  const rows = new Map<number, Element>();
  const cells = new Map<string, Cell>();
  let maxRow = 0;
  let maxColumn = 0;
  for (const row of children(sheetData, "row")) {
    const r = Number(row.getAttribute("r"));
    if (!Number.isInteger(r) || r < 1) {
      throw new Error("Feuille sans coordonnées de cellules : classeur non pris en charge.");
    }
    rows.set(r, row);
    for (const element of children(row, "c")) {
      const { col, row: rowNo } = parseCoordinate(element.getAttribute("r") ?? "");
      cells.set(`${col}:${rowNo}`, readCell(element, book));
      maxRow = Math.max(maxRow, rowNo);
      maxColumn = Math.max(maxColumn, col);
    }
  }
  return { doc, sheetData, rows, cells, maxRow, maxColumn };
}

/** Lecture simple d'une feuille (contrôles et tests). */
export async function readWorksheet(content: Uint8Array, sheetName: string) {
  const book = await openWorkbook(content, sheetName);
  const sheet = readSheet((await readPart(book.zip, book.sheetPart)) as string, book);
  return {
    maxRow: sheet.maxRow,
    maxColumn: sheet.maxColumn,
    cell(ref: string): CellValue {
      const { col, row } = parseCoordinate(ref);
      return sheet.cells.get(`${col}:${row}`)?.value ?? null;
    },
    async tables(): Promise<{ name: string; ref: string }[]> {
      const out: { name: string; ref: string }[] = [];
      for (const rel of await relationships(book.zip, book.sheetPart)) {
        if (!rel.type.endsWith("/table")) continue;
        const root = parseXml((await readPart(book.zip, rel.target)) as string).documentElement as Element;
        out.push({ name: root.getAttribute("name") ?? "", ref: root.getAttribute("ref") ?? "" });
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- Comparaison

function displayValue(value: CellValue): string {
  if (value === null) return "None";
  switch (value.kind) {
    case "string":
      return value.text;
    case "number":
      return pythonNumber(value.text);
    case "date":
      return `${value.iso} 00:00:00`;
    case "bool":
      return value.value ? "True" : "False";
    case "error":
      return value.text;
  }
}

const DATE_FORMATS: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, (m) => `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`],
  [/^(\d{4})-(\d{2})-(\d{2}) \d{2}:\d{2}:\d{2}$/, (m) => `${m[1]}-${m[2]}-${m[3]}`],
];

/** Valeur canonique d'une colonne (port de `canonical`) : `null` si vide. */
export function canonical(column: Field, value: CellValue | string | null | undefined): string | null {
  const cell: CellValue =
    typeof value === "string" ? { kind: "string", text: value } : value === undefined ? null : value;
  if (cell === null || displayValue(cell).trim() === "") return null;
  if (DATE_FIELDS.has(column)) {
    let parsed: string | null = cell.kind === "date" ? cell.iso : null;
    if (cell.kind === "string") {
      parsed = businessDate(cell.text);
      const text = cell.text.trim();
      for (const [pattern, build] of DATE_FORMATS) {
        if (parsed !== null) break;
        const match = pattern.exec(text);
        if (match && isIsoDate(build(match))) parsed = build(match);
      }
    }
    if (parsed === null) throw new Error(`Date invalide dans Revenue : ${column}`);
    return parsed;
  }
  if (AMOUNT_FIELDS.has(column)) {
    const text = displayValue(cell).replace(/[\s ]/g, "").replace(",", ".");
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text))
      throw new Error(`Montant invalide : ${column}`);
    const decimal = new D(text);
    return decimal.isZero() ? "0" : decimal.toFixed();
  }
  if (column === "Invoice Line ID" && cell.kind === "number") {
    const number = new D(cell.text);
    if (!number.isInteger()) throw new Error("Identifiant ligne non entier.");
    return number.toFixed(0);
  }
  return displayValue(cell).trim();
}

function incomingValue(row: OverdueLine, field: Field): string {
  switch (field) {
    case "Invoice ID":
      return row.invoiceNumber;
    case "Invoice Line ID":
      return row.lineId;
    case "Amount Incl VAT":
      return row.amountInclVat;
    case "Base Amount Ex VAT":
      return row.baseAmountExVat;
    case "Invoice date":
      return row.invoiceDate;
    case "Due date":
      return row.dueDate;
    case "Billable customer":
      return row.customer;
    case EXPECTED:
      return row.expectedDate;
  }
}

type Values = Record<Field, string | null>;

function headerRow(sheet: Sheet): { headers: Record<Field, number>; row: number } {
  const aliases = new Map<string, Field>(FIELDS.map((name) => [name.toLowerCase(), name]));
  aliases.set("amount inc vat", "Amount Incl VAT");
  for (let row = 1; row <= Math.min(sheet.maxRow, 20); row++) {
    const candidate: Partial<Record<Field, number>> = {};
    for (let col = 1; col <= sheet.maxColumn; col++) {
      const cell = sheet.cells.get(`${col}:${row}`);
      const key = aliases.get(
        displayValue(cell?.value ?? null)
          .trim()
          .toLowerCase(),
      );
      if (!key) continue;
      if (key in candidate) throw new Error("En-têtes de colonnes ambigus dans Revenue.");
      candidate[key] = col;
    }
    if (FIELDS.every((field) => field in candidate))
      return { headers: candidate as Record<Field, number>, row };
  }
  throw new Error(`Colonnes attendues absentes dans overdue_invoices : ${FIELDS.join(", ")}`);
}

export type WorkbookPlan = {
  content: Uint8Array;
  counts: PublicationCounts;
  preview: PublicationPreviewRow[];
};

/**
 * Compare la grille avec la feuille et renvoie le classeur modifié (ou le
 * contenu d'origine si rien ne change). Ajoute les lignes absentes et met à
 * jour la seule date attendue des lignes existantes.
 */
export async function prepareWorkbook(
  content: Uint8Array,
  incoming: OverdueLine[],
  sheetName = "overdue_invoices",
): Promise<WorkbookPlan> {
  const book = await openWorkbook(content, sheetName);
  const sheet = readSheet((await readPart(book.zip, book.sheetPart)) as string, book);
  const { headers, row: header } = headerRow(sheet);

  const previous = new Map<string, { row: number; values: Values }>();
  let lastRow = header;
  for (let row = header + 1; row <= sheet.maxRow; row++) {
    const cells = FIELDS.map((field) => sheet.cells.get(`${headers[field]}:${row}`));
    if (cells.every((cell) => !cell || (cell.value === null && !cell.formula))) continue;
    if (cells.some((cell) => cell?.formula)) {
      throw new Error("Formule dans les colonnes de saisie : comparaison non fiable.");
    }
    const values = Object.fromEntries(
      FIELDS.map((field, index) => [field, canonical(field, cells[index]?.value ?? null)]),
    ) as Values;
    const keyParts = KEYS.map((field) => values[field]);
    const key = JSON.stringify(keyParts);
    if (keyParts.includes(null) || previous.has(key))
      throw new Error("Clés absentes ou dupliquées dans Revenue.");
    previous.set(key, { row, values });
    lastRow = row;
  }

  const changes: { row: number; field: Field; value: string | null }[] = [];
  const preview: PublicationPreviewRow[] = [];
  const seen = new Set<string>();
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  let nextRow = Math.max(sheet.maxRow, lastRow) + 1;
  for (const line of incoming) {
    const values = Object.fromEntries(
      FIELDS.map((field) => [field, canonical(field, incomingValue(line, field))]),
    ) as Values;
    const keyParts = KEYS.map((field) => values[field]);
    const key = JSON.stringify(keyParts);
    if (keyParts.includes(null) || seen.has(key) || values[EXPECTED] === null) {
      throw new Error("Clé ou date attendue invalide/dupliquée.");
    }
    seen.add(key);
    const existing = previous.get(key);
    if (existing) {
      const conflict = FIELDS.slice(0, -1).filter((field) => existing.values[field] !== values[field]);
      if (conflict.length)
        throw new Error(`Conflit pour ${keyParts[0]} / ${keyParts[1]} : ${conflict.join(", ")}`);
      if (existing.values[EXPECTED] === values[EXPECTED]) {
        unchanged += 1;
        continue;
      }
      changes.push({ row: existing.row, field: EXPECTED, value: values[EXPECTED] });
      updated += 1;
      preview.push({
        invoiceNumber: String(keyParts[0]),
        lineId: String(keyParts[1]),
        action: "Mise à jour",
        oldDate: existing.values[EXPECTED],
        newDate: values[EXPECTED] as IsoDate,
      });
    } else {
      if (nextRow > MAX_EXCEL_ROWS) throw new Error("Limite de lignes Excel dépassée.");
      for (const field of FIELDS) changes.push({ row: nextRow, field, value: values[field] });
      preview.push({
        invoiceNumber: String(keyParts[0]),
        lineId: String(keyParts[1]),
        action: "Ajout",
        oldDate: null,
        newDate: values[EXPECTED] as IsoDate,
      });
      nextRow += 1;
      added += 1;
    }
  }
  const counts = { added_rows: added, updated_rows: updated, unchanged_rows: unchanged };
  if (changes.length === 0) return { content, counts, preview };

  // Les tables doivent pouvoir s'étendre sans déplacer une ligne de totaux.
  const headerCols = Object.values(headers);
  const tables: { part: string; doc: Document; bounds: [number, number, number, number] }[] = [];
  for (const rel of await relationships(book.zip, book.sheetPart)) {
    if (!rel.type.endsWith("/table")) continue;
    const xml = await readPart(book.zip, rel.target);
    if (!xml) continue;
    const doc = parseXml(xml);
    const root = doc.documentElement as Element;
    const bounds = rangeBounds(root.getAttribute("ref") ?? "");
    if (
      bounds[1] === header &&
      bounds[0] <= Math.min(...headerCols) &&
      bounds[2] >= Math.max(...headerCols)
    ) {
      const totals = Number(root.getAttribute("totalsRowCount") ?? 0);
      const shown = ["1", "true"].includes(root.getAttribute("totalsRowShown") ?? "");
      if (totals || shown) throw new Error("Table avec totaux : ajout automatique non pris en charge.");
      tables.push({ part: rel.target, doc, bounds });
    }
  }

  const { doc, sheetData, rows } = sheet;
  const root = doc.documentElement as Element;
  const prefix = root.prefix ? `${root.prefix}:` : "";
  const create = (name: string) => doc.createElementNS(NS, `${prefix}${name}`);
  for (const change of changes) {
    let rowNode = rows.get(change.row);
    if (!rowNode) {
      rowNode = create("row");
      rowNode.setAttribute("r", String(change.row));
      // Les lignes restent triées, même après une ligne vide mise en forme.
      const after = children(sheetData, "row").find((n) => Number(n.getAttribute("r")) > change.row) ?? null;
      sheetData.insertBefore(rowNode, after);
      rows.set(change.row, rowNode);
    }
    const column = headers[change.field];
    const coordinate = `${columnLetter(column)}${change.row}`;
    let cell = children(rowNode, "c").find((n) => n.getAttribute("r") === coordinate);
    if (!cell) {
      cell = create("c");
      cell.setAttribute("r", coordinate);
      const after =
        children(rowNode, "c").find((n) => parseCoordinate(n.getAttribute("r") ?? "").col > column) ?? null;
      rowNode.insertBefore(cell, after);
    }
    while (cell.firstChild) cell.removeChild(cell.firstChild);
    if (change.value !== null && DATE_FIELDS.has(change.field)) {
      // Type date natif du XML Excel.
      cell.setAttribute("t", "d");
      cell.appendChild(create("v")).appendChild(doc.createTextNode(change.value));
    } else if (change.value !== null && AMOUNT_FIELDS.has(change.field)) {
      cell.setAttribute("t", "n");
      cell.appendChild(create("v")).appendChild(doc.createTextNode(change.value));
    } else {
      cell.setAttribute("t", "inlineStr");
      const inline = cell.appendChild(create("is"));
      inline.appendChild(create("t")).appendChild(doc.createTextNode(change.value ?? ""));
    }
  }
  const bottom = Math.max(sheet.maxRow, nextRow - 1);
  const dimension = descendants(doc, "dimension")[0];
  if (dimension) dimension.setAttribute("ref", `A1:${columnLetter(sheet.maxColumn)}${bottom}`);
  book.zip.file(book.sheetPart, serialize(doc));
  if (added) {
    for (const table of tables) {
      const ref = `${columnLetter(table.bounds[0])}${table.bounds[1]}:${columnLetter(table.bounds[2])}${bottom}`;
      const tableRoot = table.doc.documentElement as Element;
      tableRoot.setAttribute("ref", ref);
      for (const filter of descendants(table.doc, "autoFilter")) filter.setAttribute("ref", ref);
      book.zip.file(table.part, serialize(table.doc));
    }
  }
  const output = await book.zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return { content: output, counts, preview };
}
