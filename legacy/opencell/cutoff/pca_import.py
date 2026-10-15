"""Spécification PCA et normalisation des résultats du détecteur générique."""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

import pandas as pd

from .detection import DetectionResult, FieldSpec, TableSpec
from .money import round_money
from .parsing import clean_text, parse_amount, parse_date
from .pca import apply_pca, compute_totals
from .schema import PCA_ALL_COLUMNS, PCA_COLUMNS, empty_pca_frame

PCA_SPEC = TableSpec(
    "PCA",
    (
        FieldSpec("client", "Client", ("Customer",), True, "texte"),
        FieldSpec("n_facture", "N° facture", ("N facture", "Numéro de facture", "Invoice number", "Facture"), False, "texte"),
        FieldSpec("montant_ht", "Montant HT", ("HT", "Amount ex VAT", "Montant hors taxe"), True, "montant"),
        FieldSpec("code_analytique", "Code analytique", ("Analytique", "Analytic code"), False, "code"),
        FieldSpec("date_debut", "Date début", ("Début", "Date debut", "Start date"), True, "date"),
        FieldSpec("date_fin", "Date fin", ("Fin", "End date"), True, "date"),
        FieldSpec("compte", "Compte", ("Compte général", "N° compte", "Account"), False, "compte"),
        FieldSpec("jours", "Jours", (), False, "texte", "controle"),
        FieldSpec("prorata", "Prorata", (), False, "texte", "controle"),
        FieldSpec("ca_pl", "CA P/L", ("CA PL",), False, "montant", "controle"),
        FieldSpec("pca_bilan", "PCA bilan", ("PCA",), False, "montant", "controle"),
    ),
    ("pca", "produits constates d'avance", "produits constates d avance"),
    ("n facture", "jours", "prorata", "ca p/l", "pca bilan"),
    ("tva", "ttc", "libelle facture"),
)


class PcaImportError(ValueError):
    """Structure PCA absente ou valeur impossible à normaliser."""


_DATA_FIELDS = {"client", "n_facture", "montant_ht", "code_analytique", "date_debut", "date_fin", "compte"}


def _mapped_value(row: Mapping[str, Any], key: str) -> Any:
    return row.get(key)


def to_pca_frame(detection: DetectionResult, mapping_confirme: Mapping[str, Any] | None = None, options: Mapping[str, Any] | None = None) -> pd.DataFrame:
    """Convertit les lignes détectées vers le schéma PCA.

    Les colonnes calculées présentes dans le fichier sont ignorées et seront
    recalculées par ``apply_pca`` après confirmation de la clôture.
    """
    if not isinstance(detection, DetectionResult):
        raise TypeError("Un résultat DetectionResult est attendu.")
    options = options or {}
    mapping = mapping_confirme or detection.mapping
    missing = [key for key in ("client", "montant_ht", "date_debut", "date_fin") if key not in mapping]
    if missing:
        raise PcaImportError(f"Colonnes PCA obligatoires absentes : {', '.join(missing)}.")
    rows: list[dict[str, Any]] = []
    default_account = str(options.get("default_account", "706"))
    warnings = options.setdefault("warnings", []) if isinstance(options, dict) else []
    for item in detection.rows:
        try:
            client = clean_text(_mapped_value(item, "client"))
            invoice = clean_text(_mapped_value(item, "n_facture"))
            amount = parse_amount(_mapped_value(item, "montant_ht"))
            start = parse_date(_mapped_value(item, "date_debut"))
            end = parse_date(_mapped_value(item, "date_fin"))
            analytic = clean_text(_mapped_value(item, "code_analytique"))
            account = clean_text(_mapped_value(item, "compte")) if "compte" in mapping else ""
        except ValueError as exc:
            # Les valeurs invalides restent dans la grille pour que P2/P6 les
            # signale ; elles ne sont jamais supprimées silencieusement.
            client = clean_text(_mapped_value(item, "client")); invoice = clean_text(_mapped_value(item, "n_facture"))
            amount = _mapped_value(item, "montant_ht"); start = _mapped_value(item, "date_debut"); end = _mapped_value(item, "date_fin"); analytic = clean_text(_mapped_value(item, "code_analytique")); account = clean_text(_mapped_value(item, "compte")) if "compte" in mapping else ""
            warnings.append(f"Ligne {item.get('_source_row')}: conversion à vérifier ({exc}).")
        if not account:
            account = default_account
            warnings.append(f"Ligne {item.get('_source_row')}: compte absent, compte par défaut {default_account}.")
        rows.append({"Client": client, "N° facture": invoice, "Montant HT": amount,
                     "Code analytique": analytic, "Date début": start, "Date fin": end,
                     "Compte": account, "Source": f"Import : {detection.source_name}",
                     "Ligne fichier": item.get("_source_row")})
    frame = empty_pca_frame()
    if rows:
        frame = pd.DataFrame(rows)
        for column in PCA_ALL_COLUMNS:
            if column not in frame.columns:
                frame[column] = None
        frame = frame.loc[:, list(PCA_ALL_COLUMNS)]
    return frame


def reconcile(frame: pd.DataFrame, detection: DetectionResult, date_cloture: Any) -> dict[str, Any]:
    """Rapproche les totaux annoncés par le fichier avec les valeurs recalculées."""
    if not isinstance(frame, pd.DataFrame) or not isinstance(detection, DetectionResult):
        raise TypeError("Un DataFrame et un DetectionResult sont nécessaires.")
    calculated = apply_pca(frame, date_cloture)
    totals = compute_totals(calculated)
    file_ht = parse_amount(detection.total_values.get("montant_ht")) if detection.total_values else None
    file_pca = parse_amount(detection.total_values.get("pca_bilan")) if detection.total_values else None
    alerts: list[str] = []
    ht_gap = None if file_ht is None else round_money(file_ht - totals["total_ht"])
    pca_gap = None if file_pca is None else round_money(file_pca - totals["total_pca"])
    if ht_gap is not None and ht_gap != Decimal("0.00"):
        alerts.append(f"Total HT du fichier {file_ht:,.2f} différent de la somme des lignes {totals['total_ht']:,.2f} (écart {abs(ht_gap):,.2f}).")
    # Le total Excel peut conserver les fractions non arrondies alors que
    # l'application arrondit chaque ligne : la tolérance est de 0,01 € par
    # ligne, comme défini dans le guide.
    pca_tolerance = Decimal("0.01") * Decimal(max(len(frame), 1))
    if pca_gap is not None and abs(pca_gap) > pca_tolerance:
        alerts.append(f"PCA du fichier différent du PCA recalculé (écart {abs(pca_gap):,.2f}).")
    pca_coherent = pca_gap is None or abs(pca_gap) <= pca_tolerance
    return {"total_ht_fichier": file_ht, "total_ht_lignes": totals["total_ht"], "ecart_ht": ht_gap,
            "pca_fichier": file_pca, "pca_recalcule": totals["total_pca"], "ecart_pca": pca_gap,
            "coherent": (ht_gap in (None, Decimal("0.00")) and pca_coherent),
            "alerts": alerts}
