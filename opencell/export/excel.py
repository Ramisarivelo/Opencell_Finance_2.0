"""Validated, atomic XLSX export of the completed billing forecasts.

No billing or payment calculations live here. Values are snapshots from the
generator; the built-in layout requires no external reference workbook.
"""
from __future__ import annotations

from copy import copy
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Mapping
from uuid import uuid4
from zipfile import BadZipFile
import math
import re
from io import BytesIO

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill, Border, Side
from openpyxl.utils import get_column_letter
import pandas as pd

from ..cutoff.fae import compute_totals, to_decimal, round_money
from ..cutoff.journal import JOURNAL_COLUMNS, check_balance, journal_export_allowed
from ..cutoff.schema import FAE_COLUMNS, AAE_COLUMNS, CCA_ALL_COLUMNS
from ..cutoff.schema import PCA_ALL_COLUMNS
from ..cutoff.schema import FNP_ALL_COLUMNS, FNP_COLUMNS
from ..cutoff.pca_journal import PCA_JOURNAL_COLUMNS
from ..cutoff.pca import compute_totals as compute_pca_totals
from ..cutoff.cca_journal import CCA_JOURNAL_COLUMNS, check_balance as check_cca_balance
from ..cutoff.fnp_journal import FNP_JOURNAL_COLUMNS, check_balance as check_fnp_balance, journal_export_allowed as fnp_journal_export_allowed
from ..cutoff.parsing import parse_date

from ..billing import scenarios as scenario_table
from ..billing.forecast_generator import FORECAST_COLUMNS
from ..billing.forecast_engine import OUTPUT_COLUMNS
from ..billing.resources import user_data_directory

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUTPUT = user_data_directory() / "output" / "Forecast_Opencell.xlsx"
REFERENCE_SCENARIOS = ("BC", "MC", "WC")
RECAP_METRIC_ORDER = ("Net MRR", "Carry-over", "Churn", "Downsell", "Upsell", "New",
                      "Revenue", "Licensing", "Professional services", "Software", "Services")
RECAP_PERIOD_LABELS = {"ytd": "Mois de clôture (YTD)", "fy26": "Fin 2026", "fy27": "Fin 2027"}
RECAP_PERIOD_ORDER = ("ytd", "fy26", "fy27")
REFERENCE_COLUMNS = (
    "End customer", "Billable customer", "Short code", "Long code", "Project", "TransType",
    "Invoice ID", "VAT rate", "Invoice Line ID", "Source", "Revenue category", "Revenue sub-category",
    "Invoice date", "Accrual date", "Period start date", "Period end date", "Payment terms", "Due date",
    "Payment status", "Date paid", "Date payment expected", "Bad debt status", "Bad debt transfer date",
    "Currency", "Base Amount Ex VAT", "Amount Inc VAT", "Amount VAT", "Deal status", "Sales status", "Note",
)
# The delivery workbook follows Revenue.xlsx exactly. Traceability is kept in
# Note, so the output has no arbitrary technical columns.
EXPORT_COLUMNS = REFERENCE_COLUMNS
if tuple(OUTPUT_COLUMNS) != EXPORT_COLUMNS:
    raise ImportError("Colonnes du moteur différentes du modèle Revenue.xlsx")
DATE_HEADERS = {"Invoice ID", "Invoice date", "Accrual date", "Period start date", "Period end date", "Due date",
                "Date paid", "Date payment expected", "Bad debt transfer date"}
MONEY_HEADERS = {"Base Amount Ex VAT", "Amount Inc VAT", "Amount VAT"}
DATE_FORMAT = "yyyy\\-mm\\-dd;@"
MONEY_FORMAT = "#,##0.00"
MONEY_QUANTUM = Decimal("0.01")
_ILLEGAL_TEXT = re.compile(r"[\x00-\x08\x0b-\x0c\x0e-\x1f]")

FAE_JOURNAL_EXPORT_COLUMNS = JOURNAL_COLUMNS[:-1]
FAE_HEADER_FILL = "F52401"
FAE_HEADER_FONT = "FFFFFF"
FAE_INPUT_WIDTHS = (23, 71, 14, 18, 12, 15, 20, 12, 13, 13, 13, 11, 66)
FAE_JOURNAL_WIDTHS = (14, 14, 18, 17, 72, 16, 16, 25, 24, 12)
FAE_MONEY_COLUMNS = {"Montant HT", "TVA", "TTC", "Débit", "Crédit"}
FAE_YELLOW_FILL = "FFF2CC"
FAE_GREY_FILL = "E7E6E6"


class FaeExportError(ValueError):
    """Erreur explicite empêchant la publication d'un export FAE."""


class PcaExportError(ValueError):
    """Erreur explicite empêchant la publication d'un export PCA."""


class AaeExportError(ValueError):
    """Erreur explicite empêchant la publication d'un export AAE."""

class CcaExportError(ValueError):
    """Erreur explicite empêchant la publication d'un export CCA."""


class FnpExportError(ValueError):
    """Erreur explicite empêchant la publication d'un export FNP."""


CCA_JOURNAL_EXPORT_COLUMNS = CCA_JOURNAL_COLUMNS[:-1]
CCA_HEADER_FILL = "F52401"
CCA_HEADER_FONT = "FFFFFF"
CCA_INPUT_WIDTHS = (16, 30, 14, 14, 13, 15, 20, 14, 15, 12, 14, 20, 14, 42, 18, 14, 14)
CCA_JOURNAL_WIDTHS = (14, 14, 18, 17, 64, 16, 16, 25, 24)
CCA_MONEY_COLUMNS = {"Montant HT", "CCA", "Charge de l'exercice", "CCA forcé", "Débit", "Crédit"}

FNP_JOURNAL_EXPORT_COLUMNS = FNP_JOURNAL_COLUMNS[:-1]
FNP_INPUT_WIDTHS = {
    "Description": 72, "N° compte": 14, "Analytique": 20, "Calcul HT": 28,
    "Montant HT": 16, "Taux TVA (%)": 15, "TVA forcée": 16, "TVA": 16,
    "TTC": 16, "Note": 48, "Source": 40, "Ligne fichier": 14, "Statut": 24,
}
FNP_JOURNAL_WIDTHS = {
    "Date": 14, "Code journal": 14, "Numéro de compte": 18,
    "Libellé de pièce": 18, "Libellé de ligne": 72, "Débit": 16,
    "Crédit": 16, "Famille de catégories": 25, "Catégorie": 24,
}
FNP_INPUT_MONEY = {"Montant HT", "TVA forcée", "TVA", "TTC"}
FNP_INPUT_PERCENT = {"Taux TVA (%)"}


def _error(code: str, message: str, **context: Any) -> dict:
    return dict(code=code, message=message, severity="ERROR", **context)


def _number(value: Any) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise ValueError("Montant non numérique")
    try:
        number = Decimal(str(value))
        converted = float(number)
    except (InvalidOperation, ValueError, OverflowError) as exc:
        raise ValueError("Montant invalide") from exc
    if not number.is_finite() or not math.isfinite(converted):
        raise ValueError("Montant non fini")
    if abs(Decimal(str(converted)) - number) > Decimal("0.000001"):
        raise ValueError("Précision du montant incompatible avec Excel")
    return number


def _date(value: Any) -> datetime:
    if not isinstance(value, (date, datetime, pd.Timestamp)) or pd.isna(value):
        raise ValueError("Date absente ou non typée")
    value = pd.Timestamp(value)
    if value.tzinfo is not None or value != value.normalize() or value.year < 1900:
        raise ValueError("Date Excel invalide")
    return value.to_pydatetime()


def _nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def validate_forecast_export(forecast: Mapping[str, Any]) -> list[dict]:
    """Refuse un résultat incomplet ou des lignes publiables mal formées ou modifiées."""
    errors = []
    if not isinstance(forecast, Mapping):
        return [_error("INVALID_INPUT", "Résultat generate_forecast attendu.")]
    metadata = forecast.get("metadata", {})
    ht = isinstance(metadata, Mapping) and metadata.get("publication_mode") == "ht"
    publishable = {"READY", "INCOMPLETE"} if ht else {"READY"}
    if not isinstance(metadata, Mapping) or metadata.get("input_valid") is not True or metadata.get("complete") is not True:
        errors.append(_error("INCOMPLETE_FORECAST", "Forecast incomplet : résoudre les décisions bloquées/incomplètes avant l'export final."))
    if forecast.get("errors"):
        errors.append(_error("UPSTREAM_ERRORS", "Le générateur contient des erreurs.", details=forecast["errors"]))
    decisions = forecast.get("decisions")
    decision_ids = set()
    if not isinstance(decisions, pd.DataFrame) or not {"decision_id", "status"}.issubset(decisions.columns):
        errors.append(_error("MISSING_DECISIONS", "Décisions du générateur absentes."))
    else:
        decision_ids = set(decisions["decision_id"])
        if not decisions["status"].isin(publishable | {"NO_AMOUNT", "NOT_DUE"}).all():
            errors.append(_error("UNRESOLVED_DECISIONS", "Des décisions restent non facturables ou bloquées."))
    total_rows = 0
    codes = scenario_table.present(forecast)
    if not codes:
        errors.append(_error("MISSING_COLUMNS", "Aucun scénario à exporter."))
    for scenario in codes:
        frame = forecast.get("forecast_" + scenario.lower())
        if not isinstance(frame, pd.DataFrame) or frame.columns.duplicated().any() or not set(FORECAST_COLUMNS).issubset(frame.columns):
            errors.append(_error("MISSING_COLUMNS", "Colonnes forecast obligatoires absentes ou dupliquées.", scenario=scenario))
            continue
        total_rows += len(frame)
        for position, row in enumerate(frame.to_dict("records"), 2):
            try:
                if row["scenario"] != scenario or row["status"] not in publishable:
                    raise ValueError("Scénario ou statut incohérent")
                if row["decision_id"] not in decision_ids:
                    raise ValueError("Ligne sans décision correspondante")
                for key in ("End customer", "Currency", "Sales status", "Revenue category"):
                    if not _nonempty(row[key]):
                        raise ValueError(f"Champ obligatoire vide : {key}")
                refs = row["source_refs"]
                if not isinstance(refs, (tuple, list)) or not refs or not all(isinstance(ref, dict) for ref in refs):
                    raise ValueError("Références source absentes")
                start = _date(row["Period start date"])
                if any(_date(row[key]) != start for key in ("Invoice date", "Accrual date", "Invoice ID")):
                    raise ValueError("Invoice date, Accrual date et Invoice ID doivent égaler Period start date")
                if _date(row["Period end date"]) < start:
                    raise ValueError("Fin de période antérieure au début")
                if row["Date payment expected"] is not None and _date(row["Date payment expected"]) < start:
                    raise ValueError("Date de paiement prévue antérieure à la facture")
                base = _number(row["Base Amount Ex VAT"])
                if base != base.quantize(MONEY_QUANTUM):
                    raise ValueError("Montant HT non arrondi au centime")
                rate, vat, total = [None if row[k] is None else _number(row[k]) for k in ("VAT rate", "Amount VAT", "Amount Inc VAT")]
                if rate is None and (vat is not None or total is not None):
                    raise ValueError("TVA ou TTC sans taux de TVA")
                if not ht and rate is None:
                    raise ValueError("Taux de TVA absent")
                if rate is not None and (not Decimal(0) <= rate <= Decimal(1) or vat is None or total is None
                                         or vat != (base * rate).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)
                                         or total != base + vat):
                    raise ValueError("HT/TVA/TTC incohérents")
            except (ValueError, TypeError, KeyError, OverflowError) as exc:
                errors.append(_error("INVALID_ROW", str(exc), scenario=scenario, excel_row=position))
    if isinstance(metadata, Mapping) and metadata.get("generated_rows") != total_rows:
        errors.append(_error("COUNT_MISMATCH", "Nombre de lignes différent des métadonnées du générateur."))
    return errors


def _builtin_styles(scenarios) -> dict:
    """Présentation autonome des 30 colonnes, commune à tous les exports Forecast."""
    header = (Font(name='Aptos Narrow', size=11, bold=True, color='FFFFFF'),
              PatternFill('solid', fgColor='202020'),
              Border(bottom=Side(style='thin', color='D9D9D9')),
              Alignment(horizontal='center', vertical='center', wrap_text=True))
    body = (Font(name='Aptos Narrow', size=11, color='202020'),
            PatternFill(), Border(), Alignment(vertical='center'))
    widths = {'End customer': 24, 'Billable customer': 26, 'Long code': 22,
              'Project': 32, 'Revenue sub-category': 28, 'Note': 55}
    return {scenario: {
        'headers': [tuple(copy(style) for style in header) for _ in EXPORT_COLUMNS],
        'body': [tuple(copy(style) for style in body) for _ in EXPORT_COLUMNS],
        'widths': [widths.get(col, 18 if col in DATE_HEADERS or col in MONEY_HEADERS else 16)
                   for col in EXPORT_COLUMNS],
        'row_height': 15,
    } for scenario in scenarios}


def _reference_styles(path: Path, scenarios: Any = REFERENCE_SCENARIOS) -> dict:
    """Styles du modèle par scénario ; un scénario absent du modèle reprend ceux de « Forecast BC »."""
    if not path.is_file():
        raise FileNotFoundError(f"Modèle Excel Revenue.xlsx introuvable : {path}. Vérifiez le dossier MRR de l'application.")
    workbook = openpyxl.load_workbook(path, read_only=False, data_only=False)
    try:
        styles = {}
        for scenario in scenarios:
            name = "Forecast " + (scenario if scenario in REFERENCE_SCENARIOS else "BC")
            if name not in workbook.sheetnames:
                raise ValueError(f"Feuille de référence absente : {name}")
            sheet = workbook[name]
            headers = tuple(cell.value for cell in sheet[1])
            if headers != REFERENCE_COLUMNS:
                raise ValueError(f"Colonnes de référence différentes du schéma analysé : {name}")
            # Copy portable style components instead of workbook-local style IDs.
            styles[scenario] = {
                "headers": [(copy(cell.font), copy(cell.fill), copy(cell.border), copy(cell.alignment)) for cell in sheet[1]],
                "body": [(copy(sheet.cell(2, cell.column).font), copy(sheet.cell(2, cell.column).fill),
                          copy(sheet.cell(2, cell.column).border), copy(sheet.cell(2, cell.column).alignment)) for cell in sheet[1]],
                "widths": [sheet.column_dimensions[cell.column_letter].width for cell in sheet[1]],
                "row_height": sheet.row_dimensions[2].height or 15,
            }
        return styles
    finally:
        workbook.close()


def _rows(forecast: Mapping) -> dict:
    """Valeurs des 30 colonnes, converties pour Excel (montants float, dates datetime)."""
    result = {}
    for scenario in scenario_table.present(forecast):
        records = []
        for row in forecast["forecast_" + scenario.lower()].to_dict("records"):
            clean = []
            for header in EXPORT_COLUMNS:
                value = row.get(header)
                if value is None or (isinstance(value, str) and value == "") or (not isinstance(value, (list, tuple, dict)) and pd.isna(value)):
                    value = None
                elif header in DATE_HEADERS:
                    value = _date(value)
                elif isinstance(value, Decimal):
                    if header in MONEY_HEADERS:
                        value = value.quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)
                    value = float(_number(value))
                elif isinstance(value, str):
                    if len(value) > 32767 or _ILLEGAL_TEXT.search(value):
                        raise ValueError(f"Texte incompatible avec Excel : {header}")
                clean.append(value)
            records.append(clean)
        result[scenario] = records
    return result


def preview_frames(forecast: Mapping) -> dict[str, pd.DataFrame]:
    """Tables au format Forecast (30 colonnes) utilisées par l'aperçu Streamlit."""
    rows = _rows(forecast)
    frames = {}
    for scenario, values in rows.items():
        frame = pd.DataFrame(values, columns=EXPORT_COLUMNS)
        for header in DATE_HEADERS:
            if header in frame.columns:
                frame[header] = frame[header].map(lambda v: v.date() if isinstance(v, datetime) else v)
        frames[scenario] = frame
    return frames


def recap_frames(reader_result: Mapping | None) -> dict[str, pd.DataFrame]:
    """Build the MRR Recap summary tables (default preview + download layout).

    Each scenario yields one table with the metric rows in the audited order and
    the YTD / Fin 2026 / Fin 2027 columns taken from the Recap sheet. Values are
    kept exactly as displayed in the source (thousands of euros in the template).
    """
    recap = {}
    if reader_result is not None:
        recap = reader_result.get("recap") or {}
    scenarios = recap.get("scenarios") if isinstance(recap, Mapping) else None
    frames = {}
    if not scenarios:
        return frames
    for code, section in scenarios.items():
        if not isinstance(section, Mapping):
            continue
        records = []
        for metric in RECAP_METRIC_ORDER:
            values = section.get("metrics", {}).get(metric)
            if not isinstance(values, Mapping):
                continue
            row = [RECAP_PERIOD_LABELS.get(period, period)
                   for period in RECAP_PERIOD_ORDER if period in section.get("periods", {})]
            amounts = [values.get(period) for period in RECAP_PERIOD_ORDER if period in section.get("periods", {})]
            records.append([metric, *amounts])
        if records:
            columns = ["Mesure"] + [RECAP_PERIOD_LABELS.get(p, p)
                                    for p in RECAP_PERIOD_ORDER if p in section.get("periods", {})]
            frames[code] = pd.DataFrame(records, columns=columns)
    return frames


def export_recap(frames: Mapping[str, pd.DataFrame], output_path: str | Path) -> str:
    """Write the recap tables as an XLSX file, one sheet per scenario present."""
    target = Path(output_path)
    if target.suffix.lower() != ".xlsx":
        raise ValueError("Destination XLSX requise.")
    if not frames:
        raise ValueError("Aucune donnée Recap disponible.")
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    try:
        for code, frame in frames.items():
            name = f"Recap{code}"
            sheet = workbook.create_sheet(name)
            sheet.append(list(frame.columns))
            for values in frame.itertuples(index=False, name=None):
                sheet.append(list(values))
            sheet.freeze_panes = "A2"
            for column in range(1, len(frame.columns) + 1):
                cell = sheet.cell(1, column)
                cell.font = Font(bold=True, color="1E2D4B")
                sheet.column_dimensions[get_column_letter(column)].width = 24
        workbook.save(target)
    finally:
        workbook.close()
    workbook = openpyxl.load_workbook(target, data_only=False)
    try:
        if workbook.sheetnames != [f"Recap{code}" for code in frames]:
            raise ValueError("Feuilles Recap différentes après réouverture")
        for code, frame in frames.items():
            sheet = workbook[f"Recap{code}"]
            if tuple(cell.value for cell in sheet[1]) != tuple(frame.columns) or sheet.max_row != len(frame) + 1:
                raise ValueError(f"Structure Recap différente : Recap{code}")
    finally:
        workbook.close()
    return str(target.resolve())


def export_filtered(frames: Mapping[str, pd.DataFrame], output_path: str | Path) -> str:
    """Write filtered preview frames as XLSX with the exact full-export style."""
    target = Path(output_path)
    if target.suffix.lower() != ".xlsx":
        raise ValueError("Destination XLSX requise.")
    rows = {}
    if not frames:
        raise ValueError("Aucun scénario à exporter.")
    for scenario in scenario_table.ordered(frames):
        frame = frames[scenario]
        missing = [c for c in EXPORT_COLUMNS if c not in frame.columns]
        if missing:
            raise ValueError(f"Colonnes absentes : {missing}")
        ordered = frame.loc[:, list(EXPORT_COLUMNS)]
        rows[scenario] = [
            [None if (v is None or (not isinstance(v, (list, tuple, dict)) and pd.isna(v)))
             else (datetime.combine(v, datetime.min.time()) if isinstance(v, date) and not isinstance(v, datetime) else v)
             for v in record]
            for record in ordered.itertuples(index=False, name=None)
        ]
    styles = _builtin_styles(list(rows))
    target.parent.mkdir(parents=True, exist_ok=True)
    _write(target, rows, styles)
    _verify(target, rows)
    return str(target.resolve())


def _format_for(header: str) -> str:
    if header in DATE_HEADERS:
        return DATE_FORMAT
    if header in MONEY_HEADERS:
        return MONEY_FORMAT
    if header == "VAT rate":
        return "0%"
    return "General"


def _write(path: Path, rows: dict, styles: dict) -> None:
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    try:
        for scenario in rows:
            name = sheet_name(scenario)
            sheet = workbook.create_sheet(name)
            sheet.append(EXPORT_COLUMNS)
            for values in rows[scenario]:
                sheet.append(values)
            sheet.freeze_panes = "A2"
            sheet.auto_filter.ref = f"A1:AD{len(rows[scenario]) + 1}"
            sheet.sheet_view.showGridLines = False
            sheet.sheet_properties.pageSetUpPr.fitToPage = True
            sheet.print_title_rows = "1:1"
            sheet.row_dimensions[1].height = None
            for column, header in enumerate(EXPORT_COLUMNS, 1):
                cell = sheet.cell(1, column)
                cell.font, cell.fill, cell.border, cell.alignment = styles[scenario]["headers"][column - 1]
                cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
                sheet.column_dimensions[get_column_letter(column)].width = styles[scenario]["widths"][column - 1]
                for row in range(2, sheet.max_row + 1):
                    cell = sheet.cell(row, column)
                    cell.font, cell.fill, cell.border, cell.alignment = styles[scenario]["body"][column - 1]
                    cell.number_format = _format_for(header)
                    if isinstance(cell.value, str):
                        # Text from sources must never become executable Excel formulas.
                        cell.data_type = "s"
            for row in range(2, sheet.max_row + 1):
                sheet.row_dimensions[row].height = styles[scenario]["row_height"]
        workbook.save(path)
    finally:
        workbook.close()


def _verify(path: Path, expected: dict) -> None:
    """Reopen the closed workbook and compare all values, shapes and formats."""
    workbook = openpyxl.load_workbook(path, data_only=False)
    try:
        if workbook.sheetnames != [sheet_name(s) for s in expected]:
            raise ValueError("Feuilles différentes après réouverture")
        for scenario in expected:
            name = sheet_name(scenario)
            sheet = workbook[name]
            if tuple(cell.value for cell in sheet[1]) != EXPORT_COLUMNS or sheet.max_row != len(expected[scenario]) + 1:
                raise ValueError(f"Colonnes ou nombre de lignes différents : {name}")
            if sheet.freeze_panes != "A2" or sheet.auto_filter.ref != f"A1:AD{sheet.max_row}":
                raise ValueError(f"Gel ou filtre absent : {name}")
            for row_number, values in enumerate(expected[scenario], 2):
                for column, (header, expected_value) in enumerate(zip(EXPORT_COLUMNS, values), 1):
                    cell = sheet.cell(row_number, column)
                    actual = cell.value
                    equal = actual == expected_value
                    if isinstance(expected_value, (float, int)) and not isinstance(expected_value, bool):
                        equal = isinstance(actual, (int, float)) and abs(Decimal(str(actual)) - Decimal(str(expected_value))) <= Decimal("0.000001")
                    if not equal or cell.data_type == "f" or cell.number_format != _format_for(header):
                        raise ValueError(f"Valeur ou format différent après réouverture : {name}!{cell.coordinate}")
                    if header in DATE_HEADERS and expected_value is not None and not isinstance(actual, datetime):
                        raise ValueError(f"Date non typée : {name}!{cell.coordinate}")
    finally:
        workbook.close()


def _fae_excel_value(value: Any, header: str) -> Any:
    """Convertit une valeur FAE en valeur native Excel, sans texte calculé."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if header in FAE_MONEY_COLUMNS or header in {"TVA %"}:
        number = to_decimal(value)
        if number is None:
            return None
        return float(round_money(number) if header != "TVA %" else number)
    if isinstance(value, pd.Timestamp):
        return value.to_pydatetime()
    if isinstance(value, date) and not isinstance(value, datetime):
        return datetime.combine(value, datetime.min.time())
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, str) and _ILLEGAL_TEXT.search(value):
        raise FaeExportError(f"Texte incompatible avec Excel : {header}")
    return value


def _fae_input_columns(rows: pd.DataFrame) -> list[str]:
    missing = [column for column in FAE_COLUMNS if column not in rows.columns]
    if missing:
        raise FaeExportError(f"Colonnes FAE absentes : {missing}")
    return [*FAE_COLUMNS, *[column for column in rows.columns if column not in FAE_COLUMNS]]


def _fae_style_sheet(sheet, columns: list[str], widths: tuple[float, ...] | None = None) -> None:
    header_fill = PatternFill("solid", fgColor=FAE_HEADER_FILL)
    header_font = Font(name="Calibri", bold=True, color=FAE_HEADER_FONT)
    for column_number, header in enumerate(columns, 1):
        cell = sheet.cell(1, column_number)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        sheet.column_dimensions[get_column_letter(column_number)].width = (
            widths[column_number - 1] if widths and column_number <= len(widths) else max(14, min(45, len(str(header)) + 4))
        )
        for row_number in range(2, sheet.max_row + 1):
            body = sheet.cell(row_number, column_number)
            # Les libellés longs restent dans leur cellule et ne se superposent
            # pas aux colonnes de montants. La largeur dédiée est appliquée plus
            # bas pour le journal comptable.
            body.alignment = Alignment(vertical="top", wrap_text=True)
            if header in FAE_MONEY_COLUMNS:
                body.number_format = MONEY_FORMAT
            elif header == "TVA %":
                body.number_format = "0%"
            elif header.startswith("Date"):
                body.number_format = DATE_FORMAT
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{sheet.max_row}"
    sheet.sheet_view.showGridLines = False
    sheet.row_dimensions[1].height = 30


def _write_fae_workbook(rows: pd.DataFrame, journal: pd.DataFrame, sheets: str) -> bytes:
    input_columns = _fae_input_columns(rows)
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    try:
        if sheets in {"input", "both"}:
            sheet = workbook.create_sheet("FAE_Input")
            sheet.append(input_columns)
            for record in rows.loc[:, input_columns].itertuples(index=False, name=None):
                sheet.append([_fae_excel_value(value, header) for header, value in zip(input_columns, record)])
            totals = compute_totals(rows)
            total_values = [None] * len(input_columns)
            total_values[0] = "TOTAL FAE"
            for name, key in (("Montant HT", "total_ht"), ("TVA", "total_tva"), ("TTC", "total_ttc")):
                total_values[input_columns.index(name)] = float(totals[key])
            sheet.append(total_values)
            total_row = sheet.max_row
            for column_number in range(1, len(input_columns) + 1):
                cell = sheet.cell(total_row, column_number)
                cell.font = Font(name="Calibri", bold=True, color="1A1416")
                cell.fill = PatternFill("solid", fgColor="FFF1F1")
            _fae_style_sheet(sheet, input_columns, FAE_INPUT_WIDTHS)

        if sheets in {"ecriture", "both"}:
            sheet = workbook.create_sheet("FAE_Ecriture")
            sheet.append(FAE_JOURNAL_EXPORT_COLUMNS)
            for record in journal.loc[:, FAE_JOURNAL_EXPORT_COLUMNS].itertuples(index=False, name=None):
                sheet.append([_fae_excel_value(value, header) for header, value in zip(FAE_JOURNAL_EXPORT_COLUMNS, record)])
            balance = check_balance(journal)
            total_row = sheet.max_row + 1
            total_values = [None] * len(FAE_JOURNAL_EXPORT_COLUMNS)
            total_values[0] = "TOTAL ECRITURE"
            total_values[5] = float(balance["total_debit"])
            total_values[6] = float(balance["total_credit"])
            sheet.append(total_values)
            control_values = [None] * len(FAE_JOURNAL_EXPORT_COLUMNS)
            control_values[0] = "CONTROLE EQUILIBRE"
            control_values[5] = "Oui" if balance["equilibre"] else "Non"
            control_values[6] = float(balance["ecart"])
            sheet.append(control_values)
            for row_number in (total_row, total_row + 1):
                for column_number in range(1, len(FAE_JOURNAL_EXPORT_COLUMNS) + 1):
                    cell = sheet.cell(row_number, column_number)
                    cell.font = Font(name="Calibri", bold=True, color="1A1416")
                    cell.fill = PatternFill("solid", fgColor="FFF1F1")
            _fae_style_sheet(sheet, list(FAE_JOURNAL_EXPORT_COLUMNS), FAE_JOURNAL_WIDTHS)
            # Reproduit le repérage visuel du modèle : charges/TVA en jaune,
            # compte de contrepartie 4181 en gris.
            yellow = PatternFill("solid", fgColor=FAE_YELLOW_FILL)
            grey = PatternFill("solid", fgColor=FAE_GREY_FILL)
            for row_number in range(2, total_row):
                account = str(sheet.cell(row_number, 3).value or "").strip()
                fill = grey if account == "4181" else yellow
                for column_number in range(1, len(FAE_JOURNAL_EXPORT_COLUMNS) + 1):
                    sheet.cell(row_number, column_number).fill = copy(fill)

        output = BytesIO()
        workbook.save(output)
        return output.getvalue()
    finally:
        workbook.close()


def export_fae(rows: pd.DataFrame, journal: pd.DataFrame, target_path: str | Path | BytesIO | None = None,
               *, sheets: str = "both") -> bytes | str:
    """Exporte la saisie et/ou l'écriture FAE avec validation et réouverture.

    Les avertissements sont exportables. Toute erreur bloquante portée par le
    journal interdit l'export ; l'écriture est également refusée si elle n'est
    pas équilibrée. Avec ``target_path=None``, les octets XLSX sont retournés
    pour alimenter directement un bouton Streamlit.
    """
    if sheets not in {"input", "ecriture", "both"}:
        raise FaeExportError("sheets doit valoir 'input', 'ecriture' ou 'both'.")
    if not isinstance(rows, pd.DataFrame) or not isinstance(journal, pd.DataFrame):
        raise FaeExportError("Les saisies et le journal doivent être des DataFrames.")
    if not journal_export_allowed(journal):
        raise FaeExportError("Export FAE interdit : des erreurs bloquantes doivent être corrigées.")
    if sheets in {"ecriture", "both"} and not check_balance(journal)["equilibre"]:
        raise FaeExportError("Export de l'écriture interdit : débit et crédit ne sont pas équilibrés.")
    content = _write_fae_workbook(rows, journal, sheets)
    check = openpyxl.load_workbook(BytesIO(content), data_only=False)
    try:
        expected_sheets = (["FAE_Input"] if sheets == "input" else ["FAE_Ecriture"] if sheets == "ecriture" else ["FAE_Input", "FAE_Ecriture"])
        if check.sheetnames != expected_sheets:
            raise FaeExportError("Feuilles FAE différentes après réouverture.")
        if "FAE_Input" in check.sheetnames and check["FAE_Input"].max_row != len(rows) + 2:
            raise FaeExportError("Nombre de lignes FAE_Input incorrect après réouverture.")
        if "FAE_Ecriture" in check.sheetnames and check["FAE_Ecriture"].max_row != len(journal) + 3:
            raise FaeExportError("Nombre de lignes FAE_Ecriture incorrect après réouverture.")
    finally:
        check.close()
    if target_path is None:
        return content
    if hasattr(target_path, "write"):
        target_path.write(content)
        return content
    target = Path(target_path)
    if target.suffix.lower() != ".xlsx":
        raise FaeExportError("Destination XLSX requise.")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.stem}-{uuid4().hex}.xlsx")
    try:
        temporary.write_bytes(content)
        temporary.replace(target)
    finally:
        if temporary.exists():
            temporary.unlink()
    return str(target.resolve())


# ---------------------------------------------------------------------------
# AAE workbook (task 10)
# ---------------------------------------------------------------------------
AAE_INPUT_WIDTHS = {
    "Client": 23, "Libellé facture": 72, "Montant HT": 16,
    "Code analytique": 21, "TVA %": 12, "TVA": 16, "TTC": 16,
    "N° compte": 13, "Date début": 14, "Date fin": 14,
    "Raisons": 30, "Actions": 30, "Source": 42, "Ligne fichier": 13,
}
AAE_JOURNAL_WIDTHS = {
    "Date": 14, "Code journal": 14, "Numéro de compte": 18,
    "Libellé de pièce": 18, "Libellé de ligne": 72, "Débit": 16,
    "Crédit": 16, "Famille de catégories": 25, "Catégorie": 24,
}
AAE_INPUT_MONEY = {"Montant HT", "TVA", "TTC"}
AAE_INPUT_DATES = {"Date début", "Date fin"}
AAE_INPUT_PERCENT = {"TVA %"}
AAE_JOURNAL_EXPORT_COLUMNS = JOURNAL_COLUMNS[:-1]


def _aae_excel_value(value: Any, header: str) -> Any:
    """Convertit une saisie AAE en valeur Excel native et sûre."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if header in AAE_INPUT_DATES or header == "Date":
        parsed = parse_date(value)
        return None if parsed is None else datetime.combine(parsed, datetime.min.time())
    if header in AAE_INPUT_MONEY:
        number = to_decimal(value)
        return None if number is None else float(round_money(number))
    if header in AAE_INPUT_PERCENT:
        number = to_decimal(value)
        return None if number is None else float(number)
    if isinstance(value, pd.Timestamp):
        return value.to_pydatetime()
    if isinstance(value, date) and not isinstance(value, datetime):
        return datetime.combine(value, datetime.min.time())
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, str):
        if len(value) > 32767 or _ILLEGAL_TEXT.search(value):
            raise AaeExportError(f"Texte incompatible avec Excel : {header}")
        return value
    return value


def _aae_input_columns(rows: pd.DataFrame) -> list[str]:
    missing = [column for column in AAE_COLUMNS if column not in rows.columns]
    if missing:
        raise AaeExportError(f"Colonnes AAE absentes : {missing}")
    technical = [column for column in ("Source", "Ligne fichier") if column in rows.columns]
    custom = [column for column in rows.columns
              if column not in AAE_COLUMNS and column not in {"Source", "Ligne fichier", "Statut"}]
    return [*AAE_COLUMNS, *custom, *technical]


def _aae_style_sheet(sheet, columns: list[str], widths: Mapping[str, float]) -> None:
    header_fill = PatternFill("solid", fgColor=FAE_HEADER_FILL)
    header_font = Font(name="Calibri", bold=True, color=FAE_HEADER_FONT)
    for number, header in enumerate(columns, 1):
        cell = sheet.cell(1, number)
        cell.data_type = "s"
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        sheet.column_dimensions[get_column_letter(number)].width = widths.get(header, max(14, min(72, len(str(header)) + 4)))
        for row in range(2, sheet.max_row + 1):
            body = sheet.cell(row, number)
            body.alignment = Alignment(vertical="top", wrap_text=True)
            if header in AAE_INPUT_MONEY or header in {"Débit", "Crédit", "Montant D", "Montant C"}:
                body.number_format = MONEY_FORMAT
            elif header in AAE_INPUT_PERCENT:
                body.number_format = "0.00%"
            elif header in AAE_INPUT_DATES or header == "Date":
                body.number_format = DATE_FORMAT
            if isinstance(body.value, str):
                body.data_type = "s"
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{max(1, sheet.max_row)}"
    sheet.sheet_view.showGridLines = False
    sheet.row_dimensions[1].height = 30


def _write_aae_workbook(rows: pd.DataFrame, journal: pd.DataFrame, sheets: str,
                        report: Any = None, column_labels: str = "harmonise") -> bytes:
    if column_labels not in {"harmonise", "excel"}:
        raise AaeExportError("column_labels doit valoir 'harmonise' ou 'excel'.")
    input_columns = _aae_input_columns(rows)
    journal_columns = list(AAE_JOURNAL_EXPORT_COLUMNS)
    if column_labels == "excel":
        journal_columns = ["Date", "Code journal", "Compte général", "Numéro pièce",
                           "Libellé mouvement", "Montant D", "Montant C",
                           "Famille de catégories", "Catégorie"]
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    try:
        if sheets in {"input", "both"}:
            sheet = workbook.create_sheet("AAE_Input")
            sheet.append(input_columns)
            for record in rows.loc[:, input_columns].itertuples(index=False, name=None):
                sheet.append([_aae_excel_value(value, header) for header, value in zip(input_columns, record)])
            totals = compute_totals(rows)
            values = [None] * len(input_columns)
            values[0] = "TOTAL AVOIRS À ÉTABLIR"
            for name, key in (("Montant HT", "total_ht"), ("TVA", "total_tva"), ("TTC", "total_ttc")):
                if name in input_columns:
                    values[input_columns.index(name)] = float(totals[key])
            sheet.append(values)
            total_row = sheet.max_row
            for cell in sheet[total_row]:
                cell.font = Font(name="Calibri", bold=True, color="1A1416")
                cell.fill = PatternFill("solid", fgColor="FFF1F1")
            _aae_style_sheet(sheet, input_columns, AAE_INPUT_WIDTHS)
            sheet.auto_filter.ref = f"A1:{get_column_letter(len(input_columns))}{len(rows) + 1}"

        if sheets in {"ecriture", "both"}:
            missing = [column for column in AAE_JOURNAL_EXPORT_COLUMNS if column not in journal.columns]
            if missing:
                raise AaeExportError(f"Colonnes du journal AAE absentes : {missing}")
            sheet = workbook.create_sheet("AAE_Ecriture")
            sheet.append(journal_columns)
            rename = dict(zip(AAE_JOURNAL_EXPORT_COLUMNS, journal_columns))
            for record in journal.loc[:, AAE_JOURNAL_EXPORT_COLUMNS].itertuples(index=False, name=None):
                sheet.append([_aae_excel_value(value, rename[header]) for header, value in zip(AAE_JOURNAL_EXPORT_COLUMNS, record)])
            balance = check_balance(journal)
            total_row = sheet.max_row + 1
            total_values = [None] * len(journal_columns)
            total_values[0] = "TOTAL ECRITURE"
            total_values[5] = float(balance["total_debit"])
            total_values[6] = float(balance["total_credit"])
            sheet.append(total_values)
            control_values = [None] * len(journal_columns)
            control_values[0] = "CONTROLE EQUILIBRE"
            control_values[5] = "Oui" if balance["equilibre"] else "Non"
            control_values[6] = float(balance["ecart"])
            sheet.append(control_values)
            for row_number in (total_row, total_row + 1):
                for cell in sheet[row_number]:
                    cell.font = Font(name="Calibri", bold=True, color="1A1416")
                    cell.fill = PatternFill("solid", fgColor="FFF1F1")
            _aae_style_sheet(sheet, journal_columns, {**AAE_JOURNAL_WIDTHS, "Compte général": 18,
                                                        "Numéro pièce": 18, "Libellé mouvement": 72,
                                                        "Montant D": 16, "Montant C": 16})
            yellow = PatternFill("solid", fgColor=FAE_YELLOW_FILL)
            grey = PatternFill("solid", fgColor=FAE_GREY_FILL)
            sheet.auto_filter.ref = f"A1:I{len(journal) + 1}"
            for row_number in range(2, total_row):
                account = str(sheet.cell(row_number, 3).value or "").strip()
                fill = grey if account == "419800" else yellow
                for cell in sheet[row_number]:
                    cell.fill = copy(fill)

        if sheets == "both" and report is not None:
            sheet = workbook.create_sheet("AAE_Import_Rapport")
            sheet.append(["Élément", "Valeur"])
            for key, value in _pca_report_rows(report):
                sheet.append([key, value])
            _aae_style_sheet(sheet, ["Élément", "Valeur"], {"Élément": 25, "Valeur": 100})
        output = BytesIO()
        workbook.save(output)
        return output.getvalue()
    finally:
        workbook.close()


def export_aae(rows: pd.DataFrame, journal: pd.DataFrame, target_path: str | Path | BytesIO | None = None,
               *, sheets: str = "both", report: Any = None,
               column_labels: str = "harmonise") -> bytes | str:
    """Exporte AAE_Input, AAE_Ecriture et le rapport optionnel, après contrôles."""
    if sheets not in {"input", "ecriture", "both"}:
        raise AaeExportError("sheets doit valoir 'input', 'ecriture' ou 'both'.")
    if not isinstance(rows, pd.DataFrame) or not isinstance(journal, pd.DataFrame):
        raise AaeExportError("Les saisies et le journal AAE doivent être des DataFrames.")
    if rows.columns.duplicated().any() or journal.columns.duplicated().any():
        raise AaeExportError("Colonnes dupliquées : corrigez la structure avant export.")
    missing = set(AAE_JOURNAL_EXPORT_COLUMNS) - set(journal.columns)
    if missing:
        raise AaeExportError(f"Colonnes du journal AAE absentes : {sorted(missing)}")
    if "export_allowed" not in journal.attrs:
        raise AaeExportError("Journal non validé : recalculer et valider les saisies avant export.")
    if bool(journal.attrs.get("has_blocking", False)) or not bool(journal.attrs.get("export_allowed", True)):
        raise AaeExportError("Export AAE interdit : des erreurs bloquantes doivent être corrigées.")
    for number, row in enumerate(journal.to_dict("records"), 1):
        try:
            _date(row["Date"])
            for field in ("Débit", "Crédit"):
                if row[field] is not None and not pd.isna(row[field]):
                    value = _number(row[field])
                    if value < 0 or value != round_money(value):
                        raise ValueError("Montant négatif ou non arrondi au centime")
        except (ValueError, TypeError) as exc:
            raise AaeExportError(f"Écriture AAE ligne {number} invalide : {exc}") from exc
    if sheets in {"ecriture", "both"} and not check_balance(journal)["equilibre"]:
        raise AaeExportError("Export de l'écriture AAE interdit : débit et crédit ne sont pas équilibrés.")
    content = _write_aae_workbook(rows, journal, sheets, report, column_labels)
    check = openpyxl.load_workbook(BytesIO(content), data_only=False)
    try:
        expected = (["AAE_Input"] if sheets == "input" else ["AAE_Ecriture"] if sheets == "ecriture" else ["AAE_Input", "AAE_Ecriture"] + (["AAE_Import_Rapport"] if report is not None else []))
        if check.sheetnames != expected:
            raise AaeExportError("Feuilles AAE différentes après réouverture.")
        if "AAE_Input" in check.sheetnames and check["AAE_Input"].max_row != len(rows) + 2:
            raise AaeExportError("Nombre de lignes AAE_Input incorrect après réouverture.")
        if "AAE_Ecriture" in check.sheetnames and check["AAE_Ecriture"].max_row != len(journal) + 3:
            raise AaeExportError("Nombre de lignes AAE_Ecriture incorrect après réouverture.")
    finally:
        check.close()
    if target_path is None:
        return content
    if hasattr(target_path, "write"):
        target_path.write(content)
        return content
    target = Path(target_path)
    if target.suffix.lower() != ".xlsx":
        raise AaeExportError("Destination XLSX requise.")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.stem}-{uuid4().hex}.xlsx")
    try:
        temporary.write_bytes(content)
        temporary.replace(target)
    finally:
        if temporary.exists():
            temporary.unlink()
    return str(target.resolve())


# ---------------------------------------------------------------------------
# PCA workbook (task 10)
# ---------------------------------------------------------------------------
PCA_JOURNAL_EXPORT_COLUMNS = PCA_JOURNAL_COLUMNS[:-1]
PCA_PERCENT_COLUMNS = {"Prorata"}
PCA_MONEY_COLUMNS = {"Montant HT", "CA P/L", "PCA bilan", "Débit", "Crédit"}
PCA_DATE_COLUMNS = {"Date", "Date début", "Date fin"}
PCA_INPUT_WIDTHS = {
    "Client": 23, "N° facture": 20, "Montant HT": 16, "Code analytique": 21,
    "Date début": 14, "Date fin": 14, "Jours": 10, "Prorata": 12,
    "CA P/L": 16, "PCA bilan": 16, "Compte": 13, "Source": 42, "Ligne fichier": 13,
}
PCA_JOURNAL_WIDTHS = {
    "Date": 14, "Code journal": 14, "Numéro de compte": 18, "Libellé de pièce": 18,
    "Libellé de ligne": 72, "Débit": 16, "Crédit": 16,
    "Famille de catégories": 25, "Catégorie": 24,
}


def _pca_excel_value(value: Any, header: str) -> Any:
    """Convertit une valeur PCA sans laisser Excel l'interpréter comme formule."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if header in PCA_DATE_COLUMNS:
        parsed = parse_date(value)
        if parsed is None:
            return None
        return datetime.combine(parsed, datetime.min.time())
    if header in PCA_MONEY_COLUMNS:
        number = to_decimal(value)
        return None if number is None else float(round_money(number))
    if header in PCA_PERCENT_COLUMNS:
        number = to_decimal(value)
        return None if number is None else float(number)
    if isinstance(value, pd.Timestamp):
        return value.to_pydatetime()
    if isinstance(value, date) and not isinstance(value, datetime):
        return datetime.combine(value, datetime.min.time())
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, str):
        if len(value) > 32767 or _ILLEGAL_TEXT.search(value):
            raise PcaExportError(f"Texte incompatible avec Excel : {header}")
        return value
    return value


def _pca_input_columns(rows: pd.DataFrame) -> list[str]:
    if not isinstance(rows, pd.DataFrame):
        raise PcaExportError("Les saisies PCA doivent être un DataFrame.")
    # Source et Ligne fichier sont ajoutés par l'import, mais restent
    # facultatifs pour une saisie manuelle ou un DataFrame issu du moteur.
    missing = [column for column in PCA_ALL_COLUMNS if column not in rows.columns and column not in {"Source", "Ligne fichier"}]
    if missing:
        raise PcaExportError(f"Colonnes PCA absentes : {missing}")
    # Les colonnes métier ajoutées par l'utilisateur restent dans PCA_Input,
    # dans leur ordre d'origine, mais ne sont jamais copiées dans l'écriture.
    return [*PCA_ALL_COLUMNS[:-2], *[column for column in rows.columns if column not in PCA_ALL_COLUMNS], *PCA_ALL_COLUMNS[-2:]]


def _pca_style_sheet(sheet, columns: list[str], widths: Mapping[str, float]) -> None:
    header_fill = PatternFill("solid", fgColor=FAE_HEADER_FILL)
    header_font = Font(name="Calibri", bold=True, color=FAE_HEADER_FONT)
    for number, header in enumerate(columns, 1):
        cell = sheet.cell(1, number)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        sheet.column_dimensions[get_column_letter(number)].width = widths.get(header, max(14, min(45, len(str(header)) + 4)))
        for row in range(2, sheet.max_row + 1):
            body = sheet.cell(row, number)
            body.alignment = Alignment(vertical="top", wrap_text=True)
            if header in PCA_MONEY_COLUMNS:
                body.number_format = MONEY_FORMAT
            elif header in PCA_PERCENT_COLUMNS:
                body.number_format = "0.00%"
            elif header in PCA_DATE_COLUMNS:
                body.number_format = DATE_FORMAT
            # A source value beginning with =, +, - or @ is explicitly text.
            if isinstance(body.value, str):
                body.data_type = "s"
    sheet.freeze_panes = "A2"
    if sheet.max_column:
        sheet.auto_filter.ref = f"A1:{get_column_letter(sheet.max_column)}{max(1, sheet.max_row)}"
    sheet.sheet_view.showGridLines = False
    sheet.row_dimensions[1].height = 30


def _pca_report_rows(report: Any) -> list[tuple[str, Any]]:
    """Transforme un DetectionResult ou un mapping en rapport lisible."""
    if report is None:
        return []
    if isinstance(report, Mapping):
        rows: list[tuple[str, Any]] = []
        for key, value in report.items():
            if isinstance(value, (list, tuple, dict)):
                value = str(value)
            rows.append((str(key), value))
        return rows
    rows = []
    for attr in ("source_name", "sheet_name", "header_row", "mapping", "confidence", "ignored_rows", "alerts"):
        if hasattr(report, attr):
            value = getattr(report, attr)
            rows.append((attr, str(value) if isinstance(value, (Mapping, list, tuple)) else value))
    return rows


def _write_pca_workbook(rows: pd.DataFrame, journal: pd.DataFrame, sheets: str, report: Any = None) -> bytes:
    input_columns = _pca_input_columns(rows)
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    try:
        if sheets in {"input", "both"}:
            sheet = workbook.create_sheet("PCA_Input")
            sheet.append(input_columns)
            for record in rows.loc[:, input_columns].itertuples(index=False, name=None):
                values = [_pca_excel_value(value, header) for header, value in zip(input_columns, record)]
                sheet.append(values)
            totals = compute_pca_totals(rows)
            total_values = [None] * len(input_columns)
            total_values[0] = "TOTAL PCA"
            for name, key in (("Montant HT", "total_ht"), ("CA P/L", "total_ca"), ("PCA bilan", "total_pca")):
                if name in input_columns:
                    total_values[input_columns.index(name)] = float(totals[key])
            sheet.append(total_values)
            total_row = sheet.max_row
            for cell in sheet[total_row]:
                cell.font = Font(name="Calibri", bold=True, color="1A1416")
                cell.fill = PatternFill("solid", fgColor="FFF1F1")
            _pca_style_sheet(sheet, input_columns, PCA_INPUT_WIDTHS)

        if sheets in {"ecriture", "both"}:
            missing = [column for column in PCA_JOURNAL_EXPORT_COLUMNS if column not in journal.columns]
            if missing:
                raise PcaExportError(f"Colonnes du journal PCA absentes : {missing}")
            sheet = workbook.create_sheet("PCA_Ecriture")
            sheet.append(PCA_JOURNAL_EXPORT_COLUMNS)
            for record in journal.loc[:, PCA_JOURNAL_EXPORT_COLUMNS].itertuples(index=False, name=None):
                sheet.append([_pca_excel_value(value, header) for header, value in zip(PCA_JOURNAL_EXPORT_COLUMNS, record)])
            balance = check_balance(journal)
            total_row = sheet.max_row + 1
            totals_row = [None] * len(PCA_JOURNAL_EXPORT_COLUMNS)
            totals_row[0] = "TOTAL ECRITURE"
            totals_row[5] = float(balance["total_debit"])
            totals_row[6] = float(balance["total_credit"])
            sheet.append(totals_row)
            control_row = [None] * len(PCA_JOURNAL_EXPORT_COLUMNS)
            control_row[0] = "CONTROLE EQUILIBRE"
            control_row[5] = "Oui" if balance["equilibre"] else "Non"
            control_row[6] = float(balance["ecart"])
            sheet.append(control_row)
            for row_number in (total_row, total_row + 1):
                for cell in sheet[row_number]:
                    cell.font = Font(name="Calibri", bold=True, color="1A1416")
                    cell.fill = PatternFill("solid", fgColor="FFF1F1")
            _pca_style_sheet(sheet, list(PCA_JOURNAL_EXPORT_COLUMNS), PCA_JOURNAL_WIDTHS)
            yellow = PatternFill("solid", fgColor=FAE_YELLOW_FILL)
            grey = PatternFill("solid", fgColor=FAE_GREY_FILL)
            for row_number in range(2, total_row):
                account = str(sheet.cell(row_number, 3).value or "").strip()
                fill = grey if account == "4871" else yellow
                for cell in sheet[row_number]:
                    cell.fill = copy(fill)

        if sheets == "both" and report is not None:
            sheet = workbook.create_sheet("PCA_Import_Rapport")
            sheet.append(["Élément", "Valeur"])
            for key, value in _pca_report_rows(report):
                sheet.append([key, value])
            _pca_style_sheet(sheet, ["Élément", "Valeur"], {"Élément": 25, "Valeur": 100})
        output = BytesIO()
        workbook.save(output)
        return output.getvalue()
    finally:
        workbook.close()


def export_pca(rows: pd.DataFrame, journal: pd.DataFrame, target_path: str | Path | BytesIO | None = None,
               *, sheets: str = "both", report: Any = None) -> bytes | str:
    """Exporte PCA_Input, PCA_Ecriture et éventuellement PCA_Import_Rapport.

    Toute erreur bloquante ou tout déséquilibre interdit l'export complet :
    aucune saisie partielle n'est publiée par inadvertance.
    """
    if sheets not in {"input", "ecriture", "both"}:
        raise PcaExportError("sheets doit valoir 'input', 'ecriture' ou 'both'.")
    if not isinstance(rows, pd.DataFrame) or not isinstance(journal, pd.DataFrame):
        raise PcaExportError("Les saisies et le journal PCA doivent être des DataFrames.")
    rows = rows.copy(deep=True)
    for column in ("Source", "Ligne fichier"):
        if column not in rows.columns:
            rows[column] = None
    if not bool(journal.attrs.get("export_allowed", True)) or bool(journal.attrs.get("has_blocking", False)):
        raise PcaExportError("Export PCA interdit : des erreurs bloquantes doivent être corrigées.")
    balance = check_balance(journal)
    if sheets in {"ecriture", "both"} and not balance["equilibre"]:
        raise PcaExportError("Export de l'écriture PCA interdit : débit et crédit ne sont pas équilibrés.")
    content = _write_pca_workbook(rows, journal, sheets, report)
    check = openpyxl.load_workbook(BytesIO(content), data_only=False)
    try:
        expected = ["PCA_Input"] if sheets == "input" else ["PCA_Ecriture"] if sheets == "ecriture" else ["PCA_Input", "PCA_Ecriture"] + (["PCA_Import_Rapport"] if report is not None else [])
        if check.sheetnames != expected:
            raise PcaExportError("Feuilles PCA différentes après réouverture.")
        if "PCA_Input" in check.sheetnames and check["PCA_Input"].max_row != len(rows) + 2:
            raise PcaExportError("Nombre de lignes PCA_Input incorrect après réouverture.")
        if "PCA_Ecriture" in check.sheetnames and check["PCA_Ecriture"].max_row != len(journal) + 3:
            raise PcaExportError("Nombre de lignes PCA_Ecriture incorrect après réouverture.")
    finally:
        check.close()
    if target_path is None:
        return content
    if hasattr(target_path, "write"):
        target_path.write(content)
        return content
    target = Path(target_path)
    if target.suffix.lower() != ".xlsx":
        raise PcaExportError("Destination XLSX requise.")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.stem}-{uuid4().hex}.xlsx")
    try:
        temporary.write_bytes(content)
        temporary.replace(target)
    finally:
        if temporary.exists():
            temporary.unlink()
    return str(target.resolve())



def _cca_excel_value(value: Any, header: str) -> Any:
    """Convertit une valeur CCA en type Excel natif, sans exécuter de formule."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if header in CCA_MONEY_COLUMNS:
        number = to_decimal(value)
        return None if number is None else float(round_money(number))
    if header == "Prorata":
        number = to_decimal(value)
        return None if number is None else float(number)
    if header in {"Jours période", "Jours restants", "Ligne fichier"}:
        number = to_decimal(value)
        return None if number is None else int(number)
    if header in {"Date début", "Date fin"} and isinstance(value, (date, datetime, pd.Timestamp)):
        return pd.Timestamp(value).to_pydatetime()
    # Date facture accepts the literal FNP but real dates stay typed.
    if header == "Date facture" and isinstance(value, (date, datetime, pd.Timestamp)):
        return pd.Timestamp(value).to_pydatetime()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, str):
        if _ILLEGAL_TEXT.search(value):
            raise CcaExportError(f"Texte incompatible avec Excel : {header}")
        return value
    return value


def _cca_style_sheet(sheet, columns: list[str], widths: tuple[float, ...]) -> None:
    fill = PatternFill("solid", fgColor=CCA_HEADER_FILL)
    font = Font(name="Calibri", bold=True, color=CCA_HEADER_FONT)
    for number, header in enumerate(columns, 1):
        cell = sheet.cell(1, number)
        cell.fill, cell.font = fill, font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        sheet.column_dimensions[get_column_letter(number)].width = widths[number - 1] if number <= len(widths) else max(14, min(45, len(str(header)) + 4))
        for row in range(2, sheet.max_row + 1):
            body = sheet.cell(row, number)
            body.alignment = Alignment(vertical="top", wrap_text=True)
            if header in CCA_MONEY_COLUMNS:
                body.number_format = MONEY_FORMAT
            elif header == "Prorata":
                body.number_format = "0.00%"
            elif header in {"Date début", "Date fin", "Date facture"}:
                body.number_format = DATE_FORMAT
    sheet.freeze_panes = "A2"
    sheet.sheet_view.showGridLines = False
    sheet.row_dimensions[1].height = 30


def _cca_report_rows(report: Any) -> list[tuple[str, Any]]:
    if not report:
        return []
    if isinstance(report, Mapping):
        result: list[tuple[str, Any]] = []
        for key, value in report.items():
            if isinstance(value, (list, tuple, dict)):
                value = str(value)
            result.append((str(key), value))
        return result
    return [("Rapport", str(report))]


def _write_cca_workbook(rows: pd.DataFrame, journal: pd.DataFrame, sheets: str, report: Any = None) -> bytes:
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    try:
        if sheets in {"input", "both"}:
            missing = [column for column in CCA_ALL_COLUMNS if column not in rows.columns]
            if missing:
                raise CcaExportError(f"Colonnes CCA absentes : {missing}")
            sheet = workbook.create_sheet("CCA_Input")
            columns = list(CCA_ALL_COLUMNS)
            sheet.append(columns)
            for record in rows.loc[:, columns].itertuples(index=False, name=None):
                values = [_cca_excel_value(value, header) for header, value in zip(columns, record)]
                sheet.append(values)
                for cell in sheet[sheet.max_row]:
                    if isinstance(cell.value, str):
                        cell.data_type = "s"
            totals = {"Montant HT": Decimal("0"), "CCA": Decimal("0"), "Charge de l'exercice": Decimal("0")}
            for _, record in rows.iterrows():
                for key in totals:
                    number = to_decimal(record.get(key))
                    if number is not None:
                        totals[key] += number
            total_values = [None] * len(columns)
            total_values[0] = "TOTAL CHARGES CONSTATÉES D’AVANCE"
            for key, value in totals.items():
                total_values[columns.index(key)] = float(round_money(value))
            sheet.append(total_values)
            total_row = sheet.max_row
            _cca_style_sheet(sheet, columns, CCA_INPUT_WIDTHS)
            sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{total_row - 1}"
            for cell in sheet[total_row]:
                cell.font = Font(name="Calibri", bold=True, color="1A1416")
                cell.fill = PatternFill("solid", fgColor="FFF2CC")

        if sheets in {"ecriture", "both"}:
            missing = [column for column in CCA_JOURNAL_EXPORT_COLUMNS if column not in journal.columns]
            if missing:
                raise CcaExportError(f"Colonnes du journal CCA absentes : {missing}")
            sheet = workbook.create_sheet("CCA_Ecriture")
            columns = list(CCA_JOURNAL_EXPORT_COLUMNS)
            sheet.append(columns)
            for record in journal.loc[:, columns].itertuples(index=False, name=None):
                values = [_cca_excel_value(value, header) for header, value in zip(columns, record)]
                sheet.append(values)
                for cell in sheet[sheet.max_row]:
                    if isinstance(cell.value, str):
                        cell.data_type = "s"
            balance = check_cca_balance(journal)
            total_row = sheet.max_row + 1
            total_values = [None] * len(columns)
            total_values[0] = "TOTAL ECRITURE"
            total_values[5], total_values[6] = float(balance["total_debit"]), float(balance["total_credit"])
            sheet.append(total_values)
            control_values = [None] * len(columns)
            control_values[0] = "CONTROLE EQUILIBRE"
            control_values[5] = "Oui" if balance["equilibre"] else "Non"
            control_values[6] = float(balance["ecart"])
            sheet.append(control_values)
            _cca_style_sheet(sheet, columns, CCA_JOURNAL_WIDTHS)
            sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{total_row - 1}"
            yellow, grey = PatternFill("solid", fgColor=FAE_YELLOW_FILL), PatternFill("solid", fgColor=FAE_GREY_FILL)
            for row_number in range(2, total_row):
                fill = grey if str(sheet.cell(row_number, 3).value or "").strip() == "486" else yellow
                for cell in sheet[row_number]:
                    cell.fill = copy(fill)
            for row_number in (total_row, total_row + 1):
                for cell in sheet[row_number]:
                    cell.font = Font(name="Calibri", bold=True, color="1A1416")
                    cell.fill = PatternFill("solid", fgColor="FFF2CC")

        if sheets == "both" and report is not None:
            sheet = workbook.create_sheet("CCA_Import_Rapport")
            sheet.append(["Élément", "Valeur"])
            for key, value in _cca_report_rows(report):
                sheet.append([key, value])
            _cca_style_sheet(sheet, ["Élément", "Valeur"], (25, 100))
            sheet.auto_filter.ref = f"A1:B{sheet.max_row}"
        output = BytesIO()
        workbook.save(output)
        return output.getvalue()
    finally:
        workbook.close()


def export_cca(rows: pd.DataFrame, journal: pd.DataFrame, target_path: str | Path | BytesIO | None = None,
               *, sheets: str = "both", report: Any = None) -> bytes | str:
    """Exporte les saisies CCA, le journal ou les deux après contrôles."""
    if sheets not in {"input", "ecriture", "both"}:
        raise CcaExportError("sheets doit valoir 'input', 'ecriture' ou 'both'.")
    if not isinstance(rows, pd.DataFrame) or not isinstance(journal, pd.DataFrame):
        raise CcaExportError("Les saisies et le journal CCA doivent être des DataFrames.")
    if sheets in {"ecriture", "both"}:
        if not bool(journal.attrs.get("export_allowed", True)) or bool(journal.attrs.get("has_blocking", False)):
            raise CcaExportError("Export CCA interdit : des erreurs bloquantes doivent être corrigées.")
        if not check_cca_balance(journal)["equilibre"]:
            raise CcaExportError("Export de l'écriture CCA interdit : débit et crédit ne sont pas équilibrés.")
    content = _write_cca_workbook(rows.copy(deep=True), journal.copy(deep=True), sheets, report)
    check = openpyxl.load_workbook(BytesIO(content), data_only=False)
    try:
        expected = (["CCA_Input"] if sheets == "input" else ["CCA_Ecriture"] if sheets == "ecriture" else ["CCA_Input", "CCA_Ecriture"] + (["CCA_Import_Rapport"] if report is not None else []))
        if check.sheetnames != expected:
            raise CcaExportError("Feuilles CCA différentes après réouverture.")
        if "CCA_Input" in check.sheetnames and check["CCA_Input"].max_row != len(rows) + 2:
            raise CcaExportError("Nombre de lignes CCA_Input incorrect après réouverture.")
        if "CCA_Ecriture" in check.sheetnames and check["CCA_Ecriture"].max_row != len(journal) + 3:
            raise CcaExportError("Nombre de lignes CCA_Ecriture incorrect après réouverture.")
    finally:
        check.close()
    if target_path is None:
        return content
    if hasattr(target_path, "write"):
        target_path.write(content)
        return content
    target = Path(target_path)
    if target.suffix.lower() != ".xlsx":
        raise CcaExportError("Destination XLSX requise.")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.stem}-{uuid4().hex}.xlsx")
    try:
        temporary.write_bytes(content)
        temporary.replace(target)
    finally:
        if temporary.exists():
            temporary.unlink()
    return str(target.resolve())


# ---------------------------------------------------------------------------
# FNP workbook (task 10)
# ---------------------------------------------------------------------------
def _fnp_excel_value(value: Any, header: str) -> Any:
    """Convertit les valeurs FNP en types Excel natifs et bloque les textes dangereux."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if header == "Date":
        parsed = parse_date(value)
        return None if parsed is None else datetime.combine(parsed, datetime.min.time())
    if header in FNP_INPUT_MONEY or header in {"Débit", "Crédit"}:
        number = to_decimal(value)
        return None if number is None else float(round_money(number))
    if header in FNP_INPUT_PERCENT:
        number = to_decimal(value)
        return None if number is None else float(number / Decimal("100"))
    if header in {"N° compte", "Numéro de compte", "Calcul HT"}:
        return str(value)
    if header in {"Ligne source", "Ligne fichier"}:
        number = to_decimal(value)
        return None if number is None else int(number)
    if isinstance(value, (date, datetime, pd.Timestamp)):
        return pd.Timestamp(value).to_pydatetime()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, str):
        if len(value) > 32767 or _ILLEGAL_TEXT.search(value):
            raise FnpExportError(f"Texte incompatible avec Excel : {header}")
        return value
    return value


def _fnp_style_sheet(sheet, columns: list[str], widths: Mapping[str, float]) -> None:
    fill = PatternFill("solid", fgColor=FAE_HEADER_FILL)
    font = Font(name="Calibri", bold=True, color=FAE_HEADER_FONT)
    for number, header in enumerate(columns, 1):
        cell = sheet.cell(1, number)
        cell.fill, cell.font = fill, font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        sheet.column_dimensions[get_column_letter(number)].width = widths.get(header, max(14, min(60, len(str(header)) + 4)))
        for row in range(2, sheet.max_row + 1):
            body = sheet.cell(row, number)
            body.alignment = Alignment(vertical="top", wrap_text=True)
            if header in FNP_INPUT_MONEY or header in {"Débit", "Crédit"}:
                body.number_format = MONEY_FORMAT
            elif header in FNP_INPUT_PERCENT:
                body.number_format = "0.00%"
            elif header == "Date":
                body.number_format = "dd/mm/yyyy"
            elif header in {"N° compte", "Numéro de compte", "Calcul HT"}:
                body.number_format = "@"
    sheet.freeze_panes = "A2"
    sheet.sheet_view.showGridLines = False
    sheet.row_dimensions[1].height = 30


def _fnp_report_rows(report: Any) -> list[tuple[str, Any]]:
    if not report:
        return []
    if isinstance(report, Mapping):
        result = []
        for key, value in report.items():
            if isinstance(value, (dict, list, tuple)):
                value = str(value)
            result.append((str(key), value))
        return result
    return [("Rapport", str(report))]


def _write_fnp_workbook(rows: pd.DataFrame, journal: pd.DataFrame, sheets: str, report: Any = None) -> bytes:
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    try:
        if sheets in {"input", "both"}:
            missing = [column for column in FNP_ALL_COLUMNS if column not in rows.columns]
            if missing:
                raise FnpExportError(f"Colonnes FNP absentes : {missing}")
            sheet = workbook.create_sheet("FNP_Input")
            custom = [column for column in rows if column not in FNP_ALL_COLUMNS and column != "Sélection"]
            columns = [*FNP_COLUMNS, *custom, "Source", "Ligne fichier", "Statut"]
            sheet.append(columns)
            for record in rows.loc[:, columns].itertuples(index=False, name=None):
                values = [_fnp_excel_value(value, header) for header, value in zip(columns, record)]
                sheet.append(values)
                for cell in sheet[sheet.max_row]:
                    if isinstance(cell.value, str):
                        cell.data_type = "s"
            totals = {key: Decimal("0") for key in ("Montant HT", "TVA", "TTC")}
            for _, record in rows.iterrows():
                for key in totals:
                    number = to_decimal(record.get(key))
                    if number is not None:
                        totals[key] += number
            total_values = [None] * len(columns)
            total_values[0] = "TOTAL FACTURES NON PARVENUES"
            for key, value in totals.items():
                total_values[columns.index(key)] = float(round_money(value))
            sheet.append(total_values)
            total_row = sheet.max_row
            _fnp_style_sheet(sheet, columns, FNP_INPUT_WIDTHS)
            sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{total_row - 1}"
            for cell in sheet[total_row]:
                cell.font = Font(name="Calibri", bold=True, color="1A1416")
                cell.fill = PatternFill("solid", fgColor=FAE_YELLOW_FILL)

        if sheets in {"ecriture", "both"}:
            missing = [column for column in FNP_JOURNAL_EXPORT_COLUMNS if column not in journal.columns]
            if missing:
                raise FnpExportError(f"Colonnes du journal FNP absentes : {missing}")
            sheet = workbook.create_sheet("FNP_Ecriture")
            columns = list(FNP_JOURNAL_EXPORT_COLUMNS)
            sheet.append(columns)
            for record in journal.loc[:, columns].itertuples(index=False, name=None):
                values = [_fnp_excel_value(value, header) for header, value in zip(columns, record)]
                sheet.append(values)
                for cell in sheet[sheet.max_row]:
                    if isinstance(cell.value, str):
                        cell.data_type = "s"
            balance = check_fnp_balance(journal)
            total_row = sheet.max_row + 1
            total_values = [None] * len(columns)
            total_values[0] = "TOTAL ECRITURE"
            total_values[5], total_values[6] = float(balance["total_debit"]), float(balance["total_credit"])
            sheet.append(total_values)
            control_values = [None] * len(columns)
            control_values[0] = "CONTROLE EQUILIBRE"
            control_values[5] = "Oui" if balance["equilibre"] else "Non"
            control_values[6] = float(balance["ecart"])
            sheet.append(control_values)
            _fnp_style_sheet(sheet, columns, FNP_JOURNAL_WIDTHS)
            sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{total_row - 1}"
            yellow = PatternFill("solid", fgColor=FAE_YELLOW_FILL)
            grey = PatternFill("solid", fgColor=FAE_GREY_FILL)
            for row_number in range(2, total_row):
                account = str(sheet.cell(row_number, 3).value or "").strip()
                fill = grey if account in {"4081", "445860"} else yellow
                for cell in sheet[row_number]:
                    cell.fill = fill
            for row_number in (total_row, total_row + 1):
                for cell in sheet[row_number]:
                    cell.font = Font(name="Calibri", bold=True, color="1A1416")
                    cell.fill = PatternFill("solid", fgColor=FAE_YELLOW_FILL)

        if sheets == "both" and report is not None:
            sheet = workbook.create_sheet("FNP_Import_Rapport")
            sheet.append(["Élément", "Valeur"])
            for key, value in _fnp_report_rows(report):
                sheet.append([_fnp_excel_value(str(key), "Élément"), _fnp_excel_value(value, "Valeur")])
                for cell in sheet[sheet.max_row]:
                    if isinstance(cell.value, str):
                        cell.data_type = "s"
            _fnp_style_sheet(sheet, ["Élément", "Valeur"], {"Élément": 28, "Valeur": 110})
            sheet.auto_filter.ref = f"A1:B{sheet.max_row}"
        output = BytesIO()
        workbook.save(output)
        return output.getvalue()
    finally:
        workbook.close()


def export_fnp(rows: pd.DataFrame, journal: pd.DataFrame, target_path: str | Path | BytesIO | None = None,
               *, sheets: str = "both", report: Any = None) -> bytes | str:
    """Exporte la saisie FNP, le journal ou les deux après contrôles."""
    if sheets not in {"input", "ecriture", "both"}:
        raise FnpExportError("sheets doit valoir 'input', 'ecriture' ou 'both'.")
    if not isinstance(rows, pd.DataFrame) or not isinstance(journal, pd.DataFrame):
        raise FnpExportError("Les saisies et le journal FNP doivent être des DataFrames.")
    if rows.columns.duplicated().any() or journal.columns.duplicated().any():
        raise FnpExportError("Colonnes dupliquées : corrigez la structure avant export.")
    if sheets in {"ecriture", "both"}:
        if not set(FNP_JOURNAL_EXPORT_COLUMNS).issubset(journal.columns):
            raise FnpExportError("Colonnes obligatoires du journal FNP absentes.")
        if "export_allowed" not in journal.attrs:
            raise FnpExportError("Journal FNP non validé : recalculez la saisie avant export.")
        if not fnp_journal_export_allowed(journal) or bool(journal.attrs.get("has_blocking", False)):
            raise FnpExportError("Export FNP interdit : des erreurs bloquantes doivent être corrigées.")
        if not check_fnp_balance(journal)["equilibre"]:
            raise FnpExportError("Export de l'écriture FNP interdit : débit et crédit ne sont pas équilibrés.")
    content = _write_fnp_workbook(rows.copy(deep=True), journal.copy(deep=True), sheets, report)
    check = openpyxl.load_workbook(BytesIO(content), data_only=False)
    try:
        expected = (["FNP_Input"] if sheets == "input" else ["FNP_Ecriture"] if sheets == "ecriture" else ["FNP_Input", "FNP_Ecriture"] + (["FNP_Import_Rapport"] if report is not None else []))
        if check.sheetnames != expected:
            raise FnpExportError("Feuilles FNP différentes après réouverture.")
        if "FNP_Input" in check.sheetnames and check["FNP_Input"].max_row != len(rows) + 2:
            raise FnpExportError("Nombre de lignes FNP_Input incorrect après réouverture.")
        if "FNP_Ecriture" in check.sheetnames and check["FNP_Ecriture"].max_row != len(journal) + 3:
            raise FnpExportError("Nombre de lignes FNP_Ecriture incorrect après réouverture.")
    finally:
        check.close()
    if target_path is None:
        return content
    if hasattr(target_path, "write"):
        target_path.write(content)
        return content
    target = Path(target_path)
    if target.suffix.lower() != ".xlsx":
        raise FnpExportError("Destination XLSX requise.")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.stem}-{uuid4().hex}.xlsx")
    try:
        temporary.write_bytes(content)
        temporary.replace(target)
    finally:
        if temporary.exists():
            temporary.unlink()
    return str(target.resolve())


def export_forecast(forecast: Mapping[str, Any], output_path: str | Path | None = None, *,
                    reference_path: str | Path | None = None) -> dict[str, Any]:
    """Return path/errors/warnings/metadata; publish only after successful reopen.

    Incomplete real MRR results are rejected. Complete zero-amount results are
    valid and yield three header-only sheets with an EMPTY_FORECAST warning.
    Existing output files remain untouched on validation or verification failure.
    """
    result = dict(path=None, errors=validate_forecast_export(forecast), warnings=[], metadata={"verified": False})
    if result["errors"]:
        return result
    target = Path(output_path) if output_path is not None else DEFAULT_OUTPUT
    # L'application n'utilise aucun modèle externe. Un appel API peut toujours
    # demander explicitement un modèle personnalisé (compatibilité existante).
    reference = Path(reference_path) if reference_path is not None else None
    if target.suffix.lower() != ".xlsx" or (reference is not None and target.resolve() == reference.resolve()):
        result["errors"].append(_error("INVALID_PATH", "Destination XLSX distincte du modèle requise."))
        return result
    temporary = None
    try:
        rows = _rows(forecast)
        styles = _reference_styles(reference, list(rows)) if reference is not None else _builtin_styles(list(rows))
        if not any(rows.values()):
            result["warnings"].append(dict(code="EMPTY_FORECAST", severity="WARNING", message="Aucune ligne facturable : export des en-têtes uniquement."))
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name("." + target.stem + "-" + uuid4().hex + ".xlsx")
        _write(temporary, rows, styles)
        _verify(temporary, rows)
        temporary.replace(target)
        result["path"] = str(target.resolve())
        result["metadata"] = dict(verified=True, rows={sheet_name(s): len(r) for s, r in rows.items()},
                                  columns=list(EXPORT_COLUMNS), source_sha256=forecast["metadata"].get("source_sha256"))
    except (OSError, ValueError, TypeError, KeyError, BadZipFile, openpyxl.utils.exceptions.InvalidFileException) as exc:
        result["errors"].append(_error("EXPORT_FAILED", str(exc)))
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()
    return result


def sheet_name(scenario: str) -> str:
    """Feuille d'un scénario dans le classeur exporté : ForecastBC, ForecastMC…"""
    return f"Forecast{scenario}"

