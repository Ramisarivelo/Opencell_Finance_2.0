"""T2 — Grain de l'historique et table des factures canoniques.

Références :
- Spécification, étape T2 « Grain et événements », §4.2 (grain attendu) ;
- Guide OpenCode, sous-tâches D4/D5 (grain et scénarios) ;
- BR-02 (historique autorisé), BR-18/19/21 (identité d'événement).

Règles :
- aucune ligne source n'est supprimée ni modifiée ;
- un conflit de ``Date paid`` ou ``Invoice date`` au sein d'un groupe
  ``Source + Invoice ID`` n'est jamais masqué par un ``max``/``min`` : le
  groupe est marqué ``REVIEW`` avec le motif ;
- le scénario et les montants ne font pas partie de la clé d'agrégation
  historique : les montants sont conservés par scénario pour le cash.
"""

from __future__ import annotations

import hashlib
import logging
from typing import Iterable

import pandas as pd

from .config import (
    HISTORICAL_IDENTITY_COLUMNS,
    HISTORICAL_SOURCES,
    HISTORICAL_TRANSTYPE,
)

logger = logging.getLogger(__name__)

CANONICAL_INVOICE_ID = "canonical_invoice_id"
HISTORICAL_GROUP_KEY: tuple[str, ...] = ("Source", "Invoice ID")

QUALITY_OK = "OK"
QUALITY_REVIEW_DATE_PAID_CONFLICT = "REVIEW_DATE_PAID_CONFLICT"
QUALITY_REVIEW_INVOICE_DATE_CONFLICT = "REVIEW_INVOICE_DATE_CONFLICT"
QUALITY_REVIEW_IDENTITY_CONFLICT = "REVIEW_IDENTITY_CONFLICT"
QUALITY_MISSING_IDENTITY = "MISSING_IDENTITY"
QUALITY_OUT_OF_SCOPE = "OUT_OF_SCOPE"


def _require_columns(frame: pd.DataFrame, columns: Iterable[str], context: str) -> None:
    missing = [c for c in columns if c not in frame.columns]
    if missing:
        raise ValueError(f"{context}: colonnes absentes {sorted(missing)}")


def filter_historical_invoices(
    frame: pd.DataFrame,
    sources: Iterable[str] = HISTORICAL_SOURCES,
    transtype: str = HISTORICAL_TRANSTYPE,
) -> pd.DataFrame:
    """Sélectionne les lignes d'historique ``Invoice`` des sources autorisées.

    Aucune ligne n'est supprimée de ``frame`` : le sous-ensemble est retourné.
    """
    _require_columns(frame, ["Source", "TransType"], "filter_historical_invoices")
    sources_set = set(sources)
    mask = frame["Source"].isin(sources_set) & frame["TransType"].eq(transtype)
    subset = frame.loc[mask].copy()
    logger.info(
        "Historique sélectionné: %d lignes (sources=%s, TransType=%s)",
        len(subset),
        sorted(sources_set),
        transtype,
    )
    return subset


def historical_multiplicity(
    frame: pd.DataFrame,
    sources: Iterable[str] = HISTORICAL_SOURCES,
    transtype: str = HISTORICAL_TRANSTYPE,
) -> pd.DataFrame:
    """Multiplicité des lignes par ``Source + Invoice ID`` sur l'historique.

    Retourne, par facture candidate, le nombre de lignes, de scénarios et de
    périodes de reconnaissance observés.
    """
    subset = filter_historical_invoices(frame, sources=sources, transtype=transtype)
    _require_columns(
        subset,
        ["Source", "Invoice ID", "Scenario", "Period", *HISTORICAL_IDENTITY_COLUMNS],
        "historical_multiplicity",
    )
    grouped = subset.groupby(list(HISTORICAL_GROUP_KEY), dropna=False, observed=True)
    rows: list[dict[str, object]] = []
    for (source, invoice_id), group in grouped:
        scenario_count = int(group["Scenario"].nunique(dropna=True))
        period_count = int(group["Period"].nunique(dropna=True))
        rows.append(
            {
                "Source": source,
                "Invoice ID": invoice_id,
                "n_rows": int(len(group)),
                "n_scenarios": scenario_count,
                "n_periods": period_count,
                "n_invoice_date_distinct": int(
                    group["Invoice date"].dropna().astype("string").nunique()
                ),
                "n_date_paid_distinct": int(
                    group["Date paid"].dropna().astype("string").nunique()
                ),
            }
        )
    result = pd.DataFrame(rows)
    if not result.empty:
        result = result.sort_values(
            ["n_rows", "Source", "Invoice ID"], ascending=[False, True, True]
        ).reset_index(drop=True)
    return result


def build_canonical_invoices(
    frame: pd.DataFrame,
    sources: Iterable[str] = HISTORICAL_SOURCES,
    transtype: str = HISTORICAL_TRANSTYPE,
    identity_columns: Iterable[str] = HISTORICAL_IDENTITY_COLUMNS,
) -> pd.DataFrame:
    """Construit la table des factures historiques canoniques.

    Une facture canonique = un couple ``Source + Invoice ID`` après contrôle
    d'unicité des champs identitaires. Les conflits produisent un statut
    ``REVIEW_*`` et un ``review_reason`` ; la valeur retenue est la première
    valeur observée (tri stable), jamais un ``max``/``min`` silencieux.

    Colonnes ajoutées : ``canonical_invoice_id``, ``n_rows``,
    ``n_scenarios``, ``n_periods``, ``canonical_quality``,
    ``review_reason``, ``source_row_ids``.
    """
    subset = filter_historical_invoices(frame, sources=sources, transtype=transtype)
    identity = list(identity_columns)
    _require_columns(
        subset,
        [*HISTORICAL_GROUP_KEY, "Scenario", "Period", *identity],
        "build_canonical_invoices",
    )

    # Identifiant de ligne source pour la traçabilité (position dans frame d'entrée).
    subset = subset.copy()
    subset["_source_row_position"] = subset.index

    grouped = subset.groupby(list(HISTORICAL_GROUP_KEY), dropna=False, observed=True)
    records: list[dict[str, object]] = []
    for (source, invoice_id), group in grouped:
        first = group.iloc[0]
        reasons: list[str] = []
        source_missing = bool(pd.isna(source)) or str(source).strip() == ""
        invoice_missing = bool(pd.isna(invoice_id)) or str(invoice_id).strip() == ""
        for column in identity:
            non_null = group[column].dropna()
            non_null = non_null.astype("string").str.strip()
            non_null = non_null[non_null != ""]
            distinct = non_null.nunique()
            if distinct > 1:
                reasons.append(f"{column}_CONFLICT({distinct})")

        if source_missing or invoice_missing:
            quality = QUALITY_MISSING_IDENTITY
        elif any(reason.startswith("Date paid_") for reason in reasons):
            quality = QUALITY_REVIEW_DATE_PAID_CONFLICT
        elif any(reason.startswith("Invoice date_") for reason in reasons):
            quality = QUALITY_REVIEW_INVOICE_DATE_CONFLICT
        elif reasons:
            quality = QUALITY_REVIEW_IDENTITY_CONFLICT
        else:
            quality = QUALITY_OK

        row: dict[str, object] = {
            CANONICAL_INVOICE_ID: hashlib.sha256(
                f"{source}|{invoice_id}".encode("utf-8")
            ).hexdigest()[:16],
            "Source": source,
            "Invoice ID": invoice_id,
            "n_rows": int(len(group)),
            "n_scenarios": int(group["Scenario"].nunique(dropna=True)),
            "n_periods": int(group["Period"].nunique(dropna=True)),
            "canonical_quality": quality,
            "review_reason": "; ".join(reasons),
            "source_row_ids": ",".join(str(int(v)) for v in group["_source_row_position"]),
        }
        for column in identity:
            value = first[column]
            row[f"canonical_{column}"] = value
        records.append(row)

    canonical = pd.DataFrame(records)
    if not canonical.empty:
        canonical = canonical.sort_values(["Source", "Invoice ID"], kind="mergesort").reset_index(
            drop=True
        )
    logger.info(
        "Factures canoniques: %d (OK=%d, review=%d, missing_identity=%d)",
        len(canonical),
        int((canonical["canonical_quality"] == QUALITY_OK).sum()) if not canonical.empty else 0,
        int(canonical["canonical_quality"].str.startswith("REVIEW").sum())
        if not canonical.empty
        else 0,
        int((canonical["canonical_quality"] == QUALITY_MISSING_IDENTITY).sum())
        if not canonical.empty
        else 0,
    )
    return canonical


def grain_summary(
    multiplicity: pd.DataFrame,
    canonical: pd.DataFrame,
    total_historical_rows: int,
) -> pd.DataFrame:
    """Synthèse du grain historique pour le rapport T2."""
    rows: list[dict[str, object]] = [
        {"metric": "n_historical_rows", "value": int(total_historical_rows)},
        {"metric": "n_canonical_invoices", "value": int(len(canonical))},
    ]
    if not multiplicity.empty:
        rows.extend(
            [
                {"metric": "rows_per_invoice_min", "value": int(multiplicity["n_rows"].min())},
                {
                    "metric": "rows_per_invoice_median",
                    "value": float(multiplicity["n_rows"].median()),
                },
                {"metric": "rows_per_invoice_max", "value": int(multiplicity["n_rows"].max())},
                {
                    "metric": "n_invoices_with_multiple_scenarios",
                    "value": int((multiplicity["n_scenarios"] > 1).sum()),
                },
                {
                    "metric": "n_invoices_with_multiple_periods",
                    "value": int((multiplicity["n_periods"] > 1).sum()),
                },
            ]
        )
    if not canonical.empty:
        quality_counts = canonical["canonical_quality"].value_counts()
        for quality, count in quality_counts.items():
            rows.append({"metric": f"canonical_quality_{quality}", "value": int(count)})
    return pd.DataFrame(rows)
