import { cleanText, normalizeLabel, parseAmount, parseDate, parseInvoiceDate, parseVatRate } from "./parsing";
import { sequenceRatio } from "./sequence-matcher";

/**
 * Détection générique de tableaux dans un classeur (port de
 * `cutoff/detection.py`). Une `TableSpec` décrit les champs attendus ; le
 * moteur choisit la feuille, la ligne d'en-tête, la correspondance des
 * colonnes et lit les lignes jusqu'au total.
 */

export type FieldType = "texte" | "montant" | "date" | "date_ou_fnp" | "compte" | "code" | "taux";

export type FieldSpec = {
  key: string;
  libelle: string;
  synonymes?: string[];
  obligatoire?: boolean;
  type?: FieldType;
  role?: "donnee" | "controle";
};

export type TableSpec = {
  nom: string;
  champs: FieldSpec[];
  indicesNomFeuille?: string[];
  colonnesSignature?: string[];
  colonnesSignatureNegative?: string[];
  /** Lignes vides réservées franchissables avant la fin du tableau (0 = comportement PCA). */
  emptyGapLookahead?: number;
  strictResume?: boolean;
};

export type CellRaw = string | number | boolean | Date | null;

export type SheetData = {
  name: string;
  values: CellRaw[][];
  /** Formules par « ligne:colonne » (1-based). */
  formulas: Record<string, string>;
  hiddenRows: number[];
  hidden: boolean;
};

export type WorkbookData = { sheets: SheetData[]; sourceName: string };

export type ColumnMapping = {
  field: string;
  columnIndex: number;
  columnName: string;
  confidence: number;
  status: "vert" | "orange" | "rouge";
  labelQuality: number;
  contentQuality: number;
};

export type DetectedRow = Record<string, CellRaw> & {
  _source_row?: number;
  _hidden?: boolean;
};
export type DetectedRowMeta = { sourceRow: number; hidden: boolean; formulaFields: Record<string, string> };

export type DetectionStatus =
  | "pret"
  | "mapping_incomplet"
  | "a_confirmer"
  | "type_incompatible"
  | "type_incertain";

export type SheetCandidate = {
  sheet: string;
  score: number;
  reasons: { name: number; signatures: number; negative_signatures: number };
};

export type DetectionResult = {
  sheet: SheetData | null;
  sheetName: string | null;
  sheetCandidates: SheetCandidate[];
  headerRow: number | null;
  mapping: Record<string, ColumnMapping>;
  rows: Record<string, CellRaw>[];
  rowMeta: DetectedRowMeta[];
  ignoredRows: { line: number; reason: string }[];
  totalRow: number | null;
  totalValues: Record<string, CellRaw>;
  hiddenRows: number[];
  alerts: string[];
  status: DetectionStatus;
  sourceName: string;
  detectedType: string | null;
  typeConfidence: number;
  hardcodedCells: { line: number; column: number; field: string }[];
};

export class DetectionError extends Error {}

export function fieldLabels(field: FieldSpec): string[] {
  return [...new Set([field.libelle, ...(field.synonymes ?? [])])];
}

function labelScore(value: unknown, field: FieldSpec): number {
  const label = normalizeLabel(value);
  if (!label) return 0;
  const choices = fieldLabels(field).map(normalizeLabel);
  if (choices.includes(label)) return 1;
  if (choices.some((choice) => choice.includes(label) || label.includes(choice))) return 0.9;
  return Math.max(0, ...choices.map((choice) => sequenceRatio(label, choice)));
}

function contentScore(values: unknown[], field: FieldSpec): number {
  const sample = values.filter((value) => value !== null && value !== undefined && cleanText(value));
  if (!sample.length) return 0;
  let good = 0;
  for (const value of sample.slice(0, 50)) {
    const text = cleanText(value);
    try {
      switch (field.type ?? "texte") {
        case "montant":
          parseAmount(value);
          good += 1;
          break;
        case "date":
          parseDate(value);
          good += 1;
          break;
        case "date_ou_fnp": {
          const kind = parseInvoiceDate(value).kind;
          if (kind === "date" || kind === "fnp") good += 1;
          break;
        }
        case "compte":
          if (/^\d{3,6}(?:\.0+)?$/.test(text)) good += 1;
          break;
        case "code":
          if (/^[A-Za-z0-9-]{3,20}$/.test(text)) good += 1;
          break;
        case "taux":
          if (parseVatRate(value).kind === "taux") good += 1;
          break;
        default:
          good += 1;
      }
    } catch {
      // Valeur non conforme au type : non comptée.
    }
  }
  return good / Math.min(sample.length, 50);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function labelsOf(sheet: SheetData, rows = 50): Set<string> {
  const labels = new Set<string>();
  for (const row of sheet.values.slice(0, rows)) {
    for (const value of row) if (value !== null && value !== undefined) labels.add(normalizeLabel(value));
  }
  return labels;
}

/** Classe les feuilles candidates et explique le score obtenu. */
export function scoreSheets(workbook: WorkbookData, spec: TableSpec): SheetCandidate[] {
  const result: SheetCandidate[] = [];
  const signatures = spec.colonnesSignature ?? [];
  const negatives = spec.colonnesSignatureNegative ?? [];
  for (const sheet of workbook.sheets) {
    if (sheet.hidden) continue;
    const labels = labelsOf(sheet);
    const name = normalizeLabel(sheet.name);
    const nameScore = (spec.indicesNomFeuille ?? []).some((token) => name.includes(normalizeLabel(token)))
      ? 0.4
      : 0;
    const found = signatures.filter((token) => labels.has(normalizeLabel(token))).length;
    const negative = negatives.filter((token) => labels.has(normalizeLabel(token))).length;
    let score =
      nameScore + 0.3 * Math.min(found / Math.max(signatures.length, 1), 1) + 0.3 * (found >= 4 ? 1 : 0);
    score -= 0.35 * Math.min(negative / Math.max(negatives.length, 1), 1);
    result.push({
      sheet: sheet.name,
      score: round3(Math.max(score, 0)),
      reasons: { name: nameScore, signatures: found, negative_signatures: negative },
    });
  }
  // Tri stable décroissant, comme `sorted(..., reverse=True)`.
  return result
    .map((item, index) => ({ item, index }))
    .sort((a, b) => b.item.score - a.item.score || a.index - b.index)
    .map(({ item }) => item);
}

type HeaderMatch = { index: number; field: FieldSpec; score: number };

/** Meilleure ligne d'en-tête (1-based) et ses correspondances initiales. */
export function findHeaderRow(
  sheet: SheetData,
  spec: TableSpec,
  maxScan = 50,
): { headerRow: number; matches: HeaderMatch[] } {
  let best: { score: number; row: number; matches: HeaderMatch[] } | null = null;
  const mandatory = new Set(
    spec.champs
      .filter((field) => field.obligatoire && (field.type === "montant" || field.type === "date"))
      .map((field) => field.key),
  );
  sheet.values.slice(0, maxScan).forEach((values, offset) => {
    const rowNumber = offset + 1;
    const matches: HeaderMatch[] = [];
    values.forEach((value, index) => {
      let bestField: FieldSpec | null = null;
      let bestScore = 0;
      for (const field of spec.champs) {
        const score = labelScore(value, field);
        if (bestField === null || score > bestScore) {
          bestField = field;
          bestScore = score;
        }
      }
      if (bestField && bestScore >= 0.65 && !matches.some((item) => item.field.key === bestField?.key)) {
        matches.push({ index, field: bestField, score: bestScore });
      }
    });
    const found = new Set(matches.map((item) => item.field.key));
    const complete = [...mandatory].every((key) => found.has(key));
    const score = matches.length + (complete ? 3 : 0);
    if (
      matches.length >= 4 &&
      (best === null || score > best.score || (score === best.score && rowNumber < best.row))
    ) {
      best = { score, row: rowNumber, matches };
    }
  });
  if (best === null) throw new DetectionError(`En-tête ${spec.nom} introuvable.`);
  const found = best as { score: number; row: number; matches: HeaderMatch[] };
  return { headerRow: found.row, matches: found.matches };
}

export function mapColumns(
  sheet: SheetData,
  headerRow: number,
  matches: HeaderMatch[],
): Record<string, ColumnMapping> {
  const mapping: Record<string, ColumnMapping> = {};
  const headers = sheet.values[headerRow - 1] ?? [];
  for (const { index, field, score } of matches) {
    const content = contentScore(
      sheet.values.slice(headerRow).map((row) => row[index] ?? null),
      field,
    );
    const confidence = 0.6 * score + 0.4 * content;
    mapping[field.key] = {
      field: field.key,
      columnIndex: index,
      columnName: cleanText(headers[index]),
      confidence,
      status: confidence >= 0.8 ? "vert" : confidence >= 0.5 ? "orange" : "rouge",
      labelQuality: score,
      contentQuality: content,
    };
  }
  return mapping;
}

function rowHasText(row: CellRaw[] | undefined): boolean {
  return (row ?? []).some((value) => cleanText(value) !== "");
}

/** Lit les lignes de données jusqu'au total (ou à la fin du tableau). */
export function detectRows(
  sheet: SheetData,
  headerRow: number,
  mapping: Record<string, ColumnMapping>,
  spec: TableSpec,
  includeHidden = true,
): {
  rows: Record<string, CellRaw>[];
  rowMeta: DetectedRowMeta[];
  ignored: { line: number; reason: string }[];
  totalRow: number | null;
  totalValues: Record<string, CellRaw>;
} {
  const rows: Record<string, CellRaw>[] = [];
  const rowMeta: DetectedRowMeta[] = [];
  const ignored: { line: number; reason: string }[] = [];
  let totalRow: number | null = null;
  let totalValues: Record<string, CellRaw> = {};
  let blankStreak = 0;
  const hidden = new Set(sheet.hiddenRows);
  const data = sheet.values.slice(headerRow);
  for (let offset = 0; offset < data.length; offset++) {
    const values = data[offset];
    const sourceRow = headerRow + 1 + offset;
    const mapped: Record<string, CellRaw> = {};
    for (const [key, item] of Object.entries(mapping)) {
      mapped[key] = item.columnIndex < values.length ? (values[item.columnIndex] ?? null) : null;
    }
    const formulaFields: Record<string, string> = {};
    for (const [key, item] of Object.entries(mapping)) {
      const formula = sheet.formulas[`${sourceRow}:${item.columnIndex + 1}`];
      if (formula !== undefined) formulaFields[key] = formula;
    }
    const texts = Object.values(mapped).map(cleanText);
    if (!texts.some(Boolean)) {
      blankStreak += 1;
      const lookahead = Math.max(0, spec.emptyGapLookahead ?? 0);
      if (lookahead) {
        const future = sheet.values.slice(headerRow + offset + 1, headerRow + offset + 1 + lookahead);
        if (!future.some(rowHasText)) break;
      } else if (blankStreak >= 2) {
        break;
      }
      continue;
    }
    if (values.some((value) => cleanText(value).toLowerCase().startsWith("total"))) {
      totalRow = sourceRow;
      totalValues = mapped;
      break;
    }
    if (spec.strictResume) {
      const normalizedRow = new Set(values.filter((value) => cleanText(value)).map(normalizeLabel));
      const stopWords = ["controle", "extourne", "ecriture", "journal"];
      if ([...normalizedRow].some((text) => stopWords.some((word) => text.includes(word)))) break;
      const journalLabels = [
        "date",
        "code journal",
        "numero de compte",
        "libelle de piece",
        "libelle de ligne",
        "debit",
        "credit",
      ];
      if (journalLabels.filter((label) => normalizedRow.has(label)).length >= 3) break;
      if (blankStreak) {
        let readable = true;
        for (const field of spec.champs.filter((item) => item.obligatoire)) {
          const item = mapping[field.key];
          const raw =
            item !== undefined && item.columnIndex < values.length ? values[item.columnIndex] : null;
          try {
            if (field.type === "date") readable = readable && parseDate(raw) !== null;
            else if (field.type === "montant") readable = readable && parseAmount(raw) !== null;
            else if (field.type === "compte") readable = readable && /^\d{3,20}$/.test(cleanText(raw));
            else readable = readable && Boolean(cleanText(raw));
          } catch {
            readable = false;
          }
        }
        if (!readable) break;
      }
    }
    blankStreak = 0;
    if (values.map(cleanText).some((text) => text.toLowerCase().startsWith("total"))) {
      totalRow = sourceRow;
      totalValues = mapped;
      break;
    }
    if (hidden.has(sourceRow) && !includeHidden) {
      ignored.push({ line: sourceRow, reason: "ligne masquée" });
      continue;
    }
    if (!Object.values(mapped).some((value) => value !== null && cleanText(value))) {
      ignored.push({ line: sourceRow, reason: "ligne inexploitable" });
      continue;
    }
    rows.push(mapped);
    rowMeta.push({ sourceRow, hidden: hidden.has(sourceRow), formulaFields });
  }
  return { rows, rowMeta, ignored, totalRow, totalValues };
}

function columnLetter(index: number): string {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    label = String.fromCharCode(65 + rest) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

/** Identifie le type de feuille à partir du nom, du titre et du contenu. */
export function identifyType(sheet: SheetData, headerRow: number, spec: TableSpec): [string, number] {
  const name = normalizeLabel(sheet.name);
  const join = (rows: CellRaw[][]) =>
    rows
      .flat()
      .filter((value) => value !== null && value !== undefined)
      .map(normalizeLabel)
      .join(" ");
  const title = join(sheet.values.slice(0, headerRow));
  const below = join(sheet.values.slice(headerRow));
  const allText = `${name} ${title} ${below}`;
  const nameAndTitle = `${name} ${title}`;
  const trimmed = name.trimEnd();
  if (trimmed === "fae" || trimmed === "fae input" || allText.includes("date facturation anticipee")) {
    return ["fae", 0.98];
  }
  if (trimmed === "fnp" || /factures? non parvenues?|\bfnp\b/.test(nameAndTitle)) return ["fnp", 0.98];
  if (
    trimmed === "cca" ||
    /charges? constates?/.test(allText) ||
    (allText.includes("cca") && allText.includes("fournisseur"))
  ) {
    return ["cca", 0.98];
  }
  if (
    trimmed === "pca" ||
    trimmed === "pca projet" ||
    ["pca bilan", "prorata", "ca p l"].some((token) => allText.includes(token))
  ) {
    return ["pca", 0.98];
  }
  if (trimmed === "aae" || ["aae", "avoir", "avoirs a etablir"].some((token) => allText.includes(token))) {
    return ["aae", 0.98];
  }
  if (!["aae", "fae", "pca", "cca", "fnp"].includes(spec.nom.toLowerCase()))
    return [spec.nom.toLowerCase(), 0.5];
  return ["inconnu", 0.2];
}

function emptyResult(workbook: WorkbookData, candidates: SheetCandidate[], spec: TableSpec): DetectionResult {
  return {
    sheet: null,
    sheetName: null,
    sheetCandidates: candidates,
    headerRow: null,
    mapping: {},
    rows: [],
    rowMeta: [],
    ignoredRows: [],
    totalRow: null,
    totalValues: {},
    hiddenRows: [],
    alerts: [`Aucune feuille ${spec.nom} suffisamment identifiable.`],
    status: "a_confirmer",
    sourceName: workbook.sourceName,
    detectedType: "inconnu",
    typeConfidence: 0,
    hardcodedCells: [],
  };
}

export type DetectOptions = { sheetName?: string | null; minScore?: number; includeHidden?: boolean };

/** `detect` : feuille, en-tête, mapping, lignes, total et alertes. */
export function detectTable(
  workbook: WorkbookData,
  spec: TableSpec,
  options: DetectOptions = {},
): DetectionResult {
  const candidates = scoreSheets(workbook, spec);
  let selected: SheetData | null = null;
  if (options.sheetName) {
    selected = workbook.sheets.find((sheet) => sheet.name === options.sheetName) ?? null;
    if (selected === null) throw new DetectionError(`Feuille introuvable : ${options.sheetName}.`);
  } else if (!candidates.length || candidates[0].score < (options.minScore ?? 0.35)) {
    // Un CSV n'a pas de nom de feuille : un en-tête complet suffit à le retenir.
    for (const candidate of workbook.sheets) {
      if (candidate.hidden) continue;
      const labels = labelsOf(candidate);
      if (
        !["aae", "cca"].includes(spec.nom.toLowerCase()) &&
        (spec.colonnesSignatureNegative ?? []).some((token) => labels.has(normalizeLabel(token)))
      ) {
        continue;
      }
      try {
        findHeaderRow(candidate, spec);
        selected = candidate;
        break;
      } catch {
        // Feuille suivante.
      }
    }
    if (selected === null) return emptyResult(workbook, candidates, spec);
  } else {
    selected = workbook.sheets.find((sheet) => sheet.name === candidates[0].sheet) ?? null;
  }
  if (selected === null) return emptyResult(workbook, candidates, spec);
  return analyseSheet(workbook, selected, candidates, spec, options);
}

/** Analyse une feuille avec un mapping déjà connu (ou détecté). */
export function analyseSheet(
  workbook: WorkbookData,
  selected: SheetData,
  candidates: SheetCandidate[],
  spec: TableSpec,
  options: DetectOptions = {},
  forcedMapping?: Record<string, ColumnMapping>,
  forcedHeaderRow?: number,
): DetectionResult {
  let headerRow: number;
  let mapping: Record<string, ColumnMapping>;
  if (forcedMapping && forcedHeaderRow) {
    headerRow = forcedHeaderRow;
    mapping = forcedMapping;
  } else {
    const found = findHeaderRow(selected, spec);
    headerRow = found.headerRow;
    mapping = mapColumns(selected, headerRow, found.matches);
  }
  const missing = spec.champs
    .filter((field) => field.obligatoire && !(field.key in mapping))
    .map((f) => f.key);
  const alerts: string[] = [];
  for (const key of Object.keys(selected.formulas)) {
    const [row, column] = key.split(":").map(Number);
    if ((selected.values[row - 1]?.[column - 1] ?? null) === null) {
      alerts.push(`Valeur non calculée en ${selected.name}!${row}:${column}.`);
    }
  }
  const { rows, rowMeta, ignored, totalRow, totalValues } = detectRows(
    selected,
    headerRow,
    mapping,
    spec,
    options.includeHidden ?? true,
  );
  const mappedColumns = Object.values(mapping).map((item) => item.columnIndex);
  if (mappedColumns.length) {
    const left = Math.min(...mappedColumns);
    const right = Math.max(...mappedColumns);
    const end = totalRow ?? headerRow + 1 + rows.length;
    for (const column of [left - 1, right + 1]) {
      if (column < 0) continue;
      const cells: number[] = [];
      for (let rowNumber = headerRow + 1; rowNumber <= end; rowNumber++) {
        const row = selected.values[rowNumber - 1];
        if (row && column < row.length && cleanText(row[column])) cells.push(rowNumber);
      }
      if (cells.length) {
        const coords = cells
          .slice(0, 20)
          .map((rowNumber) => `${selected.name}!${columnLetter(column)}${rowNumber}`)
          .join(", ");
        alerts.push(`Cellules non vides hors tableau (colonne voisine) : ${coords}.`);
      }
    }
  }
  let [detectedType, typeConfidence] = identifyType(selected, headerRow, spec);
  if (detectedType === "inconnu") {
    const stem = normalizeLabel(workbook.sourceName.replace(/\.[^.]+$/, ""));
    for (const known of ["cca", "pca", "aae", "fae", "fnp"]) {
      if (stem.includes(known)) {
        detectedType = known;
        typeConfidence = 0.85;
        break;
      }
    }
  }
  const strictTypes = ["aae", "cca", "fnp"];
  const own = spec.nom.toLowerCase();
  const incompatible = strictTypes.includes(own) && detectedType !== own && detectedType !== "inconnu";
  let status: DetectionStatus = incompatible
    ? "type_incompatible"
    : missing.length
      ? "mapping_incomplet"
      : "pret";
  if (incompatible) {
    alerts.push(`La feuille est identifiée comme ${detectedType} ; import ${spec.nom} refusé.`);
  } else if (missing.length) {
    status = "mapping_incomplet";
  } else if (strictTypes.includes(own) && detectedType === "inconnu") {
    status = "type_incertain";
    alerts.push(`Type de feuille incertain : confirmez qu'il s'agit bien d'une feuille ${spec.nom}.`);
  }
  for (const [key, item] of Object.entries(mapping)) {
    const values = selected.values.slice(headerRow).map((row) => row[item.columnIndex] ?? null);
    if (!values.some((value) => cleanText(value))) {
      alerts.push(`Colonne présente mais vide : ${item.columnName} (${key}).`);
    }
  }
  if (missing.length) alerts.push(`Colonnes obligatoires absentes : ${missing.join(", ")}.`);
  const hardcodedCells: { line: number; column: number; field: string }[] = [];
  const dataEnd =
    totalRow !== null ? totalRow - 1 : Math.max(headerRow, ...rowMeta.map((meta) => meta.sourceRow));
  for (const [key, formula] of Object.entries(selected.formulas)) {
    void formula;
    const [rowNumber, columnNumber] = key.split(":").map(Number);
    if (rowNumber <= headerRow || rowNumber > dataEnd) continue;
    const field = Object.values(mapping).find((item) => item.columnIndex === columnNumber - 1);
    if (field)
      alerts.push(`Formule détectée en ${selected.name}!${rowNumber}:${columnNumber} (${field.field}).`);
  }
  const hidden = new Set(selected.hiddenRows);
  for (const field of spec.champs) {
    if (field.role !== "controle" || !(field.key in mapping)) continue;
    const column = mapping[field.key].columnIndex + 1;
    const dataRows: number[] = [];
    for (let r = headerRow + 1; r <= dataEnd; r++) {
      if (!hidden.has(r) && rowHasText(selected.values[r - 1])) dataRows.push(r);
    }
    const nonEmpty = dataRows.filter((r) => cleanText(selected.values[r - 1]?.[column - 1] ?? null));
    const formulaRows = nonEmpty.filter((r) => `${r}:${column}` in selected.formulas);
    if (nonEmpty.length && formulaRows.length / nonEmpty.length >= 0.8) {
      for (const r of nonEmpty) {
        if (!(`${r}:${column}` in selected.formulas)) {
          hardcodedCells.push({ line: r, column, field: field.key });
          alerts.push(`Valeur en dur dans la colonne calculée ${field.key}, ligne ${r}.`);
        }
      }
    }
  }
  return {
    sheet: selected,
    sheetName: selected.name,
    sheetCandidates: candidates,
    headerRow,
    mapping,
    rows,
    rowMeta,
    ignoredRows: ignored,
    totalRow,
    totalValues,
    hiddenRows: [...selected.hiddenRows].sort((a, b) => a - b),
    alerts,
    status,
    sourceName: workbook.sourceName,
    detectedType,
    typeConfidence,
    hardcodedCells,
  };
}

/**
 * Applique une correspondance choisie par l'utilisateur (nom d'en-tête par
 * champ) puis relit les lignes (`_mapping_from_choices`).
 */
export function remapDetection(
  workbook: WorkbookData,
  result: DetectionResult,
  spec: TableSpec,
  choices: Record<string, string>,
  includeHidden = true,
): DetectionResult {
  if (!result.sheet || !result.headerRow) return result;
  const headers = result.sheet.values[result.headerRow - 1] ?? [];
  const mapping: Record<string, ColumnMapping> = {};
  for (const field of spec.champs) {
    const selected = choices[field.key];
    if (!selected) continue;
    const index = headers.findIndex((value) => String(value ?? "") === selected);
    if (index < 0) continue;
    const quality = result.mapping[field.key]?.confidence ?? 0.6;
    mapping[field.key] = {
      field: field.key,
      columnIndex: index,
      columnName: selected,
      confidence: quality,
      status: quality >= 0.8 ? "vert" : quality >= 0.5 ? "orange" : "rouge",
      labelQuality: quality,
      contentQuality: 0,
    };
  }
  const indexes = Object.values(mapping).map((item) => item.columnIndex);
  if (new Set(indexes).size !== indexes.length) {
    throw new Error(`Une colonne du fichier ne peut correspondre à plusieurs champs ${spec.nom}.`);
  }
  const detected = analyseSheet(
    workbook,
    result.sheet,
    result.sheetCandidates,
    spec,
    { includeHidden },
    mapping,
    result.headerRow,
  );
  const required = spec.champs.filter((field) => field.obligatoire).every((field) => field.key in mapping);
  if (detected.status === "mapping_incomplet" || detected.status === "pret") {
    detected.status = required ? "pret" : "mapping_incomplet";
  }
  return detected;
}
