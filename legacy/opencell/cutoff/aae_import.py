"""Spécification et import contrôlé des tableaux AAE."""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

import pandas as pd

from .aae import apply_aae, compute_totals
from .detection import DetectionResult, FieldSpec, TableSpec
from .money import round_money
from .parsing import clean_text, parse_amount, parse_date, parse_rate
from .referentiel import normalize_client, vat_rate_for
from .schema import AAE_ALL_COLUMNS, empty_aae_frame


AAE_SPEC = TableSpec(
    "AAE",
    (
        FieldSpec("client", "Client", ("Customer", "Nom client", "Tiers", "Raison sociale"), True, "texte"),
        FieldSpec("libelle_facture", "Libellé facture", ("Libelle facture", "Libellé", "Désignation", "Description", "Objet"), True, "texte"),
        FieldSpec("montant_ht", "Montant HT", ("HT", "Total HT", "Base HT", "Montant hors taxe"), True, "montant"),
        FieldSpec("code_analytique", "Code analytique", ("Analytique", "Section analytique"), False, "code"),
        FieldSpec("tva_pct", "TVA %", ("Taux TVA", "% TVA", "Taux de TVA"), False, "taux"),
        FieldSpec("tva", "TVA", ("Montant TVA",), False, "montant", "controle"),
        FieldSpec("ttc", "TTC", ("Total TTC", "Montant TTC"), False, "montant", "controle"),
        FieldSpec("n_compte", "N° compte", ("N compte", "Compte", "Compte général", "Numéro de compte"), False, "compte"),
        FieldSpec("date_debut", "Date début", ("Date debut", "Début", "Start date"), False, "date"),
        FieldSpec("date_fin", "Date fin", ("Date fin", "Fin", "End date"), False, "date"),
        FieldSpec("raisons", "Raisons", ("Raison", "Motif"), False, "texte"),
        FieldSpec("actions", "Actions", ("Action", "Action à effectuer"), False, "texte"),
    ),
    ("aae", "avoirs a etablir", "avoirs etablir"),
    ("libelle facture", "tva pct", "raisons", "actions"),
    ("date facturation anticipee", "jours", "prorata", "ca p l", "pca bilan"),
    10,
)


class AaeImportError(ValueError):
    """Structure AAE absente ou valeur impossible à normaliser."""


_REQUIRED = ("client", "libelle_facture", "montant_ht")


def _mapped_value(row: Mapping[str, Any], key: str) -> Any:
    return row.get(key)


def to_aae_frame(
    detection: DetectionResult,
    mapping_confirme: Mapping[str, Any] | None = None,
    options: Mapping[str, Any] | None = None,
) -> pd.DataFrame:
    """Convertit les lignes détectées au schéma AAE sans reprendre TVA/TTC."""
    if not isinstance(detection, DetectionResult):
        raise TypeError("Un résultat DetectionResult est attendu.")
    options = options or {}
    if detection.status == "type_incompatible":
        raise AaeImportError(detection.alerts[-1] if detection.alerts else "Type de fichier AAE non confirmé.")
    if detection.status == "type_incertain" and not options.get("confirm_type", False):
        raise AaeImportError("Type de fichier incertain : confirmez qu'il s'agit d'une feuille AAE.")
    mapping = mapping_confirme or detection.mapping
    missing = [key for key in _REQUIRED if key not in mapping]
    if missing:
        raise AaeImportError(f"Colonnes AAE obligatoires absentes : {', '.join(missing)}.")
    default_account = str(options.get("default_account", "706"))
    warnings = options.setdefault("warnings", []) if isinstance(options, dict) else []
    source_name = str(options.get("source_name", detection.source_name))
    rows: list[dict[str, Any]] = []
    controls: list[dict[str, Any]] = []
    for item in detection.rows:
        source_line = item.get("_source_row")
        try:
            client = clean_text(_mapped_value(item, "client"))
            label = clean_text(_mapped_value(item, "libelle_facture"))
            amount = parse_amount(_mapped_value(item, "montant_ht"))
            analytic = clean_text(_mapped_value(item, "code_analytique"))
            rate = parse_rate(_mapped_value(item, "tva_pct")) if "tva_pct" in mapping else None
            start = parse_date(_mapped_value(item, "date_debut")) if "date_debut" in mapping else None
            end = parse_date(_mapped_value(item, "date_fin")) if "date_fin" in mapping else None
        except (ValueError, TypeError) as exc:
            warnings.append(f"Ligne {source_line}: conversion à vérifier ({exc}).")
            client = clean_text(_mapped_value(item, "client"))
            label = clean_text(_mapped_value(item, "libelle_facture"))
            amount = _mapped_value(item, "montant_ht")
            analytic = clean_text(_mapped_value(item, "code_analytique"))
            rate, start, end = _mapped_value(item, "tva_pct"), _mapped_value(item, "date_debut"), _mapped_value(item, "date_fin")
        account = clean_text(_mapped_value(item, "n_compte")) if "n_compte" in mapping else ""
        if not account:
            account = default_account
            warnings.append(f"Ligne {source_line}: compte absent, compte par défaut {default_account}.")
        rows.append({
            "Client": client, "Libellé facture": label, "Montant HT": amount,
            "Code analytique": analytic, "TVA %": rate, "TVA": None, "TTC": None,
            "N° compte": account, "Date début": start, "Date fin": end,
            "Raisons": clean_text(_mapped_value(item, "raisons")),
            "Actions": clean_text(_mapped_value(item, "actions")),
            "Source": f"Import : {source_name}", "Ligne fichier": source_line,
            "Statut": None,
        })
        controls.append({"line": source_line, "TVA": _mapped_value(item, "tva"), "TTC": _mapped_value(item, "ttc")})
    frame = empty_aae_frame()
    if rows:
        frame = pd.DataFrame(rows)
        for column in AAE_ALL_COLUMNS:
            if column not in frame.columns:
                frame[column] = None
        frame = frame.loc[:, list(AAE_ALL_COLUMNS)]
    # Les contrôles d'origine ne polluent pas la grille, mais restent accessibles
    # à reconcile() et à l'interface via les attributs du DataFrame.
    frame.attrs["aae_import_controls"] = controls
    frame.attrs["aae_import_warnings"] = list(warnings)
    frame.attrs["aae_detection"] = detection
    return frame


def _total_value(detection: DetectionResult, key: str) -> Decimal | None:
    if not detection.total_values:
        return None
    try:
        return parse_amount(detection.total_values.get(key))
    except (ValueError, TypeError):
        return None


def reconcile(
    frame: pd.DataFrame,
    detection: DetectionResult,
    referentiel: Mapping[str, Decimal],
    *,
    tolerance: Decimal = Decimal("0.01"),
) -> dict[str, Any]:
    """Compare les totaux/contrôles du fichier avec les valeurs recalculées."""
    if not isinstance(frame, pd.DataFrame) or not isinstance(detection, DetectionResult):
        raise TypeError("Un DataFrame et un DetectionResult sont nécessaires.")
    calculated = apply_aae(frame, referentiel)
    totals = compute_totals(calculated)
    file_ht = _total_value(detection, "montant_ht")
    file_tva = _total_value(detection, "tva")
    file_ttc = _total_value(detection, "ttc")
    alerts: list[str] = []
    def gap(file_value: Decimal | None, calculated_value: Decimal) -> Decimal | None:
        return None if file_value is None else round_money(file_value - calculated_value)
    ht_gap, tva_gap, ttc_gap = gap(file_ht, totals["total_ht"]), gap(file_tva, totals["total_tva"]), gap(file_ttc, totals["total_ttc"])
    if ht_gap not in (None, Decimal("0.00")):
        alerts.append(f"Total HT du fichier différent de la somme des lignes (écart {abs(ht_gap):,.2f}).")
    if tva_gap is not None and abs(tva_gap) > tolerance * max(len(frame), 1):
        alerts.append(f"Total TVA du fichier différent de la TVA recalculée (écart {abs(tva_gap):,.2f}).")
    if ttc_gap is not None and abs(ttc_gap) > tolerance * max(len(frame), 1):
        alerts.append(f"Total TTC du fichier différent du TTC recalculé (écart {abs(ttc_gap):,.2f}).")
    controls = frame.attrs.get("aae_import_controls", [])
    line_control_alerts: list[str] = []
    for position, control in enumerate(controls):
        if position >= len(calculated):
            break
        for name, expected in (("TVA", calculated.iloc[position].get("TVA")), ("TTC", calculated.iloc[position].get("TTC"))):
            raw = control.get(name)
            if raw is None or str(raw).strip() == "":
                continue
            try:
                actual = parse_amount(raw)
            except ValueError:
                actual = None
            if expected is None or actual is None or abs(actual - expected) > tolerance:
                line_control_alerts.append(f"Ligne {control.get('line')}: {name} du fichier différent du montant recalculé.")
    alerts.extend(line_control_alerts)
    clients_unknown = sorted({normalize_client(value) for value in frame.get("Client", []) if vat_rate_for(value, referentiel) is None})
    return {
        "total_ht_fichier": file_ht, "total_ht_lignes": totals["total_ht"], "ecart_ht": ht_gap,
        "total_tva_fichier": file_tva, "total_tva_recalculee": totals["total_tva"], "ecart_tva": tva_gap,
        "total_ttc_fichier": file_ttc, "total_ttc_recalcule": totals["total_ttc"], "ecart_ttc": ttc_gap,
        "clients_absents_referentiel": clients_unknown,
        "alerts": alerts,
        "coherent": (ht_gap in (None, Decimal("0.00")) and
                      (tva_gap is None or abs(tva_gap) <= tolerance * max(len(frame), 1)) and
                      (ttc_gap is None or abs(ttc_gap) <= tolerance * max(len(frame), 1)) and
                      not line_control_alerts),
    }
