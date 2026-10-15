"""Read Opencell's block-based MRR report without applying billing rules.

``load_mrr(path)`` returns data, raw_data, errors, warnings and metadata.
data has one observation per source detail row and month, including zeroes
and invalid observations (nullable amount/date). Always check errors before
consuming data. Opening/Closing are source roles, not inferred sales movements.
Formula results are cached Excel values: no formula evaluation is performed.
Only the audited XLSX report layout is supported, not arbitrary flat tables.
"""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime
from decimal import Decimal
from hashlib import sha256
from io import BytesIO
from math import isfinite
from numbers import Real
from pathlib import Path
import re
import unicodedata
from typing import Any, Iterable

import openpyxl
import pandas as pd

from . import scenarios as scenario_table

DIMENSIONS = ("end_customer", "deal_status", "project_code", "project_name",
              "revenue_subcategory", "billing_mode", "annual_renewal_date", "billing_start_date")
# Optional v2.1 column: date of a real invoice of the billing cycle (day included).
OPTIONAL_DIMENSIONS = ("billing_start_date",)
DATE_DIMENSIONS = ("annual_renewal_date", "billing_start_date")
BLOCKS = {"opening mrr": "Opening", "churn": "Churn", "downsell": "Downsell",
          "upsell": "Upsell", "new": "New", "closing mrr": "Closing"}
MODES = {"monthly": "Monthly", "quarterly": "Quarterly",
         "semi annual": "Semi-annual", "annual": "Annual"}
SCENARIOS = {"basecase": "BC", "midcase": "MC", "worstcase": "WC"}   # feuilles du format v2
RECAP_METRICS = {
    "net mrr": "Net MRR",
    "carry-over": "Carry-over", "carry over": "Carry-over",
    "churn": "Churn", "downsell": "Downsell", "upsell": "Upsell", "new": "New",
    "revenue": "Revenue", "licensing": "Licensing", "services": "Services",
    "professional services": "Professional services", "software": "Software",
}
ALIASES = {
    "end customer": "end_customer", "client": "end_customer",
    "deal status": "deal_status", "project code": "project_code",
    "project name": "project_name", "revenue sub category": "revenue_subcategory",
    "revenue subcategory": "revenue_subcategory", "billing mode": "billing_mode",
    "annual renewal date": "annual_renewal_date",
    "billing start date": "billing_start_date", "date debut facturation": "billing_start_date",
    "date début facturation": "billing_start_date", "date de debut de facturation": "billing_start_date",
    "date de début de facturation": "billing_start_date",
}
DATA_COLUMNS = ["source_id", "source_sheet", "source_row", "source_cell",
                "source_column", "source_formula", "scenario", "revenue_category",
                "source_block", *DIMENSIONS, "period", "period_raw", "amount",
                "amount_raw", "start_date", "line_number", "row_key"]
# start_date / line_number / row_key : colonnes du format v6 (vides pour la v2).
Issue = dict[str, Any]


def _clean(value: Any) -> str:
    """Normalize whitespace and invisible characters without changing meaning."""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", str(value))
                  .replace("\ufeff", "").replace("\u200b", "")).strip()


def _label(value: Any) -> str:
    return _clean(re.sub(r"[-_]+", " ", _clean(value or "").casefold()))


def _missing(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not _clean(value)) or (
        not isinstance(value, (list, dict, tuple)) and bool(pd.isna(value)))


def _issue(code: str, message: str, *, severity: str = "ERROR",
           sheet: str | None = None, row: int | None = None,
           field: str | None = None, cell: str | None = None) -> Issue:
    return dict(severity=severity, code=code, message=message, sheet=sheet,
                row=row, field=field, cell=cell)


def _date(value: Any) -> pd.Timestamp | None:
    """Accept typed dates or explicit ISO / French dates; never guess serials."""
    if _missing(value):
        return None
    try:
        if isinstance(value, (datetime, date, pd.Timestamp)):
            result = pd.Timestamp(value)
        elif isinstance(value, str):
            result = None
            for fmt in ("%Y-%m-%d", "%d/%m/%Y"):
                try:
                    result = pd.Timestamp(datetime.strptime(_clean(value), fmt))
                    break
                except ValueError:
                    continue
            if result is None:
                return None
        else:
            return None
        # Keep a consistent timezone-naive nanosecond dtype in the public frame.
        if result.tzinfo is not None or not (pd.Timestamp.min < result < pd.Timestamp.max):
            return None
        return result
    except (ValueError, TypeError, OverflowError):
        return None


def _number(value: Any) -> float | None:
    """Parse unambiguous numeric scalars; no silent currency/thousands guessing."""
    if isinstance(value, bool) or _missing(value):
        return None
    if isinstance(value, Real):
        result = float(value)
    elif isinstance(value, str) and re.fullmatch(r"[+-]?\d+(?:[.,]\d+)?", _clean(value)):
        result = float(_clean(value).replace(",", "."))
    else:
        return None
    return result if isfinite(result) else None


def normalize_columns(frame: pd.DataFrame) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    """Return a copy and a position-aware original→normalized mapping.

    Empty columns are named, not deleted; suffixes preserve duplicate headers.
    The list representation remains reversible even with duplicate originals.
    """
    result = frame.copy(deep=True)
    mapping, counts, names = [], Counter(), []
    for position, original in enumerate(frame.columns, 1):
        key = _label(original) if not _missing(original) else ""
        base = ALIASES.get(key, re.sub(r"\W+", "_", key).strip("_")) or f"unnamed_{position}"
        counts[base] += 1
        name = base if counts[base] == 1 else f"{base}__{counts[base]}"
        names.append(name)
        mapping.append(dict(position=position, original=original, normalized=name))
    result.columns = names
    return result, mapping


def detect_scenarios(sheet_names: Iterable[str]) -> dict[str, str]:
    """Recognize exact case names with an optional numeric reporting prefix."""
    result = {}
    for name in sheet_names:
        compact = re.sub(r"[\s_-]+", "", _clean(name).casefold())
        match = re.fullmatch(r"(?:\d+)?(basecase|midcase|worstcase)", compact)
        if match:
            result[name] = SCENARIOS[match.group(1)]
    return result


def validate_mrr_structure(workbook: Any) -> list[Issue]:
    """Check scenario coverage without selecting an arbitrary duplicate sheet."""
    scenarios = detect_scenarios(workbook.sheetnames)
    issues = []
    for scenario in ("BC", "MC", "WC"):
        sheets = [s for s, value in scenarios.items() if value == scenario]
        if not sheets:
            issues.append(_issue("MISSING_SCENARIO", f"Feuille du scénario {scenario} absente.",
                                 severity="WARNING" if scenario == "WC" else "ERROR"))
        elif len(sheets) > 1:
            issues.append(_issue("DUPLICATE_SCENARIO", f"Plusieurs feuilles correspondent au scénario {scenario}."))
    if not any(_label(s) == "recap" for s in workbook.sheetnames):
        issues.append(_issue("MISSING_RECAP", "Feuille Recap absente ; les détails restent lisibles.", severity="WARNING"))
    for name in workbook.sheetnames:
        if name not in scenarios and _label(name) != "recap":
            issues.append(_issue("IGNORED_SHEET", "Feuille non reconnue comme scénario MRR, non importée.", severity="WARNING", sheet=name))
    return issues


def validate_dates(frame: pd.DataFrame) -> list[Issue]:
    """Validate source detail renewal / billing start dates.

    A missing renewal date on an Annual row is only blocking when no Billing
    start date is given either: the billing engine uses the first of them.
    """
    issues = []
    for row in frame.to_dict("records"):
        for field in DATE_DIMENSIONS:
            value = row.get(field)
            context = dict(sheet=row.get("source_sheet"), row=row.get("source_row"), field=field)
            if not _missing(value) and _date(value) is None:
                label = "Date de renouvellement" if field == "annual_renewal_date" else "Billing start date"
                issues.append(_issue("INVALID_DATE", f"{label} invalide (formats acceptés : date Excel, AAAA-MM-JJ ou JJ/MM/AAAA).", **context))
        if (row.get("billing_mode") == "Annual" and _missing(row.get("annual_renewal_date"))
                and _missing(row.get("billing_start_date"))):
            issues.append(_issue("MISSING_RENEWAL_DATE", "Date de renouvellement absente pour une ligne Annual.",
                                 sheet=row.get("source_sheet"), row=row.get("source_row"), field="annual_renewal_date"))
    return issues


def closing_month_from_name(name: str | None) -> date | None:
    """Mois de clôture lu dans le nom du fichier : « 20260831_… » -> 2026-08-01."""
    match = re.search(r"(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)", str(name or ""))
    if match and 1 <= int(match.group(2)) <= 12 and 1 <= int(match.group(3)) <= 31:
        return date(int(match.group(1)), int(match.group(2)), 1)
    return None


def closing_month_from_sheets(sheet_names: Iterable[str]) -> tuple[date | None, list[Issue]]:
    """Closing month from the ``AAMM_`` prefix of scenario sheets (2608_BaseCase -> 2026-08-01)."""
    months = set()
    for name in detect_scenarios(sheet_names):
        match = re.match(r"\s*(\d{2})(\d{2})[\s_-]", str(name))
        if match and 1 <= int(match.group(2)) <= 12:
            months.add(date(2000 + int(match.group(1)), int(match.group(2)), 1))
    if len(months) == 1:
        return months.pop(), []
    if len(months) > 1:
        return None, [_issue("CLOSING_MONTH_CONFLICT", "Les préfixes AAMM des feuilles scénario diffèrent : mois de clôture à préciser.", severity="WARNING")]
    return None, []


def validate_required_values(frame: pd.DataFrame) -> list[Issue]:
    """Validate source row identifiers and enum values, without dropping rows."""
    issues = []
    for row in frame.to_dict("records"):
        context = dict(sheet=row.get("source_sheet"), row=row.get("source_row"))
        licensing = row.get("revenue_category") == "Licensing"
        required = ["end_customer"] + (["project_code", "revenue_subcategory", "billing_mode"] if licensing else [])
        for field in required:
            value = row.get(field)
            if _missing(value):
                issues.append(_issue("MISSING_VALUE", f'Valeur obligatoire absente : "{field}".', field=field, **context))
            elif field != "billing_mode" and (not isinstance(value, str) or _clean(value).casefold() in {"-", "n/a", "na"}):
                issues.append(_issue("INVALID_IDENTIFIER", f'Identifiant ou libellé invalide : "{field}".', field=field, **context))
        if licensing and not _missing(row.get("billing_mode")) and row["billing_mode"] not in MODES.values():
            issues.append(_issue("UNKNOWN_BILLING_MODE", "Périodicité inconnue ; valeur conservée.", field="billing_mode", **context))
        if row.get("source_block") not in {*BLOCKS.values(), "Professional Services"}:
            issues.append(_issue("UNKNOWN_BLOCK", "Bloc/mouvement MRR inconnu ; ligne conservée.", **context))
        if licensing and row.get("deal_status") not in {"Backlog", "Closed", "Open"}:
            issues.append(_issue("DEAL_STATUS", "Statut commercial absent ou non reconnu ; aucune exclusion appliquée.", severity="WARNING", field="deal_status", **context))
        if licensing and _missing(row.get("project_name")):
            issues.append(_issue("MISSING_PROJECT_NAME", "Nom du projet absent ; code projet conservé.", severity="WARNING", field="project_name", **context))
    return issues


def validate_numeric_fields(frame: pd.DataFrame) -> list[Issue]:
    """Check every monthly value and flag unusual signs without reclassifying."""
    issues = []
    for row in frame.to_dict("records"):
        value = row.get("amount_raw")
        context = dict(sheet=row.get("source_sheet"), row=row.get("source_row"), field="amount", cell=row.get("source_cell"))
        number = _number(value)
        if number is None:
            code = "MISSING_AMOUNT" if _missing(value) else "INVALID_AMOUNT"
            issues.append(_issue(code, "Montant mensuel absent ou invalide ; aucune conversion en zéro.", **context))
        elif (row["source_block"] in {"Churn", "Downsell"} and number > 0) or (row["source_block"] in {"Upsell", "New"} and number < 0):
            issues.append(_issue("UNUSUAL_SIGN", "RULE_TO_VALIDATE : signe opposé au mouvement indiqué ; valeur conservée.", severity="WARNING", **context))
        elif row["source_block"] == "Closing" and number < 0:
            issues.append(_issue("NEGATIVE_CLOSING", "RULE_TO_VALIDATE : Closing négatif ; valeur conservée.", severity="WARNING", **context))
    return issues


def _recap_period_key(label: Any) -> str | None:
    """Map a Recap period header to its stable display key (YTD / FY26 / FY27)."""
    label = _label(label)
    if not label.startswith("fy"):
        return None
    if "ytd" in label:
        return "ytd"
    if label.startswith("fy26") and label.endswith("f"):
        return "fy26"
    if label.startswith("fy27"):
        return "fy27"
    return None


def _fiscal_year(label: Any) -> int | None:
    """Exercice d'un en-tête « FY26 YTD » -> 2026."""
    match = re.match(r"fy\s*(\d{2})(?!\d)", _label(label))
    return 2000 + int(match.group(1)) if match else None


def read_recap(workbook: Any, cached: Any, *, exclude: Iterable[str] = (), aliases=None) -> dict[str, Any]:
    """Parse the optional Recap / Summary sheet into per-scenario YTD/FY26/FY27 summaries.

    Values are read from the cached formula results exactly as displayed in the
    source (in thousands of euros in the audited template). The sheet is the first
    one, outside ``exclude`` (the scenario sheets), that holds scenario blocks; a
    block is detected by its B label through ``scenarios.SCENARIO_ALIASES`` (« Base case »
    in the v2 Recap, « BOARD CASE: Forecast » in the final Summary). The closing month is
    the first date found in the block. Absent or empty sheets yield ``available=False``
    without errors. ``sheet`` names the sheet used.
    """
    result: dict[str, Any] = {"available": False, "scenarios": {}, "sheet": None}
    try:
        table = scenario_table.alias_table(aliases)
    except ValueError:
        return result
    skipped = set(exclude)
    for name in workbook.sheetnames:
        if name in skipped:
            continue
        found = _read_recap_sheet(workbook[name], cached[name], table)
        if found:
            result.update(available=True, scenarios=found, sheet=name)
            break
    return result


def _read_recap_sheet(sheet: Any, cached_sheet: Any, table: dict[str, str]) -> dict[str, Any]:
    scenarios: dict[str, Any] = {}
    scenario = None
    for row in range(1, sheet.max_row + 1):
        title = sheet.cell(row, 2).value
        key = scenario_table.scenario_for(title, table) if isinstance(title, str) else None
        if key is not None and key not in scenarios:
            scenario = key
            section = scenarios[scenario] = {
                "name": _clean(title), "periods": {}, "metrics": {}, "closing": None,
            }
            for col in range(1, sheet.max_column + 1):
                cell = sheet.cell(row, col)
                period_key = _recap_period_key(cell.value)
                if period_key and period_key not in section["periods"]:
                    section["periods"][period_key] = {"column": col, "label": _clean(cell.value),
                                                      "fiscal_year": _fiscal_year(cell.value)}
            continue
        if scenario is None:
            continue
        section = scenarios[scenario]
        if section["closing"] is None:
            for col in range(1, sheet.max_column + 1):
                value = cached_sheet.cell(row, col).value
                closing = _date(value) if not _missing(value) else None
                if closing is not None:
                    section["closing"] = closing.strftime("%Y-%m")
                    break
        metric = RECAP_METRICS.get(_label(sheet.cell(row, 2).value)) or RECAP_METRICS.get(_label(sheet.cell(row, 3).value))
        if metric is None:
            continue
        values = {}
        for period_key, ref in section["periods"].items():
            number = _number(cached_sheet.cell(row, ref["column"]).value)
            if number is not None:
                values[period_key] = number
        if values:
            section["metrics"][metric] = values
    return scenarios


def closing_month_from_summary(recap: dict[str, Any], totals: dict[str, dict],
                               movements: dict[str, dict] | None = None) -> tuple[list[date], list[Issue]]:
    """Mois dont le Closing MRR total égale le Net MRR « FY.. YTD » du Summary (en k€, tolérance 1 €).

    ``totals`` : {scénario: {mois: Closing MRR total}}. Les mois candidats sont ceux de l'exercice
    de l'en-tête (FY26 -> 2026) ; on garde ceux que tous les scénarios lus confirment. ``movements`` :
    {scénario: {mois: {mouvement: cumul de janvier au mois}}} départage les mois au Closing identique
    (Churn, Downsell, Upsell et New « YTD » du Summary, même tolérance). Renvoie les candidats restants
    (un seul = clôture établie) et les alertes ; liste vide = non concluant, jamais deviné.
    """
    candidates, issues = None, []
    for code, section in (recap.get("scenarios") or {}).items():
        ytd = (section.get("periods") or {}).get("ytd")
        net = (section.get("metrics") or {}).get("Net MRR", {}).get("ytd")
        series = totals.get(code)
        if not ytd or net is None or not series or ytd.get("fiscal_year") is None:
            continue
        target = Decimal(str(net)) * 1000
        found = {month for month, amount in series.items()
                 if month.year == ytd["fiscal_year"] and abs(Decimal(str(amount)) - target) <= 1}
        for role in ("Churn", "Downsell", "Upsell", "New"):
            expected = (section["metrics"].get(role) or {}).get("ytd")
            cumulative = (movements or {}).get(code)
            if expected is not None and cumulative:
                found = {month for month in found if role in cumulative.get(month, {})
                         and abs(Decimal(str(cumulative[month][role])) - Decimal(str(expected)) * 1000) <= 1}
        candidates = found if candidates is None else candidates & found
    if candidates is None:
        return [], issues
    if not candidates:
        issues.append(_issue("SUMMARY_CLOSING_INCONCLUSIVE", "Le Net MRR « YTD » du Summary ne correspond au Closing MRR "
                             "total d'aucun mois (ou les scénarios divergent) : mois de clôture non déduit du Summary.",
                             severity="WARNING"))
    return sorted(candidates), issues


def _headers(sheet: Any) -> tuple[dict[str, int], list[tuple[int, Any, Any]], list[dict], list[Issue]]:
    """Locate audited dimensions and month columns by header, not row offsets."""
    dimensions, months, mapping, issues = {}, [], [], []
    for cell in sheet[1]:
        value, label = cell.value, _label(cell.value)
        if cell.column == 1:
            continue
        if cell.column == 3 and _missing(value):
            canonical = "end_customer"  # C1 is intentionally blank in the audited template.
        else:
            canonical = ALIASES.get(label)
        entry = dict(column=cell.column_letter, original=value, normalized=canonical)
        if canonical:
            if canonical in dimensions:
                issues.append(_issue("DUPLICATE_COLUMN", f'Colonne ambiguë : "{canonical}".', sheet=sheet.title, cell=cell.coordinate))
            else:
                dimensions[canonical] = cell.column
        elif _missing(value):
            entry["role"] = "empty"
        elif label.startswith("fy"):
            entry["role"] = "aggregate"
        else:
            period = _date(value)
            # Unknown occupied headers must not silently remove a month or dimension.
            if period is None or period.day != 1 or period != period.normalize():
                issues.append(_issue("INVALID_PERIOD_HEADER", "En-tête non reconnu ou mois invalide : date au premier jour du mois attendue.", sheet=sheet.title, cell=cell.coordinate))
                period = None
            months.append((cell.column, period, value))
            entry.update(normalized="period", role="month")
        mapping.append(entry)
    for name in ("end_customer", "project_code", "revenue_subcategory", "billing_mode", "annual_renewal_date"):
        if name not in dimensions:
            issues.append(_issue("MISSING_COLUMN", f'Colonne obligatoire absente : "{name}".', sheet=sheet.title, field=name))
    for name in ("deal_status", "project_name"):
        if name not in dimensions:
            issues.append(_issue("MISSING_OPTIONAL_COLUMN", f'Colonne descriptive absente : "{name}".', severity="WARNING", sheet=sheet.title, field=name))
    valid = [p for _, p, _ in months if p is not None]
    if not valid:
        issues.append(_issue("NO_PERIODS", "Aucune colonne mensuelle valide trouvée.", sheet=sheet.title))
    if len(valid) != len(set(valid)):
        issues.append(_issue("DUPLICATE_PERIOD", "Plusieurs colonnes représentent le même mois ; colonnes conservées.", sheet=sheet.title))
    if valid != sorted(valid):
        issues.append(_issue("UNSORTED_PERIODS", "Colonnes mensuelles désordonnées ; observations triées en mémoire.", severity="WARNING", sheet=sheet.title))
    return dimensions, months, mapping, issues


def _read_sheet(sheet: Any, cached: Any, scenario: str, fingerprint: str) -> tuple[list, list, dict, list]:
    """Extract source details, retaining malformed rows and formula provenance."""
    dims, months, mapping, issues = _headers(sheet)
    records, raw_rows, observed = [], [], Counter()
    current = None
    category = None
    blank_rows = []
    excluded_rows = []
    formula_count = 0
    title_scenario = detect_scenarios([_clean(sheet["A1"].value)])
    if title_scenario and next(iter(title_scenario.values())) != scenario:
        issues.append(_issue("SCENARIO_CONFLICT", "Le scénario du titre A1 diffère du nom de feuille.", sheet=sheet.title, cell="A1"))
    for r in range(2, sheet.max_row + 1):
        cells = list(sheet[r])
        if all(_missing(c.value) for c in cells):
            blank_rows.append(r)
            continue
        a, b = _label(sheet.cell(r, 1).value), _label(sheet.cell(r, 2).value)
        if a in {"licensing", "revenue"}:
            category, current = ("Licensing" if a == "licensing" else None), None
            excluded_rows.append(dict(row=r, reason="category_title"))
            continue
        if b:
            current = BLOCKS.get(b)
            if current:
                category = "Licensing"
            elif b == "professional services":
                current, category = "Professional Services", "Professional Services"
            elif b in {"total", "licensing"}:
                current, category = None, None
            else:
                current = _clean(sheet.cell(r, 2).value)
                issues.append(_issue("UNKNOWN_BLOCK", "Titre de bloc/mouvement non reconnu ; détails conservés.", sheet=sheet.title, row=r, cell=f"B{r}"))
            excluded_rows.append(dict(row=r, reason="block_header", label=sheet.cell(r, 2).value))
            continue
        # Summary revenue rows are explicitly accounted for, never billed twice.
        if current is None:
            excluded_rows.append(dict(row=r, reason="summary_or_outside_block"))
            continue
        base = dict(source_id=f"{fingerprint}:{sheet.title}:{r}", source_sheet=sheet.title,
                    source_row=r, scenario=scenario, revenue_category=category, source_block=current)
        original = {name: sheet.cell(r, col).value for name, col in dims.items()}
        for name in DIMENSIONS:
            value = original.get(name)
            base[name] = _clean(value) if isinstance(value, str) else value
        mode = base["billing_mode"]
        if not _missing(mode):
            base["billing_mode"] = MODES.get(_label(mode), mode)
        raw_rows.append({**base, "original_dimensions": original,
                         "source_values": {c.column_letter: c.value for c in cells if c.value is not None}})
        for entry in mapping:
            if entry.get("role") == "empty":
                cell = sheet[f"{entry['column']}{r}"]
                if not _missing(cell.value):
                    issues.append(_issue("UNMAPPED_COLUMN_DATA", "Valeur présente sous un en-tête vide ; conservée dans raw_data, non interprétée.", sheet=sheet.title, row=r, cell=cell.coordinate))
        observed[current] += 1
        for col, period, header in months:
            cell = sheet.cell(r, col)
            formula = cell.value if cell.data_type == "f" else None
            value = cached.cell(r, col).value if formula else cell.value
            if formula:
                formula_count += 1
                if value is None:
                    issues.append(_issue("MISSING_FORMULA_CACHE", "Résultat Excel absent : recalculer et enregistrer le classeur dans Excel avant import.", sheet=sheet.title, row=r, cell=cell.coordinate))
            if cell.data_type == "e" or cached.cell(r, col).data_type == "e":
                issues.append(_issue("EXCEL_ERROR", "La cellule contient une erreur Excel.", sheet=sheet.title, row=r, cell=cell.coordinate))
            records.append({**base, "source_cell": cell.coordinate, "source_column": cell.column_letter,
                            "source_formula": formula, "period": period, "period_raw": header,
                            "amount_raw": value, "amount": _number(value)})
    for name in [*BLOCKS.values(), "Professional Services"]:
        if not observed[name]:
            issues.append(_issue("EMPTY_OR_MISSING_BLOCK", f'Bloc de détail absent ou vide : "{name}".', sheet=sheet.title))
    if formula_count:
        issues.append(_issue("CACHED_FORMULAS", "Les formules sont lues via leurs résultats Excel enregistrés ; fraîcheur non certifiée et aucun recalcul effectué.", severity="WARNING", sheet=sheet.title))
    return records, raw_rows, dict(column_mapping=mapping, detail_rows=dict(observed),
                                  blank_rows=blank_rows, excluded_rows=excluded_rows), issues


def _validate_alignment(raw: pd.DataFrame) -> list[Issue]:
    """Check the audited one-to-one block layout without merging contracts."""
    issues = []
    if raw.empty:
        return issues
    for sheet, frame in raw.groupby("source_sheet", sort=False):
        opening = frame[frame["source_block"] == "Opening"]
        reference = opening[list(DIMENSIONS)].reset_index(drop=True)
        for block in list(BLOCKS.values())[1:]:
            subset = frame[frame["source_block"] == block]
            if len(subset) != len(opening):
                issues.append(_issue("BLOCK_SIZE_MISMATCH", f'Le bloc {block} ne contient pas le même nombre de lignes que Opening.', sheet=sheet))
            elif not reference.equals(subset[list(DIMENSIONS)].reset_index(drop=True)):
                compared = subset.reset_index(drop=True)
                origins = opening.reset_index(drop=True)
                for index in range(len(reference)):
                    for field in DIMENSIONS:
                        expected, actual = reference.iloc[index][field], compared.iloc[index][field]
                        if (_missing(expected) and _missing(actual)) or (not _missing(expected) and not _missing(actual) and expected == actual):
                            continue
                        source_row = int(compared.iloc[index]["source_row"])
                        opening_row = int(origins.iloc[index]["source_row"])
                        issues.append(_issue(
                            "BLOCK_ALIGNMENT_MISMATCH",
                            f"Bloc {block}, ligne {source_row} : {field} = {actual!r} ; "
                            f"Opening, ligne {opening_row} : {expected!r}. "
                            "Action : vérifier le contrat et harmoniser ce champ dans les blocs correspondants, puis réimporter le MRR.",
                            sheet=sheet, row=source_row, field=field))
    return issues


def _duplicates(raw: pd.DataFrame) -> list[Issue]:
    issues = []
    for fields, code, severity in [
        (["source_sheet", "source_block", *DIMENSIONS], "DUPLICATE_DIMENSIONS", "ERROR"),
        (["source_sheet", "source_block", "end_customer", "project_code", "revenue_subcategory"], "AMBIGUOUS_BUSINESS_KEY", "WARNING"),
    ]:
        if raw.empty:
            continue
        mask = raw.duplicated(fields, keep=False)
        for row in raw.loc[mask].to_dict("records"):
            issues.append(_issue(code, "Clé répétée ; lignes conservées. Ne pas fusionner sans validation du contrat.", severity=severity, sheet=row["source_sheet"], row=row["source_row"]))
    return issues


def _group_issues(issues: list[Issue]) -> list[Issue]:
    """Compact UI messages while keeping every affected source location."""
    groups = {}
    for issue in issues:
        key = tuple(issue.get(k) for k in ("severity", "code", "sheet", "field", "message"))
        if key not in groups:
            groups[key] = {k: issue[k] for k in ("severity", "code", "sheet", "field", "message")}
            groups[key].update(count=0, locations=[])
        groups[key]["count"] += 1
        if issue.get("row") is not None or issue.get("cell") is not None:
            groups[key]["locations"].append(dict(row=issue.get("row"), cell=issue.get("cell")))
    return list(groups.values())


def _v6_required_values(raw: pd.DataFrame) -> list[Issue]:
    """Client, code, sous-catégorie et fréquence obligatoires ; dates de début lisibles."""
    issues = []
    for row in raw.to_dict("records"):
        context = dict(sheet=row.get("source_sheet"), row=row.get("source_row"))
        licensing = row.get("revenue_category") == "Licensing"
        for field in ("end_customer", "project_code", "revenue_subcategory") + (("billing_mode",) if licensing else ()):
            if _missing(row.get(field)):
                issues.append(_issue("MISSING_VALUE", f'Valeur obligatoire absente : "{field}".', field=field, **context))
        if licensing and not _missing(row.get("billing_mode")) and row["billing_mode"] not in MODES.values():
            issues.append(_issue("UNKNOWN_BILLING_MODE", "Fréquence de facturation inconnue ; valeur conservée.",
                                 field="billing_mode", **context))
        if not _missing(row.get("start_date")) and _date(row.get("start_date")) is None:
            issues.append(_issue("INVALID_DATE", "Start date invalide (formats acceptés : date Excel, AAAA-MM-JJ ou "
                                 "JJ/MM/AAAA).", field="start_date", **context))
    return issues


def _closing_month_v6(recap: dict, controls: dict, data: pd.DataFrame, source_name: str | None,
                      issues: list[Issue]) -> tuple[date | None, str | None]:
    """Mois de clôture du format de référence : Summary (Net MRR YTD = Closing MRR total), sinon nom du fichier.

    Le Summary prime : si le nom du fichier indique un autre mois (20260930_ pour une clôture d'août),
    une alerte le signale et le Summary est retenu. Un Summary non concluant laisse la date du nom du
    fichier, avec une alerte ; sans nom daté, la clôture reste inconnue (génération bloquée).
    """
    totals, movements = {}, {}
    licensing = data[data["revenue_category"] == "Licensing"].dropna(subset=["period", "amount"]) if not data.empty else data
    for code, sheet in controls.items():
        summary = sheet.get("summary_closing")
        if summary:
            totals[code] = {date(p.year, p.month, 1): v for p, v in summary.items()}
        elif not data.empty:
            sums = licensing[(licensing["scenario"] == code) & (licensing["source_block"] == "Closing")].groupby("period")["amount"].sum()
            totals[code] = {date(p.year, p.month, 1): float(v) for p, v in sums.items()}
        if not data.empty:
            movements[code] = {}
            for role in ("Churn", "Downsell", "Upsell", "New"):
                by_month = licensing[(licensing["scenario"] == code) & (licensing["source_block"] == role)].groupby("period")["amount"].sum()
                running = {}
                for period, amount in by_month.sort_index().items():
                    running[period.year] = running.get(period.year, 0.0) + float(amount)
                    movements[code].setdefault(date(period.year, period.month, 1), {})[role] = running[period.year]
    candidates, summary_issues = closing_month_from_summary(recap, totals, movements)
    issues.extend(summary_issues)
    from_name = closing_month_from_name(source_name)
    if candidates:
        month = from_name if from_name in candidates else max(candidates)
        if len(candidates) > 1 and from_name not in candidates:
            issues.append(_issue("CLOSING_AMBIGUOUS", "Le Summary ne distingue pas les mois " + ", ".join(
                f"{c:%m/%Y}" for c in candidates) + " (Closing MRR et mouvements YTD identiques) : le dernier, "
                f"{month:%m/%Y}, est retenu. À corriger dans « Mois de clôture » si besoin.", severity="WARNING"))
        if from_name is not None and from_name != month:
            issues.append(_issue("CLOSING_SOURCE_CONFLICT", f"Le nom du fichier indique {from_name:%m/%Y} mais le Summary "
                                 f"(Net MRR YTD = Closing MRR total) indique {month:%m/%Y} : {month:%m/%Y} retenu.",
                                 severity="WARNING"))
        return month, "Summary"
    if from_name is not None:
        issues.append(_issue("CLOSING_FROM_FILENAME", f"Mois de clôture {from_name:%m/%Y} lu dans le nom du fichier : le "
                             "Summary n'a pas permis de le confirmer. À vérifier.", severity="WARNING"))
        return from_name, "nom du fichier"
    return None, None


def _v6_controls(data: pd.DataFrame, controls: dict) -> list[Issue]:
    """Contrôles de cohérence de la v6, en avertissement (détail dans ``mrr_controls``)."""
    from . import mrr_controls
    reader = {"data": data, "controls": controls}
    issues = []
    for scenario, sheet in controls.items():
        start = mrr_controls._add_months(mrr_controls._month(sheet["first_month"]), 1)
        checks = (("ROLLFORWARD", "Opening + mouvements ≠ Closing (dès {start})", mrr_controls.rollforward(reader, scenario, start)),
                  ("SUMMARY_CLOSING", "Somme des Closing détaillés ≠ synthèse Closing MRR (dès {start})",
                   mrr_controls.summary_closing(reader, scenario, start)),
                  ("SERVICES_TOTAL", "Lignes de services ≠ Total NON RECURRING REVENUE", mrr_controls.services_total(reader, scenario)),
                  ("CUSTOMER_REVENUE", "REVENUE BY CUSTOMER ≠ licences + services", mrr_controls.customer_revenue(reader, scenario)))
        for code, label, gaps in checks:
            if gaps:
                issues.append(_issue(code, f"{scenario} : {label.format(start=start.strftime('%m/%Y'))} "
                                     f"— {len(gaps)} écart(s).", severity="WARNING"))
    # Contrôles de saisie : un même constat n'est listé qu'une fois, avec les scénarios concernés.
    found: dict[tuple, list] = {}
    for scenario in controls:
        for code, sheet, row, message in (
                *[("MISSING_START_DATE", *f) for f in mrr_controls.missing_start_dates(reader, scenario)],
                *[("PROBABLE_DUPLICATE", *f) for f in mrr_controls.probable_duplicates(reader, scenario)],
                *[("TEMPORARY_TRANSFER", *f) for f in mrr_controls.temporary_transfers(reader, scenario)]):
            found.setdefault((code, message), []).append((scenario, sheet, row))
    for (code, message), places in found.items():
        scenarios_text = ", ".join(scenario for scenario, _, _ in places)
        scenario, sheet, row = places[0]
        issues.append(_issue(code, f"{message} [scénarios : {scenarios_text}]", severity="WARNING", sheet=sheet, row=row))
    return issues


def get_mrr_metadata(data: pd.DataFrame) -> dict[str, Any]:
    """Describe dimensions and contextual monthly totals, never sum all blocks."""
    if data.empty:
        return dict(row_count=0, column_count=len(data.columns), client_count=0, project_count=0,
                    scenarios=[], movements=[], periods=[], monthly_totals=[])
    totals = []
    valid = data[data["period"].notna()]
    for (scenario, category, block, period), group in valid.groupby(
            ["scenario", "revenue_category", "source_block", "period"], dropna=False, sort=True):
        complete = group["amount"].notna().all()
        totals.append(dict(scenario=scenario, category=category, source_block=block,
                           period=period.date().isoformat(), amount=float(group["amount"].sum()) if complete else None,
                           complete=bool(complete)))
    return dict(row_count=len(data), column_count=len(data.columns),
                source_detail_row_count=data["source_id"].nunique(),
                client_count=data["end_customer"].nunique(), project_count=data["project_code"].nunique(),
                scenarios=scenario_table.ordered(data["scenario"].unique()),
                movements=sorted(set(data["source_block"]) & {"New", "Churn", "Downsell", "Upsell"}),
                source_blocks=sorted(data["source_block"].unique()),
                periods=[p.date().isoformat() for p in sorted(data["period"].dropna().unique())],
                monthly_totals=totals,
                amount_definition="Montants source par scénario, nature, bloc et mois ; aucun total global entre blocs, aucune facturation calculée.")


def load_mrr(path: str | Path, *, source_name: str | None = None, closing: Any = None,
             scenario_sheets=None) -> dict[str, Any]:
    """Read one immutable XLSX snapshot and return normalized data plus diagnostics.

    The format is detected from the column headers, never from sheet names: the
    reference format (``v6``: v6 and the director's final MRR, N scenario sheets)
    or the legacy ``v2``. Both produce the same ``data`` columns.

    Closing month, reference format: ``closing`` (forced), else the month whose
    total Closing MRR equals the Summary's Net MRR « FY.. YTD » (x 1 000, ±1 €),
    else the file-name date (``20260831_…``) with a warning; when the file name and
    the Summary disagree the Summary wins (warning). v2: ``closing``, the AAMM
    sheet prefix, then the file name. Otherwise it stays empty and generation is
    blocked. ``source_name`` is the original file name when ``path`` is a
    temporary copy. ``scenario_sheets`` replaces the sheet/Summary-title ->
    scenario table (``scenarios.SCENARIO_ALIASES``, pairs ``(label, code)``).

    Error diagnostics invalidate the import but partial source observations are
    retained for inspection. Formula caches are never recalculated or invented.
    No dates of invoice/payment, forecasts or sales classification are generated.
    """
    data = pd.DataFrame(columns=DATA_COLUMNS)
    raw = pd.DataFrame(columns=["source_id", "source_sheet", "source_row", "scenario",
                               "revenue_category", "source_block", *DIMENSIONS])
    meta: dict[str, Any] = {"sheets": [], "schema_version": "1.0", "sheet_details": {}}
    issues: list[Issue] = []
    recap: dict[str, Any] = {"available": False, "scenarios": {}}
    controls: dict[str, Any] = {}
    def finish() -> dict[str, Any]:
        diagnostics = _group_issues(issues)
        errors = [i for i in diagnostics if i["severity"] == "ERROR"]
        warnings = [i for i in diagnostics if i["severity"] == "WARNING"]
        meta.update(get_mrr_metadata(data))
        meta.update(valid=not errors, error_count=sum(i["count"] for i in errors),
                    warning_count=sum(i["count"] for i in warnings))
        return dict(data=data, raw_data=raw, errors=errors, warnings=warnings, metadata=meta, recap=recap,
                    controls=controls)
    try:
        source = Path(path)
        if source.suffix.casefold() != ".xlsx":
            issues.append(_issue("INVALID_EXTENSION", "Format non pris en charge : un fichier .xlsx est attendu."))
            return finish()
        if not source.is_file():
            issues.append(_issue("FILE_NOT_FOUND", "Fichier MRR absent ou chemin ne désignant pas un fichier."))
            return finish()
        content = source.read_bytes()
    except (OSError, TypeError, ValueError):
        issues.append(_issue("FILE_UNREADABLE", "Impossible de lire le fichier MRR ; vérifier son chemin et les droits d’accès."))
        return finish()
    fingerprint = sha256(content).hexdigest()
    meta.update(source_name=source_name or source.name, source_sha256=fingerprint)
    workbook = cached = None
    try:
        workbook = openpyxl.load_workbook(BytesIO(content), data_only=False, keep_links=False)
        cached = openpyxl.load_workbook(BytesIO(content), data_only=True, keep_links=False)
    except Exception:
        # XLSX parsers may raise XML/ZIP/style errors of many different types.
        # Keep this boundary narrow; do not conceal programming errors in parsing.
        if workbook is not None:
            workbook.close()
        issues.append(_issue("INVALID_WORKBOOK", "Classeur XLSX illisible, endommagé ou chiffré."))
        return finish()
    try:
        from . import mrr_reader_v6 as v6
        meta["sheets"] = workbook.sheetnames
        fmt = "v6" if v6.is_v6(workbook) else "v2"
        meta["format"] = fmt
        closing_month, closing_source = None, None
        if closing not in (None, ""):
            stamp = pd.Timestamp(closing)
            closing_month, closing_source = date(stamp.year, stamp.month, 1), "forcé"
        rows, originals = [], []
        labels: dict[str, str] = {}
        scenario_sheet_names: dict[str, str] = {}
        if fmt == "v6":
            scenarios, scenario_issues = v6.scenario_sheets(workbook, scenario_sheets)
            issues.extend(scenario_issues)
            for sheet_name, scenario in scenarios.items():
                records, source_rows, details, diagnostics, sheet_controls = v6.read_sheet(
                    workbook[sheet_name], cached[sheet_name], scenario, fingerprint)
                rows.extend(records)
                originals.extend(source_rows)
                issues.extend(diagnostics)
                meta["sheet_details"][sheet_name] = details
                controls[scenario] = sheet_controls
                labels[scenario] = _clean(sheet_name)
            scenario_sheet_names = {sheet.title: None for sheet in workbook.worksheets if v6.is_scenario_sheet(sheet)}
            recap = read_recap(workbook, cached, exclude=scenario_sheet_names, aliases=scenario_sheets)
            for name in workbook.sheetnames:
                if name not in scenario_sheet_names and name != recap.get("sheet"):
                    issues.append(_issue("IGNORED_SHEET", "Feuille non reconnue comme scénario MRR ni comme Summary, "
                                         "non importée.", severity="WARNING", sheet=name))
        else:
            scenarios = detect_scenarios(workbook.sheetnames)
            issues.extend(validate_mrr_structure(workbook))
            if closing_month is None:
                closing_month, closing_issues = closing_month_from_sheets(workbook.sheetnames)
                closing_source = "feuilles" if closing_month else None
                issues.extend(closing_issues)
            for sheet_name, scenario in scenarios.items():
                records, source_rows, details, diagnostics = _read_sheet(workbook[sheet_name], cached[sheet_name], scenario, fingerprint)
                rows.extend(records)
                originals.extend(source_rows)
                issues.extend(diagnostics)
                meta["sheet_details"][sheet_name] = details
            labels = {code: scenario_table.DEFAULT_LABELS[code] for code in scenarios.values()}
            recap = read_recap(workbook, cached, exclude=scenarios)
        meta["scenario_labels"] = {code: labels[code] for code in scenario_table.ordered(labels)}
        data = pd.DataFrame(rows, columns=DATA_COLUMNS)
        raw = pd.DataFrame(originals) if originals else raw
        if fmt == "v2":
            issues.extend(validate_required_values(raw))
            issues.extend(validate_dates(raw))
            issues.extend(_duplicates(raw))
            issues.extend(_validate_alignment(raw))
        else:
            issues.extend(_v6_required_values(raw))
        issues.extend(validate_numeric_fields(data))
        if not data.empty:
            data["amount"] = pd.array(data["amount"], dtype="Float64")
            data["period"] = pd.to_datetime(data["period"])
            for field in (*DATE_DIMENSIONS, "start_date"):
                data[field] = pd.to_datetime(data[field].map(_date))
        if fmt == "v6" and closing_month is None:
            closing_month, closing_source = _closing_month_v6(recap, controls, data, meta["source_name"], issues)
        elif closing_month is None:
            closing_month = closing_month_from_name(meta["source_name"])
            closing_source = "nom du fichier" if closing_month else None
        meta["closing_month"] = closing_month.isoformat() if closing_month else None
        meta["closing_source"] = closing_source
        if closing_month is None:
            issues.append(_issue("CLOSING_UNKNOWN", "Mois de clôture introuvable (ni Summary, ni feuilles AAMM, ni date "
                                 "AAAAMMJJ dans le nom du fichier) : le préciser avant la génération.", severity="WARNING"))
        if not data.empty:
            if fmt == "v6" and not any(i["severity"] == "ERROR" for i in issues):
                issues.extend(_v6_controls(data, controls))
            data = data.sort_values(["scenario", "source_row", "period", "source_column"], kind="stable").reset_index(drop=True)
        if not originals:
            issues.append(_issue("NO_DATA", "Aucune ligne de détail MRR exploitable trouvée."))
        return finish()
    finally:
        workbook.close()
        cached.close()
