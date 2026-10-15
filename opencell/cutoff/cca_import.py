"""Spécification et import contrôlé des tableaux CCA."""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

import pandas as pd

from .cca import apply_cca, compute_totals
from .detection import DetectionResult, FieldSpec, TableSpec
from .money import round_money
from .parsing import clean_text, parse_amount, parse_date, parse_invoice_date
from .schema import CCA_ALL_COLUMNS, empty_cca_frame


CCA_SPEC = TableSpec(
    "CCA",
    (
        FieldSpec("date_facture", "Date facture", ("Date de facture", "Invoice date"), False, "date_ou_fnp"),
        FieldSpec("fournisseur", "Fournisseurs", ("Fournisseur", "Vendor", "Tiers"), True, "texte"),
        FieldSpec("date_debut", "Date début", ("Date debut", "Début", "Start date"), True, "date"),
        FieldSpec("date_fin", "Date fin", ("Fin", "End date"), True, "date"),
        FieldSpec("n_compte", "N° compte", ("N compte", "Compte", "Compte de charge", "Compte général", "Numéro de compte"), True, "compte"),
        FieldSpec("montant_ht", "Montant HT", ("HT", "Total HT", "Montant hors taxe"), True, "montant"),
        FieldSpec("code_analytique", "Analytique", ("Code analytique", "Axe analytique", "Analytic code"), False, "code"),
        FieldSpec("jours", "Nombre de jours", ("Jours période", "Jours"), False, "montant", "controle"),
        FieldSpec("prorata", "Prorata", (), False, "montant", "controle"),
        FieldSpec("cca", "CCA", ("CCA calculé", "CCA calcule"), False, "montant", "controle"),
        FieldSpec("note", "Note", ("Notes", "Commentaire", "Commentaires"), False, "texte"),
    ),
    ("cca", "charges constatees d avance", "charges constatees d avance"),
    ("fournisseurs", "cca", "date facture"),
    ("client", "n facture", "ca p/l", "pca bilan", "tva", "ttc", "date facturation anticipee"),
    10,
    True,
)


class CcaImportError(ValueError):
    """Structure CCA absente ou valeur impossible à normaliser."""


_REQUIRED = ("fournisseur", "date_debut", "date_fin", "n_compte", "montant_ht")


def _mapped(row: Mapping[str, Any], key: str) -> Any:
    return row.get(key)


def to_cca_frame(
    detection: DetectionResult,
    mapping_confirme: Mapping[str, Any] | None = None,
    options: Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Convertit un résultat de détection dans le schéma CCA.

    Les colonnes calculées du fichier sont conservées uniquement dans les
    attributs de contrôle ; elles ne sont jamais reprises dans la grille.
    """
    if not isinstance(detection, DetectionResult):
        raise TypeError("Un résultat DetectionResult est attendu.")
    options = options or {}
    if detection.status == "type_incompatible":
        raise CcaImportError(detection.alerts[-1] if detection.alerts else "Type de fichier CCA incompatible.")
    if detection.status == "type_incertain" and not options.get("confirm_type", False):
        raise CcaImportError("Type de fichier incertain : confirmez qu'il s'agit d'une feuille CCA.")
    mapping = mapping_confirme or detection.mapping
    missing = [key for key in _REQUIRED if key not in mapping]
    if missing:
        raise CcaImportError(f"Colonnes CCA obligatoires absentes : {', '.join(missing)}.")
    warnings = options.setdefault("warnings", []) if isinstance(options, dict) else []
    rows: list[dict[str, Any]] = []
    controls: list[dict[str, Any]] = []
    for item in detection.rows:
        source_line = item.get("_source_row")
        raw_invoice = _mapped(item, "date_facture") if "date_facture" in mapping else None
        invoice = parse_invoice_date(raw_invoice)
        if invoice.kind == "date":
            invoice_value = invoice.date
        elif invoice.kind == "fnp":
            invoice_value = "FNP"
        elif invoice.kind == "vide":
            invoice_value = None
        else:
            invoice_value = raw_invoice
            warnings.append(f"Ligne {source_line}: date facture à vérifier.")
        try:
            amount = parse_amount(_mapped(item, "montant_ht"))
        except (TypeError, ValueError) as exc:
            amount = _mapped(item, "montant_ht")
            warnings.append(f"Ligne {source_line}: montant HT à vérifier ({exc}).")
        try:
            start = parse_date(_mapped(item, "date_debut"))
        except (TypeError, ValueError):
            start = _mapped(item, "date_debut")
            warnings.append(f"Ligne {source_line}: date début à vérifier.")
        try:
            end = parse_date(_mapped(item, "date_fin"))
        except (TypeError, ValueError):
            end = _mapped(item, "date_fin")
            warnings.append(f"Ligne {source_line}: date fin à vérifier.")
        account = clean_text(_mapped(item, "n_compte"))
        analytic = clean_text(_mapped(item, "code_analytique"))
        rows.append({
            "Date facture": invoice_value,
            "Fournisseur": clean_text(_mapped(item, "fournisseur")),
            "Date début": start,
            "Date fin": end,
            "N° compte": account,
            "Montant HT": amount,
            "Analytique": analytic,
            "Jours période": None, "Jours restants": None,
            "Prorata": None, "CCA": None, "Charge de l'exercice": None,
            "CCA forcé": None,
            "Note": clean_text(_mapped(item, "note")) if "note" in mapping else "",
            "Source": f"Import : {detection.source_name}",
            "Ligne fichier": source_line,
            "Statut": None,
        })
        controls.append({
            "line": source_line,
            "cca": _mapped(item, "cca") if "cca" in mapping else None,
            "prorata": _mapped(item, "prorata") if "prorata" in mapping else None,
        })
    frame = empty_cca_frame()
    if rows:
        frame = pd.DataFrame(rows)
        for column in CCA_ALL_COLUMNS:
            if column not in frame.columns:
                frame[column] = None
        frame = frame.loc[:, list(CCA_ALL_COLUMNS)]
    frame.attrs["cca_import_controls"] = controls
    frame.attrs["cca_import_warnings"] = list(warnings)
    frame.attrs["cca_detection"] = detection
    return frame


def reconcile(frame: pd.DataFrame, detection: DetectionResult, date_cloture: Any) -> dict[str, Any]:
    """Rapproche le CCA du fichier avec les calculs de l'application."""
    if not isinstance(frame, pd.DataFrame) or not isinstance(detection, DetectionResult):
        raise TypeError("Un DataFrame et un DetectionResult sont nécessaires.")
    calculated = apply_cca(frame, date_cloture)
    totals = compute_totals(calculated)
    file_cca = None
    if detection.total_values:
        try:
            file_cca = parse_amount(detection.total_values.get("cca"))
        except (TypeError, ValueError):
            file_cca = None
    gap_cca = None if file_cca is None else round_money(file_cca - totals["total_cca"])
    alerts: list[str] = []
    if gap_cca not in (None, Decimal("0.00")):
        alerts.append(f"Total CCA du fichier {file_cca:,.2f} différent du CCA recalculé {totals['total_cca']:,.2f} (écart {abs(gap_cca):,.2f}).")
    controls = frame.attrs.get("cca_import_controls", [])
    line_alerts: list[str] = []
    for position, control in enumerate(controls):
        if position >= len(calculated):
            break
        expected = calculated.iloc[position].get("CCA")
        if expected is not None and control.get("cca") not in (None, ""):
            try:
                actual = parse_amount(control.get("cca"))
            except (TypeError, ValueError):
                actual = None
            if actual is None or abs(actual - expected) > Decimal("0.01"):
                line_alerts.append(f"Ligne {control.get('line')}: CCA du fichier différent du CCA recalculé.")
        expected_ratio = calculated.iloc[position].get("Prorata")
        if expected_ratio is not None and control.get("prorata") not in (None, ""):
            try:
                actual_ratio = parse_amount(control.get("prorata"))
            except (TypeError, ValueError):
                actual_ratio = None
            if actual_ratio is None or abs(actual_ratio - expected_ratio) > Decimal("0.0001"):
                line_alerts.append(f"Ligne {control.get('line')}: prorata du fichier différent du prorata recalculé.")
    alerts.extend(line_alerts)
    for item in detection.hardcoded_cells:
        if item.get("field") == "cca":
            alerts.append(f"Ligne {item.get('line')}: valeur CCA saisie en dur dans une colonne de contrôle.")
    alerts.extend(frame.attrs.get("cca_import_warnings", []))
    return {
        "total_cca_fichier": file_cca,
        "total_cca_recalcule": totals["total_cca"],
        "ecart_cca": gap_cca,
        "alerts": alerts,
        "coherent": gap_cca in (None, Decimal("0.00")) and not line_alerts,
    }
