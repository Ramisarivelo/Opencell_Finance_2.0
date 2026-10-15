"""Lecture du MRR au format de référence : v6 et MRR final du directeur (``20260930_Opencell_MRR_v1``).

Les deux versions ont la même structure ; seuls les scénarios changent (v6 : « High - Sales »,
« Mid - Board », « Low - Cash » ; MRR final : « Board - Forecast » et « Sales - Funnel »). Le format
est reconnu par les en-têtes, jamais par les noms de feuilles.

Différences avec la v2 (voir ``mrr_reader``) :

- toute feuille dont la ligne 1 porte « Billing frequency » et « Start date » est une feuille de
  scénario ; son code (BC, MC…) vient de la table ``scenarios.SCENARIO_ALIASES`` (espaces finaux et
  casse tolérés). N scénarios sont acceptés ; une feuille absente de la table bloque la lecture.
  La feuille Summary (ou Recap) est lue à part ; pas de préfixe AAMM ;
- colonnes repérées par leurs en-têtes : n° de ligne (colonne avant le client),
  client, Project Code, Project Name, Revenue sub-category, « Billing frequency »,
  « Start date », puis les mois ; pas de Deal Status ;
- section RECURRING REVENUE : synthèse, puis six blocs détaillés rapprochés par
  n° de ligne ; NON RECURRING REVENUE : services par ligne (le n° vaut toujours 1,
  il n'est pas une clé) ; REVENUE BY CUSTOMER : totaux de contrôle ;
- la première colonne mensuelle (décembre 2025) est une colonne d'ouverture :
  Opening et mouvements y sont vides et valent 0, le Closing porte le solde.

Le lecteur produit les mêmes enregistrements que la v2 (colonnes ``DATA_COLUMNS``)
pour que le moteur reçoive une structure identique.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from typing import Any

from . import mrr_reader as base
from . import scenarios as scenario_table

V6_HEADERS = {"project code": "project_code", "project name": "project_name",
              "revenue sub category": "revenue_subcategory", "revenue subcategory": "revenue_subcategory",
              "billing frequency": "billing_mode", "start date": "start_date"}
BLOCK_LABELS = {"opening mrr": "Opening", "churn": "Churn", "downsell": "Downsell", "upsell": "Upsell",
                "new": "New", "closing mrr": "Closing"}
SECTIONS = {"recurring revenue": "recurring", "non recurring revenue": "non_recurring",
            "revenue by customer": "by_customer", "revenue by sub category": "by_subcategory"}
MOVEMENT_ROLES = ("Opening", "Churn", "Downsell", "Upsell", "New")


def is_scenario_sheet(sheet: Any) -> bool:
    """Feuille de scénario du format de référence : « Billing frequency » et « Start date » en ligne 1."""
    labels = {base._label(cell.value) for cell in sheet[1] if cell.value is not None}
    return {"billing frequency", "start date"} <= labels


def is_v6(workbook: Any) -> bool:
    """Format de référence (v6 et MRR final) : au moins une feuille de scénario à en-têtes v6."""
    return any(is_scenario_sheet(sheet) for sheet in workbook.worksheets)


def scenario_sheets(workbook: Any, aliases=None) -> tuple[dict[str, str], list]:
    """{feuille: code} des feuilles de scénario, plus les blocages (feuille inconnue, scénario en double)."""
    try:
        table = scenario_table.alias_table(aliases)
    except ValueError as exc:
        return {}, [base._issue("SCENARIO_TABLE", str(exc))]
    found, issues, owners = {}, [], {}
    for sheet in workbook.worksheets:
        if not is_scenario_sheet(sheet):
            continue
        code = scenario_table.scenario_for(sheet.title, table)
        if code is None:
            issues.append(base._issue(
                "UNKNOWN_SCENARIO_SHEET",
                f"La feuille « {sheet.title.strip()} » a la structure d'une feuille de scénario mais son nom n'est pas "
                "dans la table des scénarios (scenarios.SCENARIO_ALIASES) : aucun scénario n'est affecté "
                "automatiquement. Renommer la feuille ou compléter la table.", sheet=sheet.title))
        elif code in owners:
            issues.append(base._issue(
                "DUPLICATE_SCENARIO", f"Les feuilles « {owners[code].strip()} » et « {sheet.title.strip()} » correspondent "
                f"toutes deux au scénario {code}.", sheet=sheet.title))
        else:
            owners[code] = sheet.title
            found[sheet.title] = code
    if not found and not issues:
        issues.append(base._issue("MISSING_SCENARIO", "Aucune feuille de scénario trouvée dans le MRR."))
    return found, issues


def _headers(sheet) -> tuple[dict, list, list]:
    columns, months, issues = {}, [], []
    for cell in sheet[1]:
        label = base._label(cell.value)
        if label in V6_HEADERS:
            columns[V6_HEADERS[label]] = cell.column
        elif cell.value is not None and not label.startswith("fy"):
            period = base._date(cell.value)
            if period is not None and period.day == 1:
                months.append((cell.column, period, cell.value))
    for name in ("project_code", "revenue_subcategory", "billing_mode", "start_date"):
        if name not in columns:
            issues.append(base._issue("MISSING_COLUMN", f"Colonne obligatoire absente : « {name} ».", sheet=sheet.title))
    if "project_code" in columns:
        columns["end_customer"] = columns["project_code"] - 1
        columns["line_number"] = columns["project_code"] - 2
    if not months:
        issues.append(base._issue("NO_PERIODS", "Aucune colonne mensuelle trouvée.", sheet=sheet.title))
    return columns, months, issues


def _layout(sheet, columns) -> dict:
    """Repère sections, synthèse, blocs détaillés, services et totaux par client."""
    number_col, customer_col = columns["line_number"], columns["end_customer"]
    section, layout = None, dict(summary={}, blocks={}, services=[], services_total=None,
                                 customers={}, customer_parts=defaultdict(dict))
    part = None
    rows = list(range(2, sheet.max_row + 1))
    for index, r in enumerate(rows):
        a = base._label(sheet.cell(r, 1).value)
        if a in SECTIONS:
            section, part = SECTIONS[a], None
            continue
        b_value = sheet.cell(r, number_col).value
        b = base._label(b_value) if isinstance(b_value, str) else ""
        customer = sheet.cell(r, customer_col).value
        if section == "recurring" and b in BLOCK_LABELS:
            following = sheet.cell(r + 1, number_col).value
            if isinstance(following, (int, float)) and not isinstance(following, bool):
                detail = []
                for rr in range(r + 1, sheet.max_row + 1):
                    number = sheet.cell(rr, number_col).value
                    if not isinstance(number, (int, float)) or isinstance(number, bool):
                        break
                    detail.append(rr)
                layout["blocks"][BLOCK_LABELS[b]] = (r, detail)
            else:
                layout["summary"].setdefault(BLOCK_LABELS[b], r)
        elif section == "non_recurring":
            if b == "total":
                layout["services_total"] = r
            elif not base._missing(customer):
                layout["services"].append(r)
        elif section == "by_customer":
            if b == "total":
                layout["customers"].setdefault("__total__", r)
            elif isinstance(b_value, (int, float)) and not base._missing(customer):
                layout["customers"][base._clean(customer)] = r
            elif isinstance(customer, str) and base._label(customer) in {"licensing", "professional services"}:
                part = "licensing" if base._label(customer) == "licensing" else "services"
            elif part and not base._missing(customer):
                layout["customer_parts"][part][base._clean(customer)] = r
    return layout


def _canonical_subcategories(sheet, columns, rows) -> dict:
    """Libellé retenu par sous-catégorie sans casse : le plus fréquent (« Saas » / « SaaS Hosting »)."""
    counts = defaultdict(Counter)
    for r in rows:
        value = sheet.cell(r, columns["revenue_subcategory"]).value
        if not base._missing(value):
            label = base._clean(value)
            counts[label.casefold()][label] += 1
    return {key: counter.most_common(1)[0][0] for key, counter in counts.items()}


def read_sheet(sheet, cached, scenario: str, fingerprint: str) -> tuple[list, list, dict, list, dict]:
    columns, months, issues = _headers(sheet)
    if issues:
        return [], [], {}, issues, {}
    layout = _layout(cached, columns)
    missing = [role for role in BLOCK_LABELS.values() if role not in layout["blocks"]]
    for role in missing:
        issues.append(base._issue("EMPTY_OR_MISSING_BLOCK", f"Bloc détaillé « {role} » introuvable.", sheet=sheet.title))
    if missing:
        return [], [], {}, issues, {}
    all_rows = [r for _, rows in layout["blocks"].values() for r in rows] + layout["services"]
    canonical = _canonical_subcategories(cached, columns, all_rows)
    first_month = min(period for _, period, _ in months)
    records, raw_rows = [], []

    def value(r, name):
        raw = cached.cell(r, columns[name]).value
        return base._clean(raw) if isinstance(raw, str) else raw

    def identity(r):
        sub = value(r, "revenue_subcategory")
        return (value(r, "end_customer"), value(r, "project_code"),
                None if base._missing(sub) else canonical.get(str(sub).casefold(), sub))

    # Rapprochement des six blocs par n° de ligne (colonne avant le client). Un n° attribué à plusieurs
    # lignes (saisie de la source) ne bloque pas : la clé de ligne devient « 54 », « 54#2 »… dans l'ordre du
    # bloc, et l'identité (client, code, sous-catégorie) reste contrôlée bloc par bloc.
    by_number = {role: {} for role in BLOCK_LABELS.values()}
    duplicated = {}   # n° -> lignes du bloc Closing qui le portent
    for role, (_, rows) in layout["blocks"].items():
        seen = Counter()
        for r in rows:
            number = int(cached.cell(r, columns["line_number"]).value)
            seen[number] += 1
            by_number[role][number if seen[number] == 1 else f"{number}#{seen[number]}"] = r
            if role == "Closing" and seen[number] > 1:
                duplicated.setdefault(number, [next(x for x in rows if int(cached.cell(x, columns["line_number"]).value)
                                                   == number)]).append(r)
    for number, rows_with_number in duplicated.items():
        labels = "; ".join(f"ligne {r} ({value(r, 'end_customer')} / {value(r, 'project_code')} / "
                           f"{value(r, 'revenue_subcategory')})" for r in rows_with_number)
        issues.append(base._issue(
            "DUPLICATE_LINE_NUMBER",
            f"N° de ligne {number} attribué à {len(rows_with_number)} lignes du MRR : {labels}. Lignes rapprochées par "
            "ordre dans chaque bloc (identité contrôlée) ; corriger la numérotation dans le MRR.",
            severity="WARNING", sheet=sheet.title, row=rows_with_number[0]))
    reference = by_number["Closing"]
    for role, lines in by_number.items():
        if set(lines) != set(reference):
            issues.append(base._issue("BLOCK_SIZE_MISMATCH", f"Le bloc {role} n'a pas les mêmes n° de ligne que Closing.",
                                      sheet=sheet.title))
        for number, r in lines.items():
            if number in reference and identity(r) != identity(reference[number]):
                issues.append(base._issue(
                    "BLOCK_ALIGNMENT_MISMATCH",
                    f"Ligne n°{number} : le bloc {role} (ligne {r}) porte {identity(r)!r}, le bloc Closing "
                    f"(ligne {reference[number]}) porte {identity(reference[number])!r}. Action : harmoniser client, "
                    "code et sous-catégorie entre les blocs, puis réimporter le MRR.", sheet=sheet.title, row=r))
    keys = Counter()
    for number, r in reference.items():
        customer, code, sub = identity(r)
        keys[(str(customer).casefold(), code, str(sub).casefold(), value(r, "billing_mode"))] += 1
    for key, count in keys.items():
        if count > 1:
            issues.append(base._issue("DUPLICATE_DIMENSIONS", f"Clé (client, code, sous-catégorie, fréquence) répétée : {key}.",
                                      sheet=sheet.title))

    def emit(r, role, category, line_number, row_key=None):
        customer, code, sub = identity(r)
        mode = value(r, "billing_mode")
        base_record = dict(source_id=f"{fingerprint}:{sheet.title}:{r}", source_sheet=sheet.title, source_row=r,
                           scenario=scenario, revenue_category=category, source_block=role,
                           end_customer=customer, deal_status=None, project_code=code,
                           project_name=value(r, "project_name"), revenue_subcategory=sub,
                           billing_mode=None if base._missing(mode) else base.MODES.get(base._label(mode), mode),
                           annual_renewal_date=None, billing_start_date=None,
                           start_date=cached.cell(r, columns["start_date"]).value,
                           line_number=line_number, row_key=row_key)
        raw_rows.append({**base_record, "original_dimensions": {k: base_record[k] for k in
                                                                ("end_customer", "project_code", "revenue_subcategory")},
                         "source_values": {}})
        for col, period, header in months:
            cell = sheet.cell(r, col)
            formula = cell.value if cell.data_type == "f" else None
            amount_raw = cached.cell(r, col).value
            if formula and amount_raw is None:
                issues.append(base._issue("MISSING_FORMULA_CACHE", "Résultat Excel absent : recalculer et enregistrer le "
                                          "classeur dans Excel avant import.", sheet=sheet.title, row=r, cell=cell.coordinate))
            if amount_raw is None and period == first_month and role in MOVEMENT_ROLES:
                amount_raw = 0  # colonne d'ouverture : Opening et mouvements vides valent 0
            records.append({**base_record, "source_cell": cell.coordinate, "source_column": cell.column_letter,
                            "source_formula": formula, "period": period, "period_raw": header,
                            "amount_raw": amount_raw, "amount": base._number(amount_raw)})

    for role, lines in by_number.items():
        for key, r in lines.items():
            emit(r, role, "Licensing", int(str(key).split("#")[0]), row_key=key)
    for r in layout["services"]:
        emit(r, "Professional Services", "Professional Services", None, row_key=f"{sheet.title}:{r}")

    def series(r):
        return {period: base._number(cached.cell(r, col).value) or 0.0 for col, period, _ in months}

    controls = dict(
        summary_closing=series(layout["summary"]["Closing"]) if "Closing" in layout["summary"] else None,
        services_total=series(layout["services_total"]) if layout["services_total"] else None,
        customers={name: series(r) for name, r in layout["customers"].items() if name != "__total__"},
        customer_licensing={name: series(r) for name, r in layout["customer_parts"].get("licensing", {}).items()},
        customer_services={name: series(r) for name, r in layout["customer_parts"].get("services", {}).items()},
        first_month=first_month,
    )
    details = dict(format="v6", lines=len(reference), services=len(layout["services"]),
                   blocks={role: len(rows) for role, (_, rows) in layout["blocks"].items()})
    return records, raw_rows, details, issues, controls
