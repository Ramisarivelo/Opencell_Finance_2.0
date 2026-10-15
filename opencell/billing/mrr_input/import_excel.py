"""Import contrôlé du classeur MRR Input 3.0.

Le lecteur ne modifie jamais le classeur source et ne fusionne jamais
implicitement un import avec une version existante. Il retourne un brouillon
en mémoire, ses lignes normalisées, les calculs G:P et les anomalies.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from io import BytesIO
from pathlib import Path
import hashlib
import re
import unicodedata
from typing import Any

from .. import scenarios as scenario_table
from .calculations import calculate_mrr
from .schema import (CalculationIssue, MRRCalculatedRow, MRRInputRow,
                     OpeningConvention, decimal_amount, normalize_period)

REQUIRED = ("client", "project_code", "product", "frequency", "period", "mrr")
HEADER_ALIASES = {
    "vat_percent": {"tva", "tva pourcent", "vat percent"},
    "client": {"client", "customer", "end customer"},
    "project_code": {"projet code", "project code", "project_code"},
    "product": {"produit", "product", "revenue sub category", "revenue subcategory"},
    "frequency": {"frequence", "frequency", "billing frequency"},
    "period": {"mois", "month", "period"},
    "mrr": {"mrr", "mrr euro", "mrr eur", "mrr"},
}


def _label(value: Any) -> str:
    text = "" if value is None else str(value)
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", text.casefold()).strip()


@dataclass(frozen=True)
class ImportIssue:
    code: str
    message: str
    severity: str = "ERROR"
    blocking: bool = True
    sheet: str | None = None
    row: int | None = None
    cell: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "severity": self.severity,
                "blocking": self.blocking, "sheet": self.sheet, "row": self.row, "cell": self.cell}


@dataclass
class ImportResult:
    source_name: str
    source_hash: str
    input_rows: list[MRRInputRow] = field(default_factory=list)
    calculated_rows: list[MRRCalculatedRow] = field(default_factory=list)
    provenance: list[dict[str, Any]] = field(default_factory=list)
    issues: list[ImportIssue | CalculationIssue] = field(default_factory=list)
    scenario_counts: dict[str, int] = field(default_factory=dict)
    summary_ref_errors: int = 0
    ps_import: Any = None  # Prestations ponctuelles, exclues des calculs MRR.

    @property
    def valid(self) -> bool:
        return not any(issue.blocking for issue in self.issues)

    @property
    def blocking_issues(self) -> list[ImportIssue | CalculationIssue]:
        return [issue for issue in self.issues if issue.blocking]

    def report(self) -> dict[str, Any]:
        return {
            "source_name": self.source_name,
            "source_sha256": self.source_hash,
            "rows_read": len(self.provenance),
            "rows_normalized": len(self.input_rows),
            "rows_calculated": len(self.calculated_rows),
            "scenario_counts": dict(self.scenario_counts),
            "summary_ref_errors": self.summary_ref_errors,
            "valid": self.valid,
            "professional_services": self.ps_import.report() if self.ps_import is not None else None,
            "issues": [issue.as_dict() if isinstance(issue, ImportIssue) else {
                "code": issue.code, "message": issue.message, "severity": issue.severity,
                "blocking": issue.blocking, "key": issue.key, "period": issue.period.isoformat() if issue.period else None
            } for issue in self.issues],
        }


def _source(source: str | Path | bytes) -> tuple[Any, str, str]:
    if isinstance(source, bytes):
        return BytesIO(source), "import.xlsx", hashlib.sha256(source).hexdigest()
    path = Path(source)
    if not path.is_file():
        raise FileNotFoundError(path)
    if path.suffix.casefold() not in {".xlsx", ".xlsm"}:
        raise ValueError("Seuls les fichiers .xlsx et .xlsm sont acceptés.")
    content = path.read_bytes()
    return path, path.name, hashlib.sha256(content).hexdigest()


def _header(sheet) -> tuple[int | None, dict[str, int]]:
    for row_number in range(1, min(sheet.max_row, 12) + 1):
        found: dict[str, int] = {}
        for cell in sheet[row_number]:
            label = _label(cell.value)
            for canonical, aliases in HEADER_ALIASES.items():
                if label in aliases:
                    found.setdefault(canonical, cell.column)
        if set(found) >= set(REQUIRED):
            return row_number, found
    return None, {}


def _excel_period(value: Any) -> Any:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 1 <= value <= 100000:
        return datetime(1899, 12, 30) + timedelta(days=float(value))
    return value


def is_ps_project(value: Any) -> bool:
    """Le préfixe métier PS distingue les prestations dans le format Input 3.0."""
    return str(value or '').strip().upper().startswith('PS')


def _cell_value(formula_sheet, cached_sheet, row: int, col: int) -> tuple[Any, Any]:
    formula_cell = formula_sheet.cell(row, col)
    cached_cell = cached_sheet.cell(row, col)
    return formula_cell.value, cached_cell.value


def import_workbook(source: str | Path | bytes, *,
                    opening_convention: OpeningConvention = OpeningConvention.REFERENCE) -> ImportResult:
    """Lit un Input 3.0 et retourne un brouillon en mémoire."""
    try:
        import openpyxl
    except ImportError as exc:
        raise ImportError("openpyxl est requis pour importer un classeur MRR.") from exc
    source_obj, source_name, digest = _source(source)
    load_kwargs = {"read_only": False, "data_only": False, "keep_vba": str(source_name).casefold().endswith(".xlsm")}
    workbook = openpyxl.load_workbook(source_obj, **load_kwargs)
    if isinstance(source_obj, (str, Path)):
        cached_workbook = openpyxl.load_workbook(source_obj, data_only=True, read_only=False,
                                                 keep_vba=str(source_name).casefold().endswith(".xlsm"))
    else:
        raw = source_obj.getvalue()
        cached_workbook = openpyxl.load_workbook(BytesIO(raw), data_only=True, read_only=False,
                                                 keep_vba=str(source_name).casefold().endswith(".xlsm"))
    result = ImportResult(source_name, digest)
    valid_rows: list[MRRInputRow] = []
    for sheet in workbook.worksheets:
        if sheet.title.casefold() == "summary":
            result.summary_ref_errors = sum(1 for row in sheet.iter_rows() for cell in row
                                            if isinstance(cell.value, str) and "#REF!" in cell.value)
            if result.summary_ref_errors:
                result.issues.append(ImportIssue("SUMMARY_REF_ERROR",
                    f"La feuille Summary contient {result.summary_ref_errors} référence(s) #REF! ; elle est ignorée pour les montants.",
                    severity="WARNING", blocking=False, sheet=sheet.title))
            continue
        header_row, columns = _header(sheet)
        if header_row is None:
            continue
        scenario = scenario_table.scenario_for(sheet.title)
        if scenario is None:
            result.issues.append(ImportIssue("UNKNOWN_SCENARIO", f"Feuille de scénario inconnue : {sheet.title}.", sheet=sheet.title))
            continue
        cached_sheet = cached_workbook[sheet.title]
        for row_number in range(header_row + 1, sheet.max_row + 1):
            raw: dict[str, Any] = {}
            cells: dict[str, str] = {}
            formulas = []
            for name in [*REQUIRED, *(["vat_percent"] if "vat_percent" in columns else [])]:
                formula, cached = _cell_value(sheet, cached_sheet, row_number, columns[name])
                raw[name] = cached if formula is not None and cached is not None else formula
                cells[name] = sheet.cell(row_number, columns[name]).coordinate
                if sheet.cell(row_number, columns[name]).data_type == "f":
                    formulas.append((name, cells[name], cached))
            if all(value is None or (isinstance(value, str) and not value.strip()) for value in raw.values()):
                continue
            if is_ps_project(raw.get('project_code')):
                continue  # Le lecteur PS valide ces lignes sans leur imposer une fréquence MRR.
            result.provenance.append({"sheet": sheet.title, "row": row_number, "cells": cells, "raw": dict(raw), "scenario": scenario})
            for name, cell, cached in formulas:
                if cached is None:
                    result.issues.append(ImportIssue("MISSING_FORMULA_CACHE", f"Formule Input sans valeur cache pour {name}.", sheet=sheet.title, row=row_number, cell=cell))
                else:
                    result.issues.append(ImportIssue("FORMULA_IN_INPUT", f"La cellule Input {cell} contient une formule ; sa valeur cache est utilisée.", severity="WARNING", blocking=False, sheet=sheet.title, row=row_number, cell=cell))
            try:
                row = MRRInputRow(scenario=scenario, client=raw["client"], project_code=raw["project_code"],
                                  product=raw["product"], frequency=raw["frequency"],
                                  period=_excel_period(raw["period"]), mrr=raw["mrr"], vat_percent=raw.get("vat_percent")).normalized()
                valid_rows.append(row)
                result.input_rows.append(row)
                result.scenario_counts[scenario] = result.scenario_counts.get(scenario, 0) + 1
            except (TypeError, ValueError) as exc:
                result.issues.append(ImportIssue("INVALID_INPUT_ROW", str(exc), sheet=sheet.title, row=row_number))
    calculated = calculate_mrr(valid_rows, opening_convention=opening_convention)
    result.calculated_rows = calculated.rows
    result.issues.extend(calculated.issues)
    from .import_professional_services import import_professional_services
    ps = import_professional_services(source)
    if ps.blocks or any(i.code != 'NO_PS_BLOCK' for i in ps.issues):
        result.ps_import = ps
        result.issues.extend(ps.issues)
    workbook.close()
    cached_workbook.close()
    return result


def save_as_draft(result: ImportResult, repository, mrr_id: str, *,
                  parent_version_id: str | None = None,
                  actor: str | None = None) -> str:
    """Enregistre explicitement l'import comme nouvelle version brouillon.

    Les lignes valides sont persistées ; les lignes rejetées restent décrites
    dans ``result.issues``. Il n'y a jamais de fusion implicite avec une
    version existante et la source Excel n'est pas réécrite.
    """
    version_id = repository.create_version(mrr_id, parent_version_id=parent_version_id,
                                           engine_version="mrr-input-3-import")
    repository.save_rows(version_id, result.input_rows, actor=actor)
    return version_id
