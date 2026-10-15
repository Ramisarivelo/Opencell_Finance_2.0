"""Détection, normalisation et rapprochement contrôlés des fichiers FNP."""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

import pandas as pd

from .detection import DetectionResult, FieldSpec, TableSpec
from .expression import is_pure_arithmetic, safe_eval
from .fnp import apply_fnp, compute_totals
from .money import round_money
from .parsing import clean_text, parse_amount, parse_vat_rate
from .schema import FNP_ALL_COLUMNS, empty_fnp_frame


FNP_SPEC = TableSpec(
    "FNP",
    (
        FieldSpec("description", "Description", ("Libellé", "Libelle", "Désignation", "Objet"), True, "texte"),
        FieldSpec("n_compte", "N° compte", ("N compte", "Compte", "Compte général", "Numéro de compte"), True, "compte"),
        FieldSpec("code_analytique", "Code analytique", ("Analytique", "Axe analytique", "Section analytique"), False, "code"),
        FieldSpec("montant_ht", "Montant HT", ("HT", "Total HT", "Base HT", "Montant hors taxe"), True, "montant"),
        FieldSpec("taux_tva", "Taux TVA (%)", ("Taux TVA", "TVA %", "% TVA", "Taux de TVA"), True, "taux"),
        FieldSpec("tva_forcee", "TVA forcée", ("TVA forcee",), False, "montant"),
        FieldSpec("tva", "TVA", ("Montant TVA",), False, "montant", "controle"),
        FieldSpec("ttc", "TTC", ("Total TTC", "Montant TTC"), False, "montant", "controle"),
        FieldSpec("note", "Note", ("Notes", "Commentaire", "Commentaires", "Questions/ commentaires Opencell"), False, "texte"),
    ),
    ("fnp", "factures non parvenues", "factures non parvenue"),
    ("description", "taux tva", "code analytique", "ttc"),
    ("fournisseurs", "date debut", "date fin", "prorata", "cca", "client", "n facture", "pca bilan", "date facturation anticipee"),
    10,
    True,
)


class FnpImportError(ValueError):
    """Structure FNP absente ou donnée impossible à normaliser."""


_REQUIRED = ("description", "n_compte", "code_analytique", "montant_ht", "taux_tva")


def _mapped(item: Mapping[str, Any], key: str) -> Any:
    return item.get(key)


def _formula(item: Mapping[str, Any], key: str) -> str:
    formulas = item.get("_formula_fields", {})
    value = formulas.get(key, "") if isinstance(formulas, Mapping) else ""
    return str(value).lstrip("=").strip() if value else ""


def _source_name(detection: DetectionResult, options: Mapping[str, Any]) -> str:
    return str(options.get("source_name", detection.source_name))


def to_fnp_frame(
    detection: DetectionResult,
    mapping_confirme: Mapping[str, Any] | None = None,
    options: Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Convertit les lignes détectées dans le schéma FNP sans reprendre TVA/TTC."""
    if not isinstance(detection, DetectionResult):
        raise TypeError("Un résultat DetectionResult est attendu.")
    options = options or {}
    if detection.status == "type_incompatible":
        raise FnpImportError(detection.alerts[-1] if detection.alerts else "Type de fichier FNP incompatible.")
    if detection.status in {"type_incertain", "a_confirmer"} and not options.get("confirm_type", False):
        raise FnpImportError("Type de fichier incertain : confirmez qu'il s'agit d'une feuille FNP.")
    mapping = mapping_confirme or detection.mapping
    missing = [key for key in _REQUIRED if key not in mapping]
    if missing:
        raise FnpImportError(f"Colonnes FNP obligatoires absentes : {', '.join(missing)}.")
    opts = dict(options)
    warnings = opts.setdefault("warnings", [])
    rows: list[dict[str, Any]] = []
    controls: list[dict[str, Any]] = []
    source_name = _source_name(detection, opts)
    force_hardcoded = opts.get("tva_en_dur", "forcer") == "forcer"
    for item in detection.rows:
        source_line = item.get("_source_row")
        formula = _formula(item, "montant_ht")
        # Une formule réduite à une constante n'apporte pas de traçabilité
        # utile ; les expressions arithmétiques restent visibles dans Calcul HT.
        expression = formula if (formula and is_pure_arithmetic(formula)
                                 and any(operator in formula for operator in "+-*/")) else ""
        amount_raw = _mapped(item, "montant_ht")
        amount = None
        try:
            if amount_raw is not None and clean_text(amount_raw):
                amount = parse_amount(amount_raw)
            elif expression and is_pure_arithmetic(expression):
                amount = safe_eval(expression)
            elif formula:
                warnings.append(f"Ligne {source_line}: valeur HT non calculée (formule non arithmétique).")
        except (ValueError, TypeError) as exc:
            warnings.append(f"Ligne {source_line}: montant HT à vérifier ({exc}).")
            amount = amount_raw
        rate_obj = parse_vat_rate(_mapped(item, "taux_tva"))
        rate = rate_obj.percentage if rate_obj.kind == "taux" else _mapped(item, "taux_tva")
        description = clean_text(_mapped(item, "description"))
        account = clean_text(_mapped(item, "n_compte"))
        analytic = clean_text(_mapped(item, "code_analytique"))
        note = clean_text(_mapped(item, "note")) if "note" in mapping else ""
        forced = None
        raw_vat = _mapped(item, "tva")
        if force_hardcoded and raw_vat not in (None, "") and amount is not None and rate_obj.kind == "taux":
            try:
                actual_vat = parse_amount(raw_vat)
                expected_vat = round_money(parse_amount(amount) * rate_obj.percentage / Decimal("100"))
                if actual_vat is not None and abs(actual_vat - expected_vat) > Decimal("0.01"):
                    forced = actual_vat
                    cell = f"cellule TVA, ligne {source_line}"
                    if not note:
                        note = f"TVA reprise du fichier (valeur en dur, {cell})"
                    warnings.append(f"Ligne {source_line}: TVA en dur reprise comme TVA forcée ({actual_vat:.2f}).")
            except (ValueError, TypeError):
                warnings.append(f"Ligne {source_line}: TVA de contrôle illisible.")
        rows.append({"Description": description, "N° compte": account,
                     "Code analytique": analytic, "Calcul HT": expression,
                     "Montant HT": amount, "Taux TVA (%)": rate,
                     "TVA forcée": forced, "TVA": None, "TTC": None,
                     "Note": note, "Source": f"Import : {source_name}",
                     "Ligne fichier": source_line, "Statut": None})
        controls.append({"line": source_line, "HT": _mapped(item, "montant_ht"),
                         "TVA": raw_vat, "TTC": _mapped(item, "ttc")})
    frame = empty_fnp_frame()
    if rows:
        frame = pd.DataFrame(rows)
        for column in FNP_ALL_COLUMNS:
            if column not in frame:
                frame[column] = None
        frame = frame.loc[:, list(FNP_ALL_COLUMNS)]
    frame.attrs["fnp_import_controls"] = controls
    frame.attrs["fnp_import_warnings"] = list(warnings)
    frame.attrs["fnp_detection"] = detection
    return frame


def _total(detection: DetectionResult, key: str) -> Decimal | None:
    try:
        return parse_amount(detection.total_values.get(key)) if detection.total_values else None
    except (ValueError, TypeError):
        return None


def reconcile(frame: pd.DataFrame, detection: DetectionResult, date_cloture: Any) -> dict[str, Any]:
    """Rapproche les contrôles du fichier avec les calculs FNP recalculés."""
    if not isinstance(frame, pd.DataFrame) or not isinstance(detection, DetectionResult):
        raise TypeError("Un DataFrame et un DetectionResult sont nécessaires.")
    calculated = apply_fnp(frame, date_cloture)
    totals = compute_totals(calculated)
    file_values = {key: _total(detection, key) for key in ("montant_ht", "tva", "ttc")}
    calc_values = {"montant_ht": totals["total_ht"], "tva": totals["total_tva"], "ttc": totals["total_ttc"]}
    alerts: list[str] = []
    gaps: dict[str, Decimal | None] = {}
    for key in file_values:
        gaps[key] = None if file_values[key] is None else round_money(file_values[key] - calc_values[key])
        if gaps[key] is not None and abs(gaps[key]) > Decimal("0.05"):
            alerts.append(f"Total {key} du fichier différent du total recalculé (écart {abs(gaps[key]):.2f}).")
    line_alerts: list[str] = []
    controls = frame.attrs.get("fnp_import_controls", [])
    for position, control in enumerate(controls):
        if position >= len(calculated):
            break
        row = calculated.iloc[position]
        for key, column in (("HT", "Montant HT"), ("TVA", "TVA"), ("TTC", "TTC")):
            raw = control.get(key)
            if raw in (None, "") or row[column] is None:
                continue
            try:
                if key == "HT" and isinstance(raw, str) and raw.strip().startswith("=") and is_pure_arithmetic(raw):
                    actual = round_money(safe_eval(raw))
                else:
                    actual = parse_amount(raw)
            except (ValueError, TypeError):
                actual = None
            if actual is None or abs(actual - row[column]) > Decimal("0.01"):
                line_alerts.append(f"Ligne {control.get('line')}: {key} du fichier différent du montant recalculé.")
    alerts.extend(line_alerts)
    alerts.extend(frame.attrs.get("fnp_import_warnings", []))
    return {"total_ht_fichier": file_values["montant_ht"], "total_ht_recalcule": calc_values["montant_ht"],
            "total_tva_fichier": file_values["tva"], "total_tva_recalculee": calc_values["tva"],
            "total_ttc_fichier": file_values["ttc"], "total_ttc_recalcule": calc_values["ttc"],
            "ecarts": gaps, "alerts": alerts, "coherent": all(gap is None or abs(gap) <= Decimal("0.05") for gap in gaps.values()) and not line_alerts}
