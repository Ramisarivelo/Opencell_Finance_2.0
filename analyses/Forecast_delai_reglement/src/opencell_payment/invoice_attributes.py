"""T4 — Attributs descriptifs au niveau facture, sans usage de variables cibles.

Références :
- Spécification §4.3 (dictionnaire initial), §7.3 (historique client « as of »),
  §7.4 (traçabilité des variables) ;
- BR-17 (catégorie contradictoire), BR-19 (pas de fusion approximative),
  BR-22 (entrées originales préservées).

Ces attributs servent uniquement à l'EDA et aux baselines de T4 (client,
catégorie, conditions de paiement, date théorique source). Ils ne constituent
pas la matrice de features de T6 et ne sont pas utilisés pour construire la
cible.

Règles :
- un conflit de client ou de catégorie au sein d'une facture canonique est
  signalé explicitement ; aucune valeur n'est choisie silencieusement ;
- les identifiants client sont pseudonymisés (SHA-256 tronqué) : aucun nom
  client n'est écrit dans les tables ou figures T4 ;
- ``Date payment expected`` est conservée uniquement comme comparateur B0
  (OPEN_DECISION OD-02), jamais comme variable du modèle.
"""

from __future__ import annotations

import hashlib
from typing import Iterable

import pandas as pd

from .config import HISTORICAL_SOURCES, HISTORICAL_TRANSTYPE
from .grain import filter_historical_invoices

CLIENT_COLUMN = "End customer"
BILLABLE_CLIENT_COLUMN = "Billable customer"
CATEGORY_COLUMN = "Revenue category"
SUBCATEGORY_COLUMN = "Revenue sub-category"
TERMS_COLUMN = "Payment terms"
EXPECTED_DATE_COLUMN = "Date payment expected"

DESCRIPTOR_COLUMNS: tuple[str, ...] = (
    "Source",
    "Invoice ID",
    "client_id",
    "revenue_category",
    "revenue_sub_category",
    "payment_terms",
    "date_payment_expected",
    "client_conflict",
    "category_conflict",
    "terms_conflict",
    "expected_date_conflict",
)


def _clean_text(value: object) -> str | None:
    if value is None or pd.isna(value):
        return None
    text = str(value).strip()
    return text or None


def anonymize_client(value: object) -> str | None:
    """Pseudonymise un client par un hash tronqué, stable et non nominatif."""
    text = _clean_text(value)
    if text is None:
        return None
    digest = hashlib.sha256(text.casefold().encode("utf-8")).hexdigest()
    return f"CL-{digest[:10].upper()}"


def _first_non_null(series: pd.Series) -> object:
    non_null = series.dropna()
    if non_null.empty:
        return None
    return non_null.iloc[0]


def _n_distinct_non_null(series: pd.Series) -> int:
    non_null = series.dropna()
    cleaned = non_null.astype("string").str.strip()
    cleaned = cleaned[cleaned != ""]
    return int(cleaned.nunique())


def build_invoice_descriptors(
    frame: pd.DataFrame,
    sources: Iterable[str] = HISTORICAL_SOURCES,
    transtype: str = HISTORICAL_TRANSTYPE,
) -> pd.DataFrame:
    """Construit les attributs descriptifs d'une facture ``Source + Invoice ID``.

    Le client est ``End customer``, avec repli sur ``Billable customer`` si le
    premier est absent. Un conflit de valeurs rend ``client_id`` nul (le client
    n'est pas inventé) et pose ``client_conflict = True``.
    """
    subset = filter_historical_invoices(frame, sources=sources, transtype=transtype)
    required = [
        "Source",
        "Invoice ID",
        CLIENT_COLUMN,
        BILLABLE_CLIENT_COLUMN,
        CATEGORY_COLUMN,
        SUBCATEGORY_COLUMN,
        TERMS_COLUMN,
        EXPECTED_DATE_COLUMN,
    ]
    missing = [c for c in required if c not in subset.columns]
    if missing:
        raise ValueError(f"build_invoice_descriptors: colonnes absentes {sorted(missing)}")

    records: list[dict[str, object]] = []
    grouped = subset.groupby(["Source", "Invoice ID"], dropna=False, observed=True)
    for (source, invoice_id), group in grouped:
        client_values = group[CLIENT_COLUMN]
        if _n_distinct_non_null(client_values) == 0:
            client_values = group[BILLABLE_CLIENT_COLUMN]
        client_value = _first_non_null(client_values)
        client_conflict = _n_distinct_non_null(client_values) > 1

        category_value = _first_non_null(group[CATEGORY_COLUMN])
        category_conflict = _n_distinct_non_null(group[CATEGORY_COLUMN]) > 1

        terms_value = _first_non_null(group[TERMS_COLUMN])
        terms_conflict = _n_distinct_non_null(group[TERMS_COLUMN]) > 1

        expected_raw = _first_non_null(group[EXPECTED_DATE_COLUMN])
        expected_date = pd.to_datetime(expected_raw, errors="coerce") if expected_raw is not None else pd.NaT
        expected_conflict = _n_distinct_non_null(group[EXPECTED_DATE_COLUMN]) > 1

        records.append(
            {
                "Source": source,
                "Invoice ID": invoice_id,
                "client_id": None if client_conflict else anonymize_client(client_value),
                "revenue_category": "REVIEW_CONFLICT" if category_conflict else category_value,
                "revenue_sub_category": _clean_text(
                    _first_non_null(group[SUBCATEGORY_COLUMN])
                ),
                "payment_terms": (
                    "REVIEW_CONFLICT" if terms_conflict else (_clean_text(terms_value) or "MISSING")
                ),
                "date_payment_expected": expected_date,
                "client_conflict": bool(client_conflict),
                "category_conflict": bool(category_conflict),
                "terms_conflict": bool(terms_conflict),
                "expected_date_conflict": bool(expected_conflict),
            }
        )

    descriptors = pd.DataFrame(records, columns=DESCRIPTOR_COLUMNS)
    return descriptors.sort_values(["Source", "Invoice ID"], kind="mergesort").reset_index(
        drop=True
    )


def attach_invoice_descriptors(
    invoices: pd.DataFrame,
    descriptors: pd.DataFrame,
) -> pd.DataFrame:
    """Joint les attributs descriptifs sans perdre ni dupliquer de facture."""
    required = ["Source", "Invoice ID"]
    missing = [c for c in required if c not in invoices.columns]
    if missing:
        raise ValueError(f"attach_invoice_descriptors: colonnes absentes {sorted(missing)}")
    missing = [c for c in required if c not in descriptors.columns]
    if missing:
        raise ValueError(f"attach_invoice_descriptors: descripteurs sans {sorted(missing)}")

    if descriptors.duplicated(subset=required).any():
        raise ValueError("attach_invoice_descriptors: descripteurs dupliqués")

    merged = invoices.merge(descriptors, on=required, how="left", validate="1:1")
    if len(merged) != len(invoices):
        raise RuntimeError("attach_invoice_descriptors: fusion non 1:1")
    return merged
