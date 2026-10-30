"""T6 — Features as-of, dictionnaire des variables et contrôles anti-fuite.

Références :
- Spécification étape T6 « Features » et tableau 14 (variables candidates) ;
- BR-09 (Date paid interdite en X), BR-18/BR-21 (invariance scénario) ;
- guide §H (features disponibles à l'origine, historique client, tests de fuite).

Principes :
- la date de coupure des features est la veille de la date de facture de la
  facture cible : seules les factures antérieures et les paiements connus à
  cette date sont utilisés ;
- la facture cible est toujours exclue de son propre historique ;
- les montants, devises, statuts, dates de paiement et dérivés de la cible sont
  interdits dans la matrice X (tableau 9 de la spécification) ;
- aucune valeur n'est imputée en T6 : les absences restent visibles et seront
  traitées explicitement dans les modèles T7/T8.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

import pandas as pd

from .config import (
    HISTORICAL_SOURCES,
    HISTORICAL_TRANSTYPE,
    T6_LATE_THRESHOLD_DAYS,
    T6_RECENT_WINDOW_DAYS,
)
from .grain import filter_historical_invoices
from .invoice_attributes import build_invoice_descriptors

TARGET_ID_COLUMN = "target_id"
CANONICAL_INVOICE_ID = "canonical_invoice_id"
INVOICE_DATE_COLUMN = "canonical_Invoice date"
DATE_PAID_COLUMN = "canonical_Date paid"

CALENDAR_ORIGIN_YEAR = 2015
CALENDAR_ORIGIN_MONTH = 1

STATIC_COLUMNS: tuple[str, ...] = (
    "Source",
    "Invoice ID",
    "client_id",
    "revenue_category",
    "revenue_sub_category",
    "code_prefix",
    "project",
    "payment_terms",
    "client_conflict",
    "category_conflict",
    "subcategory_conflict",
    "code_conflict",
    "project_conflict",
    "terms_conflict",
)

CALENDAR_FEATURE_COLUMNS: tuple[str, ...] = (
    "invoice_month",
    "invoice_quarter",
    "invoice_weekday",
    "invoice_day_of_month",
    "invoice_month_index",
)

HISTORY_FEATURE_COLUMNS: tuple[str, ...] = (
    "history_available",
    "client_n_prior_invoices",
    "client_n_prior_observed",
    "client_n_prior_open",
    "client_prior_observed_ratio",
    "client_prior_median_delay",
    "client_prior_p25_delay",
    "client_prior_p75_delay",
    "client_prior_mean_delay",
    "client_prior_p90_delay",
    "client_prior_std_delay",
    "client_prior_share_late_30",
    "client_prior_last_delay",
    "client_prior_recent_median_delay",
    "client_prior_delay_trend",
    "client_prior_n_categories",
    "client_tenure_days",
    "category_n_prior_observed",
    "category_prior_median_delay",
)

HISTORY_AUDIT_COLUMNS: tuple[str, ...] = (
    CANONICAL_INVOICE_ID,
    "feature_cutoff",
)


@dataclass(frozen=True)
class FeatureDefinition:
    """Définition documentée d'une variable ou d'un champ exclu."""

    name: str
    family: str
    dtype: str
    source: str
    available_at: str
    forecast_available: bool
    primary_matrix: bool
    leakage_risk: str
    description: str


def _feature(
    name: str,
    family: str,
    dtype: str,
    source: str,
    available_at: str,
    *,
    forecast_available: bool = True,
    primary_matrix: bool = True,
    leakage_risk: str = "faible",
    description: str = "",
) -> FeatureDefinition:
    return FeatureDefinition(
        name=name,
        family=family,
        dtype=dtype,
        source=source,
        available_at=available_at,
        forecast_available=forecast_available,
        primary_matrix=primary_matrix,
        leakage_risk=leakage_risk,
        description=description,
    )


FEATURE_DEFINITIONS: tuple[FeatureDefinition, ...] = (
    _feature(
        "client_id",
        "client",
        "categorical",
        "End customer / Billable customer",
        "date de facture",
        description="Client pseudonymisé ; nul si conflit.",
    ),
    _feature(
        "revenue_category",
        "catégorie",
        "categorical",
        "Revenue category / code SU-PS",
        "date de facture",
        description="Catégorie de revenu auditée.",
    ),
    _feature(
        "revenue_sub_category",
        "catégorie",
        "categorical",
        "Revenue sub-category",
        "date de facture",
        description="Sous-catégorie ; REVIEW_CONFLICT si divergence.",
    ),
    _feature(
        "code_prefix",
        "catégorie",
        "categorical",
        "Long code",
        "date de facture",
        description="Préfixe SU (License), PS (Professional services) ou OTHER.",
    ),
    _feature(
        "project",
        "projet",
        "categorical",
        "Project",
        "date de facture",
        description="Projet de rattachement ; REVIEW_CONFLICT si divergence.",
    ),
    _feature(
        "invoice_month",
        "calendrier",
        "integer",
        "Invoice date",
        "date de facture",
        description="Mois calendaire 1-12.",
    ),
    _feature(
        "invoice_quarter",
        "calendrier",
        "integer",
        "Invoice date",
        "date de facture",
        description="Trimestre 1-4.",
    ),
    _feature(
        "invoice_weekday",
        "calendrier",
        "integer",
        "Invoice date",
        "date de facture",
        description="Jour de semaine, lundi=0.",
    ),
    _feature(
        "invoice_day_of_month",
        "calendrier",
        "integer",
        "Invoice date",
        "date de facture",
        description="Jour du mois.",
    ),
    _feature(
        "invoice_month_index",
        "calendrier",
        "integer",
        "Invoice date",
        "date de facture",
        description="Mois depuis 2015-01, pour une tendance temporelle.",
    ),
    _feature(
        "history_available",
        "historique client",
        "boolean",
        "Date paid antérieure",
        "veille de la date de facture",
        description="Au moins un paiement client observable avant la coupure.",
    ),
    _feature(
        "client_n_prior_invoices",
        "historique client",
        "integer",
        "Invoice date",
        "veille de la date de facture",
        description="Nombre de factures client antérieures.",
    ),
    _feature(
        "client_n_prior_observed",
        "historique client",
        "integer",
        "Date paid",
        "veille de la date de facture",
        description="Paiements client observés avant la coupure.",
    ),
    _feature(
        "client_n_prior_open",
        "historique client",
        "integer",
        "Date paid / statut",
        "veille de la date de facture",
        description="Factures client antérieures encore ouvertes à la coupure.",
    ),
    _feature(
        "client_prior_observed_ratio",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Part des factures antérieures déjà réglées.",
    ),
    _feature(
        "client_prior_median_delay",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Médiane des délais client observés.",
    ),
    _feature(
        "client_prior_mean_delay",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Moyenne des délais client observés.",
    ),
    _feature(
        "client_prior_p90_delay",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="90e centile des délais client observés.",
    ),
    _feature(
        "client_prior_std_delay",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Écart-type des délais client observés.",
    ),
    _feature(
        "client_prior_share_late_30",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Part des paiements client à plus de 30 jours.",
    ),
    _feature(
        "client_prior_last_delay",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Dernier délai client observé avant la coupure.",
    ),
    _feature(
        "client_prior_recent_median_delay",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Médiane des délais sur les 365 jours précédant la coupure.",
    ),
    _feature(
        "client_prior_delay_trend",
        "historique client",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Écart entre médiane récente et médiane historique.",
    ),
    _feature(
        "client_prior_n_categories",
        "historique client",
        "integer",
        "Revenue category",
        "veille de la date de facture",
        description="Nombre de catégories distinctes déjà facturées au client.",
    ),
    _feature(
        "client_tenure_days",
        "historique client",
        "integer",
        "Invoice date",
        "veille de la date de facture",
        description="Ancienneté de la relation à la date de facture.",
    ),
    _feature(
        "category_n_prior_observed",
        "historique catégorie",
        "integer",
        "Date paid",
        "veille de la date de facture",
        description="Paiements observés dans la même catégorie.",
    ),
    _feature(
        "category_prior_median_delay",
        "historique catégorie",
        "float",
        "Date paid",
        "veille de la date de facture",
        description="Médiane des délais de la même catégorie.",
    ),
    _feature(
        "payment_terms",
        "contrat",
        "categorical",
        "Payment terms",
        "date de facture",
        forecast_available=False,
        primary_matrix=False,
        leakage_risk="absent du Forecast",
        description="Diagnostic historique seulement ; absent du Forecast.",
    ),
    _feature(
        "date_paid",
        "interdit",
        "date",
        "Date paid",
        "après paiement",
        forecast_available=False,
        primary_matrix=False,
        leakage_risk="cible",
        description="Cible historique ; interdite en X (BR-09).",
    ),
    _feature(
        "duration_days",
        "interdit",
        "float",
        "Date paid - Invoice date",
        "après paiement",
        forecast_available=False,
        primary_matrix=False,
        leakage_risk="cible",
        description="Durée réelle ; cible de survie.",
    ),
    _feature(
        "event",
        "interdit",
        "boolean",
        "Date paid / cutoff",
        "après paiement",
        forecast_available=False,
        primary_matrix=False,
        leakage_risk="cible",
        description="Indicateur de paiement observé ; cible.",
    ),
    _feature(
        "date_payment_expected",
        "interdit",
        "date",
        "Date payment expected",
        "date de facture",
        forecast_available=False,
        primary_matrix=False,
        leakage_risk="comparateur B0",
        description="Référence théorique ; exclue du modèle initial.",
    ),
    _feature(
        "amounts",
        "interdit",
        "float",
        "Base Amount Ex VAT / Amount Inc VAT",
        "date de facture",
        forecast_available=False,
        primary_matrix=False,
        leakage_risk="règle comptable non arbitrée",
        description="Montants exclus des prédicteurs de date (tableau 9, T14).",
    ),
    _feature(
        "collections_vatar",
        "interdit",
        "float",
        "Collections / VATAR_Booked / VATAR_Due",
        "après facture",
        forecast_available=False,
        primary_matrix=False,
        leakage_risk="information future",
        description="Suivi de recouvrement/TVA postérieur ; interdit.",
    ),
)

PRIMARY_FEATURE_COLUMNS: tuple[str, ...] = tuple(
    definition.name
    for definition in FEATURE_DEFINITIONS
    if definition.primary_matrix and definition.forecast_available
)

FEATURE_DICTIONARY_COLUMNS: tuple[str, ...] = (
    "name",
    "family",
    "dtype",
    "source",
    "available_at",
    "forecast_available",
    "primary_matrix",
    "leakage_risk",
    "description",
)

FORBIDDEN_FEATURE_COLUMNS: tuple[str, ...] = (
    "date_paid",
    "canonical_Date paid",
    "Date paid",
    "duration_days",
    "event",
    "target_state",
    "target_reason",
    "Date payment expected",
    "date_payment_expected",
    "Base Amount Ex VAT",
    "Amount Inc VAT",
    "Amount VAT",
    "MRR",
    "Revenue ITD",
    "Deferred subscription",
    "Revenue MTD",
    "AccruedRev incl VAT",
    "Accrued excl VAT",
    "BillingVAT",
    "Collections",
    "VATAR_Booked",
    "VATAR_Due",
    "VAT_Accrued",
    "Payment status",
    "payment_status_norm",
    "Deal status",
    "Scenario",
    "Due date",
)


def feature_dictionary_frame() -> pd.DataFrame:
    """Retourne le dictionnaire T6 sous forme tabulaire."""
    return pd.DataFrame(
        [
            {
                "name": definition.name,
                "family": definition.family,
                "dtype": definition.dtype,
                "source": definition.source,
                "available_at": definition.available_at,
                "forecast_available": definition.forecast_available,
                "primary_matrix": definition.primary_matrix,
                "leakage_risk": definition.leakage_risk,
                "description": definition.description,
            }
            for definition in FEATURE_DEFINITIONS
        ],
        columns=FEATURE_DICTIONARY_COLUMNS,
    )


def _clean_text(value: object) -> str | None:
    if value is None or pd.isna(value):
        return None
    text = str(value).strip()
    return text or None


def _first_non_null(series: pd.Series) -> object:
    non_null = series.dropna()
    if non_null.empty:
        return None
    return non_null.iloc[0]


def _n_distinct_non_null(series: pd.Series) -> int:
    non_null = series.dropna().astype("string").str.strip()
    non_null = non_null[non_null != ""]
    return int(non_null.nunique())


def code_prefix(value: object) -> str | None:
    """Déduit SU/PS du code projet, sans fusion approximative."""
    text = _clean_text(value)
    if text is None:
        return None
    prefix = text[:2].upper()
    return prefix if prefix in {"SU", "PS"} else "OTHER"


def build_static_invoice_features(
    t1: pd.DataFrame,
    sources: Iterable[str] = HISTORICAL_SOURCES,
    transtype: str = HISTORICAL_TRANSTYPE,
) -> pd.DataFrame:
    """Construit les attributs statiques d'une facture historique.

    Les conflits de client, catégorie, sous-catégorie, code ou projet sont
    signalés ; aucune valeur n'est choisie silencieusement. Les montants et la
    devise ne sont volontairement pas repris.
    """
    subset = filter_historical_invoices(t1, sources=sources, transtype=transtype)
    required = [
        "Source",
        "Invoice ID",
        "Long code",
        "Project",
        "Revenue sub-category",
    ]
    missing = [c for c in required if c not in subset.columns]
    if missing:
        raise ValueError(f"build_static_invoice_features: colonnes absentes {sorted(missing)}")

    descriptors = build_invoice_descriptors(t1, sources=sources, transtype=transtype)
    code_records: list[dict[str, object]] = []
    grouped = subset.groupby(["Source", "Invoice ID"], dropna=False, observed=True)
    for (source, invoice_id), group in grouped:
        long_code = _first_non_null(group["Long code"])
        code_conflict = _n_distinct_non_null(group["Long code"]) > 1
        project = _first_non_null(group["Project"])
        project_conflict = _n_distinct_non_null(group["Project"]) > 1
        subcategory = _first_non_null(group["Revenue sub-category"])
        subcategory_conflict = _n_distinct_non_null(group["Revenue sub-category"]) > 1
        code_records.append(
            {
                "Source": source,
                "Invoice ID": invoice_id,
                "long_code": _clean_text(long_code),
                "code_prefix": "REVIEW_CONFLICT" if code_conflict else code_prefix(long_code),
                "project": "REVIEW_CONFLICT" if project_conflict else _clean_text(project),
                "revenue_sub_category": (
                    "REVIEW_CONFLICT" if subcategory_conflict else _clean_text(subcategory)
                ),
                "code_conflict": bool(code_conflict),
                "project_conflict": bool(project_conflict),
                "subcategory_conflict": bool(subcategory_conflict),
            }
        )
    codes = pd.DataFrame(code_records)
    if codes.empty:
        return pd.DataFrame(columns=list(STATIC_COLUMNS))

    descriptors = descriptors.drop(columns=["revenue_sub_category"], errors="ignore")
    merged = descriptors.merge(
        codes,
        on=["Source", "Invoice ID"],
        how="left",
        validate="1:1",
    )
    if merged["code_conflict"].isna().any():
        raise RuntimeError("build_static_invoice_features: descripteurs de code manquants")
    for column in ("code_conflict", "project_conflict", "subcategory_conflict"):
        merged[column] = merged[column].fillna(False).astype(bool)
    merged = merged.loc[:, list(STATIC_COLUMNS)]
    return merged.sort_values(["Source", "Invoice ID"], kind="mergesort").reset_index(drop=True)


def add_calendar_features(frame: pd.DataFrame, invoice_date_column: str = "invoice_date") -> pd.DataFrame:
    """Ajoute les variables calendaires connues à la date de facture."""
    if invoice_date_column not in frame.columns:
        raise ValueError(f"add_calendar_features: colonne absente {invoice_date_column!r}")
    work = frame.copy()
    dates = pd.to_datetime(work[invoice_date_column], errors="coerce")
    work["invoice_month"] = dates.dt.month.astype("Int64")
    work["invoice_quarter"] = dates.dt.quarter.astype("Int64")
    work["invoice_weekday"] = dates.dt.weekday.astype("Int64")
    work["invoice_day_of_month"] = dates.dt.day.astype("Int64")
    work["invoice_month_index"] = (
        (dates.dt.year - CALENDAR_ORIGIN_YEAR) * 12 + (dates.dt.month - CALENDAR_ORIGIN_MONTH)
    ).astype("Int64")
    return work


def _empty_history_record() -> dict[str, object]:
    return {
        "history_available": False,
        "client_n_prior_invoices": 0,
        "client_n_prior_observed": 0,
        "client_n_prior_open": 0,
        "client_prior_observed_ratio": float("nan"),
        "client_prior_median_delay": float("nan"),
        "client_prior_mean_delay": float("nan"),
        "client_prior_p90_delay": float("nan"),
        "client_prior_std_delay": float("nan"),
        "client_prior_share_late_30": float("nan"),
        "client_prior_last_delay": float("nan"),
        "client_prior_recent_median_delay": float("nan"),
        "client_prior_delay_trend": float("nan"),
        "client_prior_n_categories": 0,
        "client_tenure_days": float("nan"),
        "category_n_prior_observed": 0,
        "category_prior_median_delay": float("nan"),
    }


def build_history_features(
    invoices: pd.DataFrame,
    *,
    invoice_id_column: str = CANONICAL_INVOICE_ID,
    client_column: str = "client_id",
    category_column: str = "revenue_category",
    invoice_date_column: str = "invoice_date",
    date_paid_column: str = "date_paid",
    recent_window_days: int = T6_RECENT_WINDOW_DAYS,
    late_threshold_days: int = T6_LATE_THRESHOLD_DAYS,
    as_of_date: str | pd.Timestamp | None = None,
    target_invoice_ids: Iterable[str] | None = None,
) -> pd.DataFrame:
    """Calcule les features à la veille de chaque facture, plafonnées au besoin.

    La facture cible est exclue de son historique. Un paiement n'est observé
    que si sa date est connue et antérieure ou égale à la veille de la facture
    cible ; les autres factures antérieures restent ouvertes à cette origine.
    ``as_of_date`` plafonne cette origine pour simuler un modèle entraîné à une
    clôture antérieure. ``target_invoice_ids`` limite le calcul aux seules
    factures demandées, sans retirer leurs factures d'historique candidates.
    """
    required = [
        invoice_id_column,
        client_column,
        category_column,
        invoice_date_column,
        date_paid_column,
    ]
    missing = [c for c in required if c not in invoices.columns]
    if missing:
        raise ValueError(f"build_history_features: colonnes absentes {sorted(missing)}")

    work = invoices.loc[:, required].copy()
    work["_id"] = work[invoice_id_column].astype("string")
    work["_client"] = work[client_column].astype("string")
    work["_category"] = work[category_column].astype("string")
    work["_invoice_date"] = pd.to_datetime(work[invoice_date_column], errors="coerce")
    work["_date_paid"] = pd.to_datetime(work[date_paid_column], errors="coerce")
    work["_delay"] = (work["_date_paid"] - work["_invoice_date"]).dt.days
    work.loc[work["_delay"] < 0, "_delay"] = pd.NA

    if work["_id"].isna().any():
        raise ValueError("build_history_features: identifiant de facture manquant")
    if work["_id"].duplicated().any():
        raise ValueError("build_history_features: identifiants de facture dupliqués")

    model_cutoff = pd.Timestamp(as_of_date).normalize() if as_of_date is not None else None
    if model_cutoff is not None and pd.isna(model_cutoff):
        raise ValueError("build_history_features: as_of_date invalide")
    selected_targets = (
        None if target_invoice_ids is None else frozenset(str(value) for value in target_invoice_ids)
    )
    if selected_targets is not None:
        available_targets = set(work["_id"].astype(str))
        missing_targets = sorted(selected_targets - available_targets)
        if missing_targets:
            raise ValueError(f"build_history_features: factures cibles absentes {missing_targets[:5]}")

    records: list[dict[str, object]] = []
    for _, record in work.iterrows():
        invoice_date = record["_invoice_date"]
        canonical_id = record["_id"]
        if selected_targets is not None and str(canonical_id) not in selected_targets:
            continue
        client = record["_client"]
        category = record["_category"]

        if pd.isna(invoice_date):
            history = _empty_history_record()
            history.update(
                {
                    CANONICAL_INVOICE_ID: canonical_id,
                    "feature_cutoff": pd.NaT,
                }
            )
            records.append(history)
            continue

        feature_cutoff = invoice_date - pd.Timedelta(days=1)
        if model_cutoff is not None:
            feature_cutoff = min(feature_cutoff, model_cutoff)
        prior = work.loc[
            work["_invoice_date"].le(feature_cutoff) & work["_id"].ne(canonical_id)
        ]

        client_prior = prior.iloc[0:0] if pd.isna(client) else prior.loc[prior["_client"].eq(client)]
        paid = client_prior["_date_paid"]
        invalid_paid = paid.notna() & paid.lt(client_prior["_invoice_date"])
        observed = client_prior.loc[
            paid.notna() & paid.ge(client_prior["_invoice_date"]) & paid.le(feature_cutoff)
        ]
        open_prior = client_prior.loc[
            (paid.isna() | paid.gt(feature_cutoff)) & ~invalid_paid
        ]

        n_prior = int(len(client_prior))
        n_observed = int(len(observed))
        n_open = int(len(open_prior))
        delays = observed["_delay"].dropna().astype("float64")

        median = float(delays.median()) if not delays.empty else float("nan")
        mean = float(delays.mean()) if not delays.empty else float("nan")
        p90 = float(delays.quantile(0.9)) if not delays.empty else float("nan")
        std = float(delays.std(ddof=1)) if len(delays) > 1 else float("nan")
        share_late = (
            float((delays > late_threshold_days).mean()) if not delays.empty else float("nan")
        )
        last_delay = float("nan")
        if not observed.empty:
            last_date = observed["_invoice_date"].max()
            last_delay = float(
                observed.loc[observed["_invoice_date"].eq(last_date), "_delay"].median()
            )
        recent_start = feature_cutoff - pd.Timedelta(days=recent_window_days)
        recent_delays = observed.loc[
            observed["_invoice_date"].ge(recent_start), "_delay"
        ].dropna().astype("float64")
        recent_median = (
            float(recent_delays.median()) if not recent_delays.empty else float("nan")
        )
        trend = (
            recent_median - median
            if pd.notna(recent_median) and pd.notna(median)
            else float("nan")
        )
        tenure_days = (
            float((invoice_date - client_prior["_invoice_date"].min()).days)
            if not client_prior.empty
            else float("nan")
        )
        n_categories = int(client_prior["_category"].dropna().nunique())

        category_prior = prior.iloc[0:0]
        category_observed = prior.iloc[0:0]
        category_median = float("nan")
        if pd.notna(category) and category != "REVIEW_CONFLICT":
            category_prior = prior.loc[prior["_category"].eq(category)]
            paid_category = category_prior["_date_paid"]
            category_observed = category_prior.loc[
                paid_category.notna()
                & paid_category.ge(category_prior["_invoice_date"])
                & paid_category.le(feature_cutoff)
            ]
            category_delays = category_observed["_delay"].dropna().astype("float64")
            if not category_delays.empty:
                category_median = float(category_delays.median())

        records.append(
            {
                CANONICAL_INVOICE_ID: canonical_id,
                "feature_cutoff": feature_cutoff,
                "history_available": bool(n_observed > 0),
                "client_n_prior_invoices": n_prior,
                "client_n_prior_observed": n_observed,
                "client_n_prior_open": n_open,
                "client_prior_observed_ratio": (
                    float(n_observed / n_prior) if n_prior else float("nan")
                ),
                "client_prior_median_delay": median,
                "client_prior_p25_delay": float(delays.quantile(0.25)) if not delays.empty else float("nan"),
                "client_prior_p75_delay": float(delays.quantile(0.75)) if not delays.empty else float("nan"),
                "client_prior_mean_delay": mean,
                "client_prior_p90_delay": p90,
                "client_prior_std_delay": std,
                "client_prior_share_late_30": share_late,
                "client_prior_last_delay": last_delay,
                "client_prior_recent_median_delay": recent_median,
                "client_prior_delay_trend": trend,
                "client_prior_n_categories": n_categories,
                "client_tenure_days": tenure_days,
                "category_n_prior_observed": int(len(category_observed)),
                "category_prior_median_delay": category_median,
            }
        )

    columns = [CANONICAL_INVOICE_ID, "feature_cutoff", *HISTORY_FEATURE_COLUMNS]
    return pd.DataFrame(records, columns=columns).reset_index(drop=True)


def rebuild_history_features_as_of(
    history_source: pd.DataFrame,
    target_rows: pd.DataFrame,
    *,
    as_of_date: str | pd.Timestamp,
    recent_window_days: int = T6_RECENT_WINDOW_DAYS,
    late_threshold_days: int = T6_LATE_THRESHOLD_DAYS,
) -> pd.DataFrame:
    """Reconstruit les features des seules cibles à une origine de modèle figée.

    ``history_source`` doit contenir l'historique canonique, pas les features T6
    pré-calculées. Les cibles et leurs variables réponse sont conservées telles
    quelles ; seules les colonnes de features/history_cutoff sont remplacées.
    """
    required = {
        CANONICAL_INVOICE_ID,
        "client_id",
        "revenue_category",
        "invoice_date",
        "date_paid",
    }
    missing = sorted(required - set(history_source.columns))
    if missing:
        raise ValueError(f"rebuild_history_features_as_of: colonnes absentes history_source: {missing}")
    if CANONICAL_INVOICE_ID not in target_rows.columns:
        raise ValueError("rebuild_history_features_as_of: identifiant cible absent")
    if history_source[CANONICAL_INVOICE_ID].isna().any():
        raise ValueError("rebuild_history_features_as_of: identifiant historique absent")
    if target_rows[CANONICAL_INVOICE_ID].isna().any():
        raise ValueError("rebuild_history_features_as_of: identifiant cible absent")
    if target_rows[CANONICAL_INVOICE_ID].duplicated().any():
        raise ValueError("rebuild_history_features_as_of: cibles dupliquées")

    history = history_source.loc[:, list(required)].drop_duplicates()
    if history[CANONICAL_INVOICE_ID].duplicated().any():
        raise ValueError("rebuild_history_features_as_of: identite historique contradictoire")
    cutoff = pd.Timestamp(as_of_date).normalize()
    if pd.isna(cutoff):
        raise ValueError("rebuild_history_features_as_of: cutoff invalide")

    target_ids = frozenset(target_rows[CANONICAL_INVOICE_ID].astype(str))
    features = build_history_features(
        history,
        recent_window_days=recent_window_days,
        late_threshold_days=late_threshold_days,
        as_of_date=cutoff,
        target_invoice_ids=target_ids,
    )
    replaced_columns = ["feature_cutoff", *HISTORY_FEATURE_COLUMNS]
    base = target_rows.drop(columns=replaced_columns, errors="ignore")
    rebuilt = base.merge(
        features,
        on=CANONICAL_INVOICE_ID,
        how="left",
        validate="one_to_one",
        indicator="_history_rebuild",
    )
    if rebuilt["_history_rebuild"].ne("both").any():
        raise ValueError("rebuild_history_features_as_of: cible sans features")
    rebuilt = rebuilt.drop(columns="_history_rebuild")
    feature_cutoff = pd.to_datetime(rebuilt["feature_cutoff"], errors="coerce")
    if feature_cutoff.isna().any() or feature_cutoff.gt(cutoff).any():
        raise ValueError("rebuild_history_features_as_of: origine postérieure au cutoff modèle")
    return rebuilt


def attach_features(
    assignments: pd.DataFrame,
    static_features: pd.DataFrame,
    history_features: pd.DataFrame,
) -> pd.DataFrame:
    """Joint les features aux affectations T5, sans dupliquer les cibles."""
    if CANONICAL_INVOICE_ID not in assignments.columns:
        raise ValueError("attach_features: canonical_invoice_id absent des affectations")
    if assignments[CANONICAL_INVOICE_ID].duplicated().any() and "partition_id" not in assignments.columns:
        raise ValueError("attach_features: affectations dupliquées sans partition")

    base = assignments.copy()
    duplicate_descriptors = [
        column
        for column in ("client_id", "revenue_category", "payment_terms")
        if column in base.columns
    ]
    if duplicate_descriptors:
        base = base.drop(columns=duplicate_descriptors)

    static = static_features.copy()
    merged = base.merge(
        static,
        on=["Source", "Invoice ID"],
        how="left",
        validate="many_to_one",
        indicator="_static_merge",
    )
    if merged["_static_merge"].eq("left_only").any():
        missing_count = int(merged["_static_merge"].eq("left_only").sum())
        raise ValueError(f"attach_features: {missing_count} affectations sans attributs statiques")
    merged = merged.drop(columns=["_static_merge"])

    merged = merged.merge(
        history_features,
        on=CANONICAL_INVOICE_ID,
        how="left",
        validate="many_to_one",
        indicator="_history_merge",
    )
    if merged["_history_merge"].eq("left_only").any():
        missing_count = int(merged["_history_merge"].eq("left_only").sum())
        raise ValueError(f"attach_features: {missing_count} affectations sans historique")
    merged = merged.drop(columns=["_history_merge"])
    merged = add_calendar_features(merged)
    return merged.reset_index(drop=True)


def assert_no_forbidden_features(columns: Iterable[str]) -> None:
    """Refuse toute colonne interdite dans une matrice X."""
    forbidden = set(FORBIDDEN_FEATURE_COLUMNS)
    found = sorted(forbidden.intersection(set(columns)))
    if found:
        raise ValueError(f"colonnes interdites dans la matrice X: {found}")


def feature_matrix(
    dataset: pd.DataFrame,
    *,
    eligible_only: bool = True,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Sépare X et y sans imputation et sans colonne interdite."""
    work = dataset
    if eligible_only:
        if "model_eligible" not in work.columns:
            raise ValueError("feature_matrix: model_eligible absent")
        eligible = work["model_eligible"].astype("string").str.lower().isin({"true", "1"})
        work = work.loc[eligible]
    missing = [c for c in PRIMARY_FEATURE_COLUMNS if c not in work.columns]
    if missing:
        raise ValueError(f"feature_matrix: features absentes {missing}")
    missing_targets = [c for c in ("duration_days", "event") if c not in work.columns]
    if missing_targets:
        raise ValueError(f"feature_matrix: cibles absentes {missing_targets}")
    x = work.loc[:, list(PRIMARY_FEATURE_COLUMNS)].copy()
    assert_no_forbidden_features(x.columns)
    y = work.loc[:, ["duration_days", "event"]].copy()
    return x, y


def _check_row(check_id: str, status: bool, detail: str) -> dict[str, object]:
    return {
        "check_id": check_id,
        "status": "PASS" if status else "FAIL",
        "detail": detail,
    }


def validate_feature_dataset(dataset: pd.DataFrame) -> pd.DataFrame:
    """Contrôles T6 de couverture, cohérence et absence de fuite directe."""
    rows: list[dict[str, object]] = []
    columns = set(dataset.columns)

    missing_primary = [c for c in PRIMARY_FEATURE_COLUMNS if c not in columns]
    rows.append(
        _check_row(
            "T6-01",
            not missing_primary,
            "toutes les features primaires sont présentes" if not missing_primary else str(missing_primary),
        )
    )

    forbidden_found = sorted(set(PRIMARY_FEATURE_COLUMNS).intersection(FORBIDDEN_FEATURE_COLUMNS))
    rows.append(
        _check_row(
            "T6-02",
            not forbidden_found,
            "aucune colonne interdite dans X" if not forbidden_found else str(forbidden_found),
        )
    )

    forecast_count = (
        int(dataset["Source"].astype("string").eq("Forecast").sum())
        if "Source" in dataset.columns
        else -1
    )
    rows.append(
        _check_row(
            "T6-03",
            forecast_count == 0,
            f"lignes Forecast dans les features: {forecast_count}",
        )
    )

    if {"partition_id", TARGET_ID_COLUMN}.issubset(columns):
        duplicates = int(dataset.duplicated(["partition_id", TARGET_ID_COLUMN]).sum())
        rows.append(_check_row("T6-04", duplicates == 0, f"doublons partition/target: {duplicates}"))
    else:
        rows.append(_check_row("T6-04", False, "partition_id ou target_id absent"))

    if {"feature_cutoff", "invoice_date"}.issubset(columns):
        cutoff = pd.to_datetime(dataset["feature_cutoff"], errors="coerce")
        invoice_date = pd.to_datetime(dataset["invoice_date"], errors="coerce")
        bad_cutoff = int((cutoff.ge(invoice_date) | cutoff.isna()).sum())
        rows.append(
            _check_row(
                "T6-05",
                bad_cutoff == 0,
                f"features non strictement antérieures à la facture: {bad_cutoff}",
            )
        )
    else:
        rows.append(_check_row("T6-05", False, "feature_cutoff ou invoice_date absent"))

    if CANONICAL_INVOICE_ID in columns:
        consistency_columns = [
            c for c in PRIMARY_FEATURE_COLUMNS if c in columns
        ]
        inconsistent = 0
        for column in consistency_columns:
            counts = dataset.groupby(CANONICAL_INVOICE_ID, dropna=False)[column].nunique(dropna=False)
            inconsistent += int(counts.gt(1).sum())
        rows.append(
            _check_row(
                "T6-06",
                inconsistent == 0,
                f"features incohérentes entre partitions: {inconsistent}",
            )
        )
    else:
        rows.append(_check_row("T6-06", False, "canonical_invoice_id absent"))

    if {"client_n_prior_observed", "client_n_prior_invoices"}.issubset(columns):
        observed = pd.to_numeric(dataset["client_n_prior_observed"], errors="coerce")
        total = pd.to_numeric(dataset["client_n_prior_invoices"], errors="coerce")
        bad_counts = int((observed.gt(total) | observed.lt(0)).sum())
        rows.append(
            _check_row("T6-07", bad_counts == 0, f"compteurs d'historique incohérents: {bad_counts}")
        )
    else:
        rows.append(_check_row("T6-07", False, "compteurs d'historique absents"))

    if {"duration_days", "event"}.issubset(columns):
        duration = pd.to_numeric(dataset["duration_days"], errors="coerce")
        event = pd.to_numeric(dataset["event"], errors="coerce")
        if "model_eligible" in columns:
            eligible = dataset["model_eligible"].astype("string").str.lower().isin({"true", "1"})
            bad_targets = int(
                (eligible & (duration.lt(0) | ~event.isin([0, 1]))).sum()
            )
        else:
            bad_targets = int((duration.lt(0) | ~event.isin([0, 1])).sum())
        rows.append(
            _check_row("T6-08", bad_targets == 0, f"cibles durée/événement invalides: {bad_targets}")
        )
    else:
        rows.append(_check_row("T6-08", False, "duration_days ou event absent"))

    dictionary = feature_dictionary_frame()
    documented = set(dictionary["name"])
    undocumented = sorted(set(PRIMARY_FEATURE_COLUMNS) - documented)
    rows.append(
        _check_row(
            "T6-09",
            not undocumented,
            "dictionnaire complet" if not undocumented else str(undocumented),
        )
    )

    return pd.DataFrame(rows, columns=["check_id", "status", "detail"])


def future_payment_invariance(
    invoices: pd.DataFrame,
    pivot_date: str | pd.Timestamp,
    *,
    shift_days: int = 90,
    recent_window_days: int = T6_RECENT_WINDOW_DAYS,
    late_threshold_days: int = T6_LATE_THRESHOLD_DAYS,
) -> tuple[bool, int]:
    """Vérifie que modifier des paiements futurs ne change pas le passé.

    Tous les ``date_paid`` postérieurs au pivot sont décalés, y compris ceux de
    factures émises avant le pivot mais encore ouvertes à cette date. Les
    features des factures émises au plus tard au pivot doivent rester
    identiques.
    """
    required = [CANONICAL_INVOICE_ID, "client_id", "revenue_category", "invoice_date", "date_paid"]
    missing = [c for c in required if c not in invoices.columns]
    if missing:
        raise ValueError(f"future_payment_invariance: colonnes absentes {sorted(missing)}")
    if shift_days < 1:
        raise ValueError("future_payment_invariance: shift_days doit être >= 1")

    pivot = pd.Timestamp(pivot_date)
    baseline = build_history_features(
        invoices,
        recent_window_days=recent_window_days,
        late_threshold_days=late_threshold_days,
    )
    perturbed_invoices = invoices.copy()
    date_paid = pd.to_datetime(perturbed_invoices["date_paid"], errors="coerce")
    future_mask = date_paid.gt(pivot)
    perturbed_invoices["date_paid"] = date_paid
    perturbed_invoices.loc[future_mask, "date_paid"] = date_paid.loc[future_mask] + pd.Timedelta(
        days=shift_days
    )
    perturbed = build_history_features(
        perturbed_invoices,
        recent_window_days=recent_window_days,
        late_threshold_days=late_threshold_days,
    )

    past_ids = set(
        invoices.loc[
            pd.to_datetime(invoices["invoice_date"], errors="coerce").le(pivot),
            CANONICAL_INVOICE_ID,
        ]
    )
    left = baseline.loc[baseline[CANONICAL_INVOICE_ID].isin(past_ids)].set_index(
        CANONICAL_INVOICE_ID
    )
    right = perturbed.loc[perturbed[CANONICAL_INVOICE_ID].isin(past_ids)].set_index(
        CANONICAL_INVOICE_ID
    )
    columns = [*HISTORY_FEATURE_COLUMNS, "feature_cutoff"]
    left = left.loc[:, columns].sort_index()
    right = right.loc[:, columns].sort_index()
    if not left.index.equals(right.index):
        return False, int(max(len(left), len(right)))
    differences = left.ne(right) & ~(left.isna() & right.isna())
    return bool(not differences.to_numpy().any()), int(differences.to_numpy().sum())
