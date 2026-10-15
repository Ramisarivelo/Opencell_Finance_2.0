"""Détection générique de tableaux dans des classeurs Excel et CSV.

Le détecteur ne contient aucune règle PCA spécifique : une ``TableSpec`` décrit
les champs et les signatures attendues. Il peut donc être réutilisé par AAE,
CCA et FAE.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from difflib import SequenceMatcher
from io import BytesIO
from pathlib import Path
import csv
import re
from typing import Any, Iterable

from openpyxl import load_workbook

from .parsing import clean_text, normalize_label


@dataclass(frozen=True)
class FieldSpec:
    key: str
    libelle: str
    synonymes: tuple[str, ...] = ()
    obligatoire: bool = False
    type: str = "texte"
    role: str = "donnee"

    @property
    def labels(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys((self.libelle, *self.synonymes)))


@dataclass(frozen=True)
class TableSpec:
    nom: str
    champs: tuple[FieldSpec, ...]
    indices_nom_feuille: tuple[str, ...] = ()
    colonnes_signature: tuple[str, ...] = ()
    colonnes_signature_negative: tuple[str, ...] = ()
    # Nombre de lignes vides réservées que le moteur peut franchir avant de
    # conclure à la fin du tableau. La valeur 0 conserve le comportement PCA.
    empty_gap_lookahead: int = 0
    strict_resume: bool = False


@dataclass
class SheetData:
    name: str
    values: list[list[Any]]
    formulas: dict[tuple[int, int], str] = field(default_factory=dict)
    hidden_rows: set[int] = field(default_factory=set)
    hidden: bool = False


@dataclass
class WorkbookData:
    sheets: list[SheetData]
    source_name: str

    def __iter__(self):
        return iter(self.sheets)

    def __getitem__(self, key: str | int) -> SheetData:
        if isinstance(key, int):
            return self.sheets[key]
        return next(sheet for sheet in self.sheets if sheet.name == key)


@dataclass
class ColumnMapping:
    field: str
    column_index: int
    column_name: str
    confidence: float
    status: str
    label_quality: float = 0.0
    content_quality: float = 0.0


@dataclass
class DetectionResult:
    sheet: SheetData | None
    sheet_name: str | None
    sheet_candidates: list[dict[str, Any]]
    header_row: int | None
    mapping: dict[str, ColumnMapping]
    rows: list[dict[str, Any]]
    ignored_rows: list[dict[str, Any]]
    total_row: int | None
    total_values: dict[str, Any]
    hidden_rows: list[int]
    alerts: list[str]
    status: str
    source_name: str = ""
    type_detecte: str | None = None
    type_confiance: float = 0.0
    hardcoded_cells: list[dict[str, Any]] = field(default_factory=list)


class DetectionError(ValueError):
    """Fichier vide, illisible ou structure impossible à détecter."""


def read_workbook(content: bytes, name: str, *, max_size: int = 20 * 1024 * 1024) -> WorkbookData:
    """Lit un xlsx/xlsm ou un CSV sans exécuter de formule ni de macro."""
    if not content:
        raise DetectionError("Le fichier est vide.")
    if len(content) > max_size:
        raise DetectionError(f"Le fichier dépasse la taille maximale de {max_size // (1024 * 1024)} Mo.")
    suffix = Path(name).suffix.casefold()
    if suffix in {".xlsx", ".xlsm"}:
        try:
            values_wb = load_workbook(BytesIO(content), data_only=True, read_only=False, keep_vba=suffix == ".xlsm")
            formulas_wb = load_workbook(BytesIO(content), data_only=False, read_only=False, keep_vba=suffix == ".xlsm")
            sheets: list[SheetData] = []
            for ws in values_wb.worksheets:
                formula_ws = formulas_wb[ws.title]
                values = [[ws.cell(r, c).value for c in range(1, ws.max_column + 1)] for r in range(1, ws.max_row + 1)]
                formulas: dict[tuple[int, int], str] = {}
                for row in formula_ws.iter_rows():
                    for cell in row:
                        if isinstance(cell.value, str) and cell.value.startswith("="):
                            formulas[(cell.row, cell.column)] = cell.value
                            if values[cell.row - 1][cell.column - 1] is None:
                                values[cell.row - 1][cell.column - 1] = None
                hidden_rows = {r for r in range(1, ws.max_row + 1) if ws.row_dimensions[r].hidden}
                sheets.append(SheetData(ws.title, values, formulas, hidden_rows, ws.sheet_state == "hidden"))
            if not sheets:
                raise DetectionError(f"Le classeur {name} ne contient aucune feuille.")
            return WorkbookData(sheets, name)
        except DetectionError:
            raise
        except Exception as exc:
            raise DetectionError(f"Impossible de lire le fichier Excel {name} : {exc}") from exc
    if suffix == ".xls":
        try:
            import xlrd  # type: ignore # noqa: F401
        except ImportError as exc:
            raise DetectionError("Le format .xls nécessite xlrd ; convertissez le fichier en .xlsx.") from exc
        raise DetectionError("La lecture .xls n'est pas disponible avec ce moteur ; convertissez le fichier en .xlsx.")
    if suffix == ".csv":
        last_error: Exception | None = None
        for encoding in ("utf-8-sig", "cp1252"):
            try:
                text = content.decode(encoding)
                sample = text[:4096]
                try:
                    delimiter = csv.Sniffer().sniff(sample, delimiters=";,\t,").delimiter
                except csv.Error:
                    delimiter = ";" if ";" in sample else ","
                rows = [list(row) for row in csv.reader(text.splitlines(), delimiter=delimiter)]
                if not rows:
                    raise DetectionError("Le fichier CSV est vide.")
                return WorkbookData([SheetData("CSV", rows)], name)
            except (UnicodeDecodeError, csv.Error, DetectionError) as exc:
                last_error = exc
        raise DetectionError(f"Impossible de lire le fichier CSV {name} : {last_error}")
    raise DetectionError("Format non pris en charge : utilisez un fichier .xlsx, .xlsm ou .csv.")


def _label_score(value: Any, field: FieldSpec) -> float:
    label = normalize_label(value)
    if not label:
        return 0.0
    choices = [normalize_label(item) for item in field.labels]
    if label in choices:
        return 1.0
    if any(choice in label or label in choice for choice in choices):
        return 0.9
    return max((SequenceMatcher(None, label, choice).ratio() for choice in choices), default=0.0)


def _content_score(values: Iterable[Any], field: FieldSpec) -> float:
    sample = [value for value in values if value is not None and clean_text(value)]
    if not sample:
        return 0.0
    good = 0
    for value in sample[:50]:
        text = clean_text(value)
        try:
            if field.type == "montant":
                from .parsing import parse_amount
                parse_amount(value); good += 1
            elif field.type == "date":
                from .parsing import parse_date
                parse_date(value); good += 1
            elif field.type == "date_ou_fnp":
                from .parsing import parse_invoice_date
                if parse_invoice_date(value).kind in {"date", "fnp"}: good += 1
            elif field.type == "compte":
                if re.fullmatch(r"\d{3,6}(?:\.0+)?", text): good += 1
            elif field.type == "code":
                if re.fullmatch(r"[A-Za-z0-9-]{3,20}", text): good += 1
            elif field.type == "taux":
                from .parsing import parse_vat_rate
                if parse_vat_rate(value).kind == "taux": good += 1
            else:
                good += 1
        except (ValueError, TypeError):
            pass
    return good / min(len(sample), 50)


def score_sheets(workbook: WorkbookData, spec: TableSpec) -> list[dict[str, Any]]:
    """Classe les feuilles candidates et explique le score obtenu."""
    result = []
    for sheet in workbook.sheets:
        if sheet.hidden:
            continue
        labels = {normalize_label(value) for row in sheet.values[:50] for value in row if value is not None}
        name = normalize_label(sheet.name)
        name_score = 0.4 if any(normalize_label(token) in name for token in spec.indices_nom_feuille) else 0.0
        signatures = sum(1 for token in spec.colonnes_signature if normalize_label(token) in labels)
        negatives = sum(1 for token in spec.colonnes_signature_negative if normalize_label(token) in labels)
        score = name_score + 0.3 * min(signatures / max(len(spec.colonnes_signature), 1), 1) + 0.3 * (1 if signatures >= 4 else 0)
        score -= 0.35 * min(negatives / max(len(spec.colonnes_signature_negative), 1), 1)
        result.append({"sheet": sheet.name, "score": round(max(score, 0.0), 3), "reasons": {"name": name_score, "signatures": signatures, "negative_signatures": negatives}})
    return sorted(result, key=lambda item: item["score"], reverse=True)


def find_header_row(sheet: SheetData, spec: TableSpec, *, max_scan: int = 50) -> tuple[int, list[tuple[int, FieldSpec, float]]]:
    """Retourne la meilleure ligne d'en-tête et ses correspondances initiales."""
    best: tuple[float, int, list[tuple[int, FieldSpec, float]]] | None = None
    for row_number, values in enumerate(sheet.values[:max_scan], 1):
        matches: list[tuple[int, FieldSpec, float]] = []
        used: set[int] = set()
        for index, value in enumerate(values):
            candidates = [(field, _label_score(value, field)) for field in spec.champs]
            field, score = max(candidates, key=lambda pair: pair[1], default=(None, 0.0))
            if field is not None and score >= 0.65 and field.key not in {item[1].key for item in matches}:
                matches.append((index, field, score)); used.add(index)
        mandatory = {field.key for field in spec.champs if field.obligatoire and field.type in {"montant", "date"}}
        found = {field.key for _, field, _ in matches}
        score = len(matches) + (3 if mandatory.issubset(found) else 0)
        if len(matches) >= 4 and (best is None or score > best[0] or (score == best[0] and row_number < best[1])):
            best = (score, row_number, matches)
    if best is None:
        raise DetectionError(f"En-tête {spec.nom} introuvable.")
    return best[1], best[2]


def map_columns(sheet: SheetData, header_row: int, spec: TableSpec, matches: list[tuple[int, FieldSpec, float]]) -> dict[str, ColumnMapping]:
    mapping: dict[str, ColumnMapping] = {}
    headers = sheet.values[header_row - 1]
    for index, field, label_quality in matches:
        content_quality = _content_score([row[index] for row in sheet.values[header_row:]], field)
        confidence = 0.6 * label_quality + 0.4 * content_quality
        mapping[field.key] = ColumnMapping(field.key, index, clean_text(headers[index]), confidence,
                                            "vert" if confidence >= 0.8 else "orange" if confidence >= 0.5 else "rouge",
                                            label_quality, content_quality)
    return mapping


def detect_rows(sheet: SheetData, header_row: int, mapping: dict[str, ColumnMapping], spec: TableSpec, *, include_hidden: bool = True) -> tuple[list[dict[str, Any]], list[dict[str, Any]], int | None, dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    ignored: list[dict[str, Any]] = []
    total_row: int | None = None
    total_values: dict[str, Any] = {}
    blank_streak = 0
    for offset, values in enumerate(sheet.values[header_row:]):
        source_row = header_row + 1 + offset
        mapped = {key: values[item.column_index] if item.column_index < len(values) else None for key, item in mapping.items()}
        formula_fields = {
            key: sheet.formulas[(source_row, item.column_index + 1)]
            for key, item in mapping.items()
            if (source_row, item.column_index + 1) in sheet.formulas
        }
        texts = [clean_text(value) for value in mapped.values()]
        if not any(texts):
            blank_streak += 1
            lookahead = max(0, int(spec.empty_gap_lookahead))
            if lookahead:
                future = sheet.values[header_row + offset + 1: header_row + offset + 1 + lookahead]
                has_future_content = any(any(clean_text(value) for value in row) for row in future)
                if not has_future_content:
                    break
            elif blank_streak >= 2:
                break
            continue
        # Le total doit être reconnu avant la logique de reprise stricte :
        # sa ligne ne contient naturellement pas les colonnes obligatoires.
        if any(clean_text(value).casefold().startswith("total") for value in values):
            total_row, total_values = source_row, mapped
            break
        # Les tableaux d'écritures/contrôles qui suivent la saisie ne doivent
        # jamais être importés comme des lignes CCA. Cette règle est activée
        # uniquement pour les spécifications qui demandent une reprise stricte.
        if spec.strict_resume:
            normalized_row = {normalize_label(text) for text in values if clean_text(text)}
            stop_words = {"controle", "extourne", "ecriture", "journal"}
            if any(any(word in text for word in stop_words) for text in normalized_row):
                break
            journal_labels = {"date", "code journal", "numero de compte", "libelle de piece", "libelle de ligne", "debit", "credit"}
            if len(normalized_row & journal_labels) >= 3:
                break
            if blank_streak:
                mandatory = [field for field in spec.champs if field.obligatoire]
                readable = True
                for field in mandatory:
                    item = mapping.get(field.key)
                    raw = values[item.column_index] if item is not None and item.column_index < len(values) else None
                    try:
                        if field.type == "date":
                            from .parsing import parse_date
                            readable = readable and parse_date(raw) is not None
                        elif field.type == "montant":
                            from .parsing import parse_amount
                            readable = readable and parse_amount(raw) is not None
                        elif field.type == "compte":
                            readable = readable and bool(re.fullmatch(r"\d{3,20}", clean_text(raw)))
                        else:
                            readable = readable and bool(clean_text(raw))
                    except (TypeError, ValueError):
                        readable = False
                if not readable:
                    break
        blank_streak = 0
        # Le libellé TOTAL peut être dans une colonne hors mapping (cas AAE,
        # où le total est placé en colonne A). Il doit tout de même terminer
        # la lecture et être conservé pour le rapprochement.
        all_texts = [clean_text(value) for value in values]
        if any(text.casefold().startswith("total") for text in all_texts):
            total_row, total_values = source_row, mapped
            break
        if source_row in sheet.hidden_rows and not include_hidden:
            ignored.append({"line": source_row, "reason": "ligne masquée"})
            continue
        if not any(value is not None and clean_text(value) for value in mapped.values()):
            ignored.append({"line": source_row, "reason": "ligne inexploitable"})
            continue
        mapped["_source_row"] = source_row
        mapped["_hidden"] = source_row in sheet.hidden_rows
        if formula_fields:
            mapped["_formula_fields"] = formula_fields
        rows.append(mapped)
    return rows, ignored, total_row, total_values


def detect(content: bytes, name: str, spec: TableSpec, options: Mapping[str, Any] | None = None) -> DetectionResult:
    options = options or {}
    workbook = read_workbook(content, name, max_size=int(options.get("max_size", 20 * 1024 * 1024)))
    candidates = score_sheets(workbook, spec)
    selected_name = options.get("sheet_name")
    if selected_name:
        selected = next((sheet for sheet in workbook.sheets if sheet.name == selected_name), None)
        if selected is None:
            raise DetectionError(f"Feuille introuvable : {selected_name}.")
    else:
        if not candidates or candidates[0]["score"] < float(options.get("min_score", 0.35)):
            # Un CSV n'a pas de nom de feuille ni forcément les colonnes de
            # contrôle (Jours, Prorata, ...). La présence d'un en-tête PCA
            # complet reste suffisante pour le sélectionner automatiquement.
            selected = None
            for candidate in workbook.sheets:
                if candidate.hidden:
                    continue
                labels = {normalize_label(value) for row in candidate.values[:50] for value in row if value is not None}
                if spec.nom.casefold() not in {"aae", "cca"} and any(normalize_label(token) in labels for token in spec.colonnes_signature_negative):
                    continue
                try:
                    find_header_row(candidate, spec)
                    selected = candidate
                    break
                except DetectionError:
                    continue
            if selected is None:
                return DetectionResult(None, None, candidates, None, {}, [], [], None, {}, [], [f"Aucune feuille {spec.nom} suffisamment identifiable."], "a_confirmer", name, "inconnu", 0.0)
        else:
            selected = workbook[candidates[0]["sheet"]]
    header_row, matches = find_header_row(selected, spec)
    mapping = map_columns(selected, header_row, spec, matches)
    missing = [field.key for field in spec.champs if field.obligatoire and field.key not in mapping]
    alerts: list[str] = []
    for formula in selected.formulas:
        row, column = formula
        if selected.values[row - 1][column - 1] is None:
            alerts.append(f"Valeur non calculée en {selected.name}!{row}:{column}.")
    rows, ignored, total_row, total_values = detect_rows(selected, header_row, mapping, spec, include_hidden=bool(options.get("include_hidden", True)))
    # Signaler une cellule non vide immédiatement à gauche/droite du tableau
    # mappé. Sa valeur n'est jamais ajoutée aux lignes importées.
    mapped_columns = [item.column_index for item in mapping.values()]
    if mapped_columns:
        left, right = min(mapped_columns), max(mapped_columns)
        data_rows = range(header_row + 1, (total_row or (header_row + 1 + len(rows))) + 1)
        for column in (left - 1, right + 1):
            if column < 0:
                continue
            cells = [row_number for row_number in data_rows
                     if row_number <= len(selected.values)
                     and column < len(selected.values[row_number - 1])
                     and clean_text(selected.values[row_number - 1][column])]
            if cells:
                coords = ", ".join(f"{selected.name}!{column + 1}{row}" for row in cells[:20])
                alerts.append(f"Cellules non vides hors tableau (colonne voisine) : {coords}.")

    # Identification séparée du mapping : elle empêche l'import AAE d'une
    # feuille FAE/PCA qui partagerait quelques colonnes de saisie.
    type_detecte, type_confiance = _identify_type(selected, header_row, spec)
    # Pour les CSV, le nom de feuille est toujours « CSV ». Le nom du fichier
    # peut toutefois porter l'identité métier (cca.csv, pca.csv, ...).
    if type_detecte == "inconnu":
        source_stem = normalize_label(Path(name).stem)
        for known_type in ("cca", "pca", "aae", "fae", "fnp"):
            if known_type in source_stem:
                type_detecte, type_confiance = known_type, 0.85
                break
    incompatible = spec.nom.casefold() in {"aae", "cca", "fnp"} and type_detecte not in {spec.nom.casefold(), "inconnu"}
    status = "type_incompatible" if incompatible else ("mapping_incomplet" if missing else "pret")
    if incompatible:
        alerts.append(f"La feuille est identifiée comme {type_detecte} ; import {spec.nom} refusé.")
    elif missing:
        # Le mapping incomplet est prioritaire : l'utilisateur doit d'abord
        # voir précisément quelle colonne obligatoire manque.
        status = "mapping_incomplet"
    elif spec.nom.casefold() in {"aae", "cca", "fnp"} and type_detecte == "inconnu":
        status = "type_incertain"
        alerts.append(f"Type de feuille incertain : confirmez qu'il s'agit bien d'une feuille {spec.nom}.")
    # Une colonne détectée mais entièrement vide est une information utile,
    # jamais un blocage (notamment dates, raisons et actions du modèle Excel).
    for key, item in mapping.items():
        values = [row[item.column_index] for row in selected.values[header_row:]]
        if not any(clean_text(value) for value in values):
            alerts.append(f"Colonne présente mais vide : {item.column_name} ({key}).")
    if missing:
        alerts.append(f"Colonnes obligatoires absentes : {', '.join(missing)}.")
    hardcoded_cells: list[dict[str, Any]] = []
    # Signaler les formules visibles (notamment les formules HT du modèle) et
    # les constantes placées dans une colonne normalement calculée.
    data_end = (total_row - 1 if total_row is not None else
                max((item.get("_source_row", header_row) for item in rows), default=header_row))
    for (row_number, column_number), formula in selected.formulas.items():
        if row_number <= header_row or row_number > data_end:
            continue
        field = next((item for item in mapping.values() if item.column_index == column_number - 1), None)
        if field is not None:
            alerts.append(f"Formule détectée en {selected.name}!{row_number}:{column_number} ({field.field}).")
    for field in spec.champs:
        if field.role != "controle" or field.key not in mapping:
            continue
        column = mapping[field.key].column_index + 1
        data_rows = [r for r in range(header_row + 1, data_end + 1)
                     if r not in selected.hidden_rows and any(clean_text(v) for v in selected.values[r - 1])]
        nonempty = [r for r in data_rows if column <= len(selected.values[r - 1]) and clean_text(selected.values[r - 1][column - 1])]
        formula_rows = [r for r in nonempty if (r, column) in selected.formulas]
        if nonempty and len(formula_rows) / len(nonempty) >= 0.8:
            for r in nonempty:
                if (r, column) not in selected.formulas:
                    item = {"line": r, "column": column, "field": field.key}
                    hardcoded_cells.append(item)
                    alerts.append(f"Valeur en dur dans la colonne calculée {field.key}, ligne {r}.")
    return DetectionResult(selected, selected.name, candidates, header_row, mapping, rows, ignored, total_row,
                           total_values, sorted(selected.hidden_rows), alerts, status, name,
                           type_detecte, type_confiance, hardcoded_cells)


def _identify_type(sheet: SheetData, header_row: int, spec: TableSpec) -> tuple[str, float]:
    """Identifie le type à partir du nom, du titre et du total de la feuille."""
    name = normalize_label(sheet.name)
    title = " ".join(normalize_label(value) for row in sheet.values[:header_row]
                     for value in row if value is not None)
    below = " ".join(normalize_label(value) for row in sheet.values[header_row:]
                      for value in row if value is not None)
    all_text = f"{name} {title} {below}"
    # Les données CCA peuvent légitimement contenir la valeur métier « FNP »
    # dans la colonne Date facture. Ce contenu ne doit pas requalifier toute
    # la feuille en FNP : l'identification FNP repose sur le nom ou le titre.
    name_and_title = f"{name} {title}"
    if name.rstrip() in {"fae", "fae input"} or any(token in all_text for token in ("date facturation anticipee",)):
        return "fae", 0.98
    if name.rstrip() == "fnp" or re.search(r"factures? non parvenues?|\bfnp\b", name_and_title):
        return "fnp", 0.98
    if (name.rstrip() == "cca" or re.search(r"charges? constates?", all_text)
            or ("cca" in all_text and "fournisseur" in all_text)):
        return "cca", 0.98
    if name.rstrip() in {"pca", "pca projet"} or any(token in all_text for token in ("pca bilan", "prorata", "ca p l")):
        return "pca", 0.98
    if name.rstrip() == "aae" or any(token in all_text for token in ("aae", "avoir", "avoirs a etablir")):
        return "aae", 0.98
    if spec.nom.casefold() not in {"aae", "fae", "pca", "cca", "fnp"}:
        return spec.nom.casefold(), 0.5
    return "inconnu", 0.2
