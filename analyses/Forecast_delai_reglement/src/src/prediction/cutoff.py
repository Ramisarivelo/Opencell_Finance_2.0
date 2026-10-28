"""Protocole de prediction par mois de cloture.

Ce module centralise la logique *reutilisable* du protocole de prediction du
delai de reglement lorsqu'un utilisateur choisit un **mois de cloture** (par
exemple aout 2026). Il est concu pour etre consomme a la fois par le notebook
`06_prediction_mois_cloture.ipynb` et, ulterieurement, par l'application
Streamlit.

Principes methodologiques (non negociables)
-------------------------------------------
1. **Absence de fuite temporelle** : seules les informations disponibles a la
   date de cloture sont utilisees. Les paiements posterieurs au cutoff sont
   censes (droite). Aucune colonne cible / derivee du paiement n'entre dans les
   predicteurs.
2. **Disponibilite historique honnete** : sans colonne de creation/chargement au
   niveau ligne, on ne peut pas *prouver* qu'une ligne etait connue a la
   cloture. Le module distingue donc explicitement :
     - `known_at_cutoff` : prouve par une date de creation <= cutoff ;
     - `not_available_at_cutoff` : facture emise apres la cloture ;
     - `availability_unknown` : emise avant la cloture mais disponibilite non
       prouvable.
3. **Survie conditionnelle** : une facture deja impayee a la cloture ne peut pas
   recevoir un delai total inferieur a son age. On conditionne donc la
   distribution de survie par `T > age` (Kaplan-Meier ou distribution empirique
   client), ce qui garantit un delai restant strictement positif.

Le module s'appuie sur les briques deja validees du projet
(`src.prediction.final_pipeline`) et ne reimplemente pas le moteur de
prediction : il l'orchestre proprement pour un cutoff arbitraire.
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple, Union

import numpy as np
import pandas as pd

from . import baseline as bl

# ---------------------------------------------------------------------------
# Constantes de population
# ---------------------------------------------------------------------------
POPULATION_PAID = "paid_at_cutoff"
POPULATION_UNPAID = "unpaid_at_cutoff"
POPULATION_FUTURE = "future_invoices"
POPULATION_EXCLUDED = "excluded"
POPULATIONS: Tuple[str, ...] = (
    POPULATION_PAID,
    POPULATION_UNPAID,
    POPULATION_FUTURE,
    POPULATION_EXCLUDED,
)

# Statuts de prediction exposes dans la sortie standard
STATUS_ALREADY_PAID = "already_paid"
STATUS_PREDICTED_UNPAID = "predicted_unpaid"
STATUS_PREDICTED_FUTURE = "predicted_future"
STATUS_EXCLUDED = "excluded"

# Statuts de disponibilite historique
AVAILABILITY_KNOWN = "known_at_cutoff"
AVAILABILITY_UNKNOWN = "availability_unknown"
AVAILABILITY_NOT_AVAILABLE = "not_available_at_cutoff"
AVAILABILITY_NA = "not_applicable"

# Noms de colonnes par defaut (le projet expose ces noms canoniques)
DEFAULT_INVOICE_DATE_COL = "Invoice_Date"
DEFAULT_PAID_DATE_COL = "Date_Paid"
DEFAULT_CUSTOMER_COL = "End_Customer"
DEFAULT_ID_COL = "Invoice_ID"
DEFAULT_EXCLUSION_COL = "Exclusion_Reasons"

# Seuil minimal d'echantillons client pour une prediction empirique
# conditionnelle (au-dela de l'age). En dessous, repli sur le Kaplan-Meier
# de segment / global.
MIN_CONDITIONAL_SAMPLES = 5

# Colonnes jamais utilisees comme predicteurs (cible, derivees du paiement,
# metadonnees de snapshot). Sert au controle anti-fuite.
FORBIDDEN_FEATURE_COLUMNS: frozenset = frozenset(
    {
        "Event",
        "Duration",
        "Date_Paid",
        "Date_Paid_Recorded",
        "Date_Paid_Values",
        "Date_Paid_Raw_Values",
        "Date_Paid_Invalid_Count",
        "Date_Paid_Missing_Count",
        "Payment_Delay",
        "Delay_vs_Due_Date",
        "Paid_Status_Without_Date",
        "Payment_After_Cutoff",
        "Invalid_Payment_Date",
        "is_extreme_delay",
        "is_outlier_iqr",
        "Snapshot_Date",
        "Data_Cutoff_Date",
        "Is_Recent",
        "Due_Date",
        "Invoice_Date",
        "Customer_Historical_Invoice_Count",
        "Customer_Historical_Mean_Payment_Delay",
    }
)

# Alias de colonnes permettant de detecter une date de disponibilite LIGNE.
ROW_LEVEL_AVAILABILITY_ALIASES: Mapping[str, Sequence[str]] = {
    "Created_Date": ["created date", "created_date", "created at", "created_at", "date de creation"],
    "Load_Date": ["load date", "load_date", "loaded at", "date de chargement", "ingestion date", "ingestion_date"],
    "Modified_Date": ["modified date", "modified_date", "last modified", "updated at", "date de modification"],
    "Extract_Date": ["extract date", "extract_date", "extraction date", "date extraction"],
}

# Alias de colonnes de snapshot GLOBAL (constante sur l'export).
GLOBAL_SNAPSHOT_ALIASES: Mapping[str, Sequence[str]] = {
    "Snapshot_Date": ["snapshot date", "snapshot_date", "snapshot"],
    "Data_Cutoff_Date": ["data cutoff date", "data_cutoff_date", "cutoff date", "date de coupure"],
}


# ---------------------------------------------------------------------------
# 1. Dates de cloture et periode de prevision
# ---------------------------------------------------------------------------
def get_cutoff_date(year: int, month: int) -> pd.Timestamp:
    """Retourne le dernier jour du mois de cloture.

    Parameters
    ----------
    year : int
        Annee de cloture (ex. 2026).
    month : int
        Mois de cloture (1-12, ex. 8 pour aout).

    Returns
    -------
    pandas.Timestamp
        Dernier jour du mois a 00:00 (ex. ``2026-08-31``).

    Raises
    ------
    ValueError
        Si le mois n'est pas dans ``1..12``.
    """
    if not isinstance(month, (int, np.integer)) or not 1 <= int(month) <= 12:
        raise ValueError(f"Mois de cloture invalide : {month!r} (attendu 1..12).")
    first_day = pd.Timestamp(year=int(year), month=int(month), day=1)
    return (first_day + pd.offsets.MonthEnd(0)).normalize()


def get_prediction_period(
    cutoff_date: Union[str, pd.Timestamp],
    start_date: Optional[Union[str, pd.Timestamp]] = None,
    end_year: Optional[int] = None,
    end_month: int = 12,
    end_day: int = 31,
) -> Tuple[pd.Timestamp, pd.Timestamp]:
    """Construit la periode de prevision associee a une date de cloture.

    Par defaut :
      - debut = lendemain de la cloture ;
      - fin   = 31/12 de l'annee suivante.

    Exemple : cloture ``2026-08-31`` -> ``(2026-09-01, 2027-12-31)``.

    Aucune annee n'est codee en dur : la borne depend de ``cutoff_date`` et,
    si fourni, de ``end_year``.
    """
    cutoff = pd.Timestamp(cutoff_date).normalize()
    if pd.isna(cutoff):
        raise ValueError("cutoff_date est NaT.")
    start = (
        pd.Timestamp(start_date).normalize()
        if start_date is not None
        else cutoff + pd.Timedelta(days=1)
    )
    if end_year is None:
        end_year = cutoff.year + 1
    end = pd.Timestamp(year=int(end_year), month=int(end_month), day=int(end_day)).normalize()
    if end <= start:
        raise ValueError(
            f"Periode de prevision invalide : fin ({end.date()}) <= debut ({start.date()})."
        )
    return start, end


# ---------------------------------------------------------------------------
# 2. Detection des colonnes de disponibilite
# ---------------------------------------------------------------------------
def _normalize_name(value: Any) -> str:
    """Normalise un nom de colonne (minuscules, sans ponctuation)."""
    return "".join(ch for ch in str(value).lower() if ch.isalnum())


def find_availability_columns(df: pd.DataFrame) -> Dict[str, Optional[str]]:
    """Repere les colonnes pouvant renseigner la disponibilite historique.

    Returns
    -------
    dict
        ``{"row_level": {canonical: col|None}, "snapshot": {canonical: col|None}}``.
        ``row_level`` = date de creation/chargement *par ligne* (preuve de
        disponibilite). ``snapshot`` = date d'export globale (constante).
    """
    normalized = {_normalize_name(c): c for c in df.columns}

    def _match(aliases: Mapping[str, Sequence[str]]) -> Dict[str, Optional[str]]:
        found: Dict[str, Optional[str]] = {}
        for canonical, names in aliases.items():
            hit = None
            for name in names:
                if _normalize_name(name) in normalized:
                    hit = normalized[_normalize_name(name)]
                    break
            found[canonical] = hit
        return found

    return {"row_level": _match(ROW_LEVEL_AVAILABILITY_ALIASES), "snapshot": _match(GLOBAL_SNAPSHOT_ALIASES)}


def _availability_summary(df: pd.DataFrame) -> Dict[str, Any]:
    """Synthese lisible des colonnes de disponibilite detectees."""
    cols = find_availability_columns(df)
    row_found = {k: v for k, v in cols["row_level"].items() if v}
    snap_found = {k: v for k, v in cols["snapshot"].items() if v}

    snapshot_values: Dict[str, Any] = {}
    for canonical, col in snap_found.items():
        values = pd.to_datetime(df[col], errors="coerce").dropna().unique()
        snapshot_values[canonical] = {
            "column": col,
            "n_unique": int(len(values)),
            "min": str(pd.Timestamp(values.min()).date()) if len(values) else None,
            "max": str(pd.Timestamp(values.max()).date()) if len(values) else None,
        }

    return {
        "row_level_columns": row_found,
        "snapshot_columns": snap_found,
        "snapshot_values": snapshot_values,
        "has_row_level_availability": bool(row_found),
        "note": (
            "Disponibilite historique prouvee au niveau ligne."
            if row_found
            else "Aucune colonne de creation/chargement au niveau ligne : la "
            "disponibilite exacte de chaque ligne a la cloture ne peut pas etre "
            "garantie avec l'export actuel."
        ),
    }


# ---------------------------------------------------------------------------
# 3. Classification des factures a une date de cloture
# ---------------------------------------------------------------------------
def classify_records(
    df: pd.DataFrame,
    cutoff_date: Union[str, pd.Timestamp],
    prediction_end: Union[str, pd.Timestamp],
    *,
    invoice_date_col: str = DEFAULT_INVOICE_DATE_COL,
    paid_date_col: str = DEFAULT_PAID_DATE_COL,
    customer_col: str = DEFAULT_CUSTOMER_COL,
    record_id_col: str = DEFAULT_ID_COL,
    exclusion_col: Optional[str] = DEFAULT_EXCLUSION_COL,
) -> pd.DataFrame:
    """Separe les factures en populations a une date de cloture donnee.

    Populations :
      - ``paid_at_cutoff``     : emise <= cutoff **et** payee <= cutoff ;
      - ``unpaid_at_cutoff``   : emise <= cutoff **et** non payee <= cutoff
        (date de paiement absente ou posterieure au cutoff) ;
      - ``future_invoices``    : emise dans ``(cutoff, prediction_end]`` ;
      - ``excluded``           : donnees invalides ou hors fenetre de prevision.

    Ajoute egalement :
      - ``Payment_Status_At_Cutoff`` ;
      - ``Availability_Status`` (voir section disponibilite) ;
      - ``Invoice_Age_At_Cutoff`` (jours, NaN pour les factures futures) ;
      - ``Classification_Reason`` (motif d'exclusion eventuel).

    La fonction ne modifie jamais l'entree (retourne une copie).
    """
    cutoff = pd.Timestamp(cutoff_date).normalize()
    if pd.isna(cutoff):
        raise ValueError("cutoff_date est NaT.")
    pred_end = pd.Timestamp(prediction_end).normalize()
    if pd.isna(pred_end):
        raise ValueError("prediction_end est NaT.")
    if pred_end < cutoff:
        raise ValueError(
            f"prediction_end ({pred_end.date()}) anterieur a cutoff ({cutoff.date()})."
        )

    missing = [c for c in (invoice_date_col,) if c not in df.columns]
    if missing:
        raise KeyError(f"Colonne obligatoire absente pour la classification : {missing}")

    out = df.copy()
    inv = pd.to_datetime(out[invoice_date_col], errors="coerce").dt.normalize()
    if paid_date_col in out.columns:
        paid = pd.to_datetime(out[paid_date_col], errors="coerce").dt.normalize()
    else:
        paid = pd.Series(pd.NaT, index=out.index, dtype="datetime64[ns]")

    out["_invoice_date"] = inv
    out["_paid_date"] = paid

    # --- motifs d'exclusion structurels (cumulables avec la colonne source) ---
    reasons = pd.Series("", index=out.index, dtype="object")
    if exclusion_col and exclusion_col in out.columns:
        src = out[exclusion_col].astype("string").fillna("").str.strip()
        reasons = src.replace("", pd.NA).fillna("").astype("object")

    def _add_reason(mask: pd.Series, label: str) -> None:
        nonlocal reasons
        reasons = reasons.mask(mask & reasons.eq(""), label)

    _add_reason(inv.isna(), "missing_invoice_date")
    if customer_col in out.columns:
        _add_reason(out[customer_col].isna(), "missing_customer")
    _add_reason(inv.notna() & paid.notna() & (paid < inv), "negative_duration")
    # hors fenetre de prevision (facture emise apres la borne de prevision)
    _add_reason(inv.notna() & (inv > pred_end), "after_prediction_end")

    invalid = reasons.ne("")

    issued_at_cutoff = inv.notna() & (inv <= cutoff)
    paid_at_cutoff = (~invalid) & issued_at_cutoff & paid.notna() & (paid <= cutoff)
    unpaid_at_cutoff = (~invalid) & issued_at_cutoff & ~paid_at_cutoff
    future = (~invalid) & inv.notna() & (inv > cutoff) & (inv <= pred_end)

    population = np.select(
        [paid_at_cutoff, unpaid_at_cutoff, future],
        [POPULATION_PAID, POPULATION_UNPAID, POPULATION_FUTURE],
        default=POPULATION_EXCLUDED,
    )
    out["Population"] = population
    out["Classification_Reason"] = reasons.astype(str)

    status_map = {
        POPULATION_PAID: STATUS_ALREADY_PAID,
        POPULATION_UNPAID: STATUS_PREDICTED_UNPAID,
        POPULATION_FUTURE: STATUS_PREDICTED_FUTURE,
        POPULATION_EXCLUDED: STATUS_EXCLUDED,
    }
    out["Payment_Status_At_Cutoff"] = out["Population"].map(status_map)

    # age a la cloture (jours) : uniquement pour les factures emises <= cutoff
    age = (cutoff - inv).dt.days
    out["Invoice_Age_At_Cutoff"] = age.where(issued_at_cutoff, np.nan).astype(float)

    # --- disponibilite historique ---
    out["Availability_Status"] = _resolve_availability(out, cutoff)

    # Identifiant de secours si absent
    if record_id_col not in out.columns:
        out[record_id_col] = [f"ROW_{i}" for i in range(len(out))]
    return out


def _resolve_availability(classified: pd.DataFrame, cutoff: pd.Timestamp) -> pd.Series:
    """Determine le statut de disponibilite historique de chaque ligne.

    Regles :
      - population exclue -> ``not_applicable`` ;
      - une date de creation/chargement LIGNE <= cutoff prouve
        ``known_at_cutoff`` (et > cutoff -> ``not_available_at_cutoff``) ;
      - sinon, une facture emise apres le cutoff n'existait pas a la cloture
        -> ``not_available_at_cutoff`` ;
      - sinon (emise avant, mais aucune preuve ligne) -> ``availability_unknown``.
    """
    cols = find_availability_columns(classified)
    row_cols = [c for c in cols["row_level"].values() if c]
    inv = pd.to_datetime(classified["_invoice_date"], errors="coerce")

    status = pd.Series(AVAILABILITY_UNKNOWN, index=classified.index, dtype="object")

    # 1) preuve ligne a ligne
    if row_cols:
        row_dates = pd.concat(
            [pd.to_datetime(classified[c], errors="coerce") for c in row_cols], axis=1
        ).min(axis=1)
        proven_known = row_dates.notna() & (row_dates <= cutoff)
        proven_late = row_dates.notna() & (row_dates > cutoff)
        status = status.mask(proven_known, AVAILABILITY_KNOWN)
        status = status.mask(proven_late, AVAILABILITY_NOT_AVAILABLE)

    # 2) facture emise apres la cloture : non disponible par construction
    future = inv.notna() & (inv > cutoff)
    status = status.mask(future, AVAILABILITY_NOT_AVAILABLE)

    # 3) lignes exclues : statut non applicable
    status = status.mask(classified["Population"].eq(POPULATION_EXCLUDED), AVAILABILITY_NA)
    return status


# ---------------------------------------------------------------------------
# 4. Controles de validite et d'anti-fuite
# ---------------------------------------------------------------------------
def validate_cutoff_data(
    df: pd.DataFrame,
    cutoff_date: Union[str, pd.Timestamp],
    *,
    invoice_date_col: str = DEFAULT_INVOICE_DATE_COL,
    paid_date_col: str = DEFAULT_PAID_DATE_COL,
    customer_col: str = DEFAULT_CUSTOMER_COL,
    record_id_col: str = DEFAULT_ID_COL,
) -> Dict[str, Any]:
    """Controles de base sur les donnees avant toute prediction.

    Verifie : cutoff valide, colonnes presentes, dates convertibles, absence de
    date de paiement anterieure a la facture, identifiants non vides. Retourne
    un rapport exploitable (pas d'exception sauf cutoff invalide).
    """
    cutoff = pd.Timestamp(cutoff_date).normalize()
    if pd.isna(cutoff):
        raise ValueError("cutoff_date est NaT.")

    issues: List[str] = []
    checks: Dict[str, Any] = {}

    for col in (invoice_date_col, paid_date_col, record_id_col):
        present = col in df.columns
        checks[f"has_{col}"] = present
        if not present and col != paid_date_col:
            issues.append(f"Colonne manquante : {col}")

    inv = pd.to_datetime(df[invoice_date_col], errors="coerce") if invoice_date_col in df else pd.Series(dtype="datetime64[ns]")
    paid = pd.to_datetime(df[paid_date_col], errors="coerce") if paid_date_col in df else pd.Series(pd.NaT, index=df.index)

    checks["n_rows"] = int(len(df))
    checks["n_invoice_date_missing"] = int(inv.isna().sum())
    checks["n_invoice_date_invalid"] = int((df[invoice_date_col].notna() & inv.isna()).sum()) if invoice_date_col in df else 0
    checks["n_paid_before_invoice"] = int((inv.notna() & paid.notna() & (paid < inv)).sum())
    if record_id_col in df:
        checks["n_duplicate_ids"] = int(df[record_id_col].duplicated().sum())
        checks["n_missing_ids"] = int(df[record_id_col].isna().sum())
    if customer_col in df:
        checks["n_missing_customer"] = int(df[customer_col].isna().sum())

    if checks["n_invoice_date_missing"]:
        issues.append(f"{checks['n_invoice_date_missing']} date(s) de facture manquante(s).")
    if checks["n_paid_before_invoice"]:
        issues.append(f"{checks['n_paid_before_invoice']} paiement(s) anterieur(s) a la facture.")
    if checks.get("n_duplicate_ids"):
        issues.append(f"{checks['n_duplicate_ids']} identifiant(s) de facture duplique(s).")

    return {
        "ok": len(issues) == 0,
        "cutoff_date": str(cutoff.date()),
        "checks": checks,
        "issues": issues,
    }


def check_temporal_leakage(
    df: pd.DataFrame,
    cutoff_date: Union[str, pd.Timestamp],
    feature_columns: Sequence[str],
) -> Dict[str, Any]:
    """Controle anti-fuite sur la liste de variables explicatives.

    Verifie qu'aucune colonne cible / derivee du paiement / metadonnee de
    snapshot n'est utilisee comme predicteur. On complete la liste interdite par
    les colonnes de fuite detectees par le pipeline final (``leakage_columns``).
    """
    cutoff = pd.Timestamp(cutoff_date).normalize()
    forbidden = set(FORBIDDEN_FEATURE_COLUMNS)
    try:  # brique deja validee par le pipeline final
        from . import final_pipeline as _fp  # import paresseux

        forbidden |= set(_fp.leakage_columns(df))
    except Exception:  # pragma: no cover - dependance lourde indisponible
        pass

    features = list(dict.fromkeys(feature_columns))  # dedup en gardant l'ordre
    violations = [c for c in features if c in forbidden]
    # toute colonne se terminant par "_Values"/"_Raw_Values" est un artefact d'audit
    violations += [c for c in features if c.endswith("_Values") or c.endswith("_Raw_Values")]

    return {
        "ok": len(violations) == 0,
        "cutoff_date": str(cutoff.date()),
        "n_features": len(features),
        "forbidden_features": sorted(set(violations)),
        "rule": "Aucune variable derivee du paiement ou posterieure au cutoff.",
    }


# ---------------------------------------------------------------------------
# 5. Construction de la population de prediction
# ---------------------------------------------------------------------------
def build_prediction_population(
    df: pd.DataFrame,
    cutoff_date: Union[str, pd.Timestamp],
    prediction_end: Union[str, pd.Timestamp],
    *,
    include_paid: bool = False,
    **classify_kwargs: Any,
) -> pd.DataFrame:
    """Retourne la population a predire (impayees + futures).

    Parameters
    ----------
    include_paid : bool, default False
        Si True, conserve aussi les factures deja payees a la cloture (utile
        pour l'audit et le backtesting, jamais pour la prediction).
    """
    classified = classify_records(df, cutoff_date, prediction_end, **classify_kwargs)
    keep = [POPULATION_UNPAID, POPULATION_FUTURE]
    if include_paid:
        keep.append(POPULATION_PAID)
    population = classified[classified["Population"].isin(keep)].copy()
    population["Cutoff_Date"] = pd.Timestamp(cutoff_date).normalize()
    population["Prediction_End_Date"] = pd.Timestamp(prediction_end).normalize()
    return population


# ---------------------------------------------------------------------------
# 6. Survie conditionnelle (factures deja impayees a la cloture)
# ---------------------------------------------------------------------------
def conditional_quantiles_from_cdf(
    grid: np.ndarray,
    cdf: np.ndarray,
    age: float,
    quantiles: Sequence[float] = (0.25, 0.5, 0.75),
) -> Dict[str, Any]:
    """Quantiles conditionnels d'une distribution de survie connue a ``age``.

    On dispose de ``F(t) = P(T <= t)`` (CDF de paiement) sur ``grid``. Pour une
    facture encore impayee a l'age ``age`` :

        ``F(t | T > age) = (F(t) - F(age)) / (1 - F(age))``

    Le quantile conditionnel ``q`` est le plus petit ``t > age`` tel que
    ``F(t) >= F(age) + q * (1 - F(age))``. Par construction, il est > ``age``,
    donc le delai restant est strictement positif.
    """
    grid = np.asarray(grid, dtype=float)
    cdf = np.asarray(cdf, dtype=float)
    if grid.size == 0 or cdf.size != grid.size:
        return {"quantiles": {q: np.nan for q in quantiles}, "f_age": np.nan, "reachable": False}

    f_age = float(np.interp(age, grid, cdf))
    remaining = 1.0 - f_age
    mask = grid > age
    if remaining <= 1e-6 or not mask.any():
        return {
            "quantiles": {q: np.nan for q in quantiles},
            "f_age": f_age,
            "reachable": False,
        }

    g = grid[mask]
    f = np.clip(cdf[mask], 0.0, 1.0)
    quantiles_out: Dict[float, float] = {}
    for q in quantiles:
        target = f_age + float(q) * remaining
        idx = int(np.searchsorted(f, target, side="left"))
        quantiles_out[float(q)] = float(g[idx]) if idx < len(g) else np.nan
    return {"quantiles": quantiles_out, "f_age": f_age, "reachable": True}


def conditional_probabilities_from_cdf(
    grid: np.ndarray,
    cdf: np.ndarray,
    age: float,
    horizons: Sequence[int] = (30, 60, 90),
) -> Dict[int, float]:
    """Probabilite de paiement dans ``h`` jours sachant l'impaye a ``age``.

    ``P(T <= age + h | T > age) = (F(age+h) - F(age)) / (1 - F(age))``.
    """
    grid = np.asarray(grid, dtype=float)
    cdf = np.asarray(cdf, dtype=float)
    if grid.size == 0 or cdf.size != grid.size:
        return {int(h): np.nan for h in horizons}
    f_age = float(np.interp(age, grid, cdf))
    remaining = 1.0 - f_age
    if remaining <= 1e-6:
        return {int(h): np.nan for h in horizons}
    out: Dict[int, float] = {}
    for h in horizons:
        f_h = float(np.interp(age + float(h), grid, cdf))
        out[int(h)] = float(np.clip((f_h - f_age) / remaining, 0.0, 1.0))
    return out


def conditional_quantiles_from_samples(
    samples: Optional[Sequence[float]],
    age: float,
    quantiles: Sequence[float] = (0.25, 0.5, 0.75),
) -> Optional[Dict[float, float]]:
    """Quantiles conditionnels empiriques : quantiles des delais > ``age``.

    Retourne ``None`` si aucun echantillon strictement superieur a ``age``
    (conditionnement impossible : l'historique ne contient aucun retard aussi
    long).
    """
    if samples is None:
        return None
    s = np.asarray(samples, dtype=float)
    s = s[np.isfinite(s) & (s > age)]
    if s.size == 0:
        return None
    return {float(q): float(np.quantile(s, q)) for q in quantiles}


# ---------------------------------------------------------------------------
# 7. Contexte point-in-time (briques du pipeline final)
# ---------------------------------------------------------------------------
def build_pit_context(
    history_df: pd.DataFrame,
    cutoff_date: Union[str, pd.Timestamp],
) -> Dict[str, Any]:
    """Construit le contexte point-in-time a la cloture.

    Reutilise les fonctions validees de ``final_pipeline`` :
    censure a droite, historique client strictement anterieur, features metier,
    grille de survie et distributions Kaplan-Meier de reference (global,
    categorie, termes).
    """
    from . import final_pipeline as fp  # import paresseux (lifelines)

    cutoff = pd.Timestamp(cutoff_date).normalize()
    hist = history_df.copy()
    for c in ["Invoice_Date", "Date_Paid", "Data_Cutoff_Date"]:
        if c in hist.columns:
            hist[c] = pd.to_datetime(hist[c], errors="coerce")

    # retirer les colonnes d'historique pre-calculees hors PIT (anti-fuite)
    drop_cols = [
        c
        for c in ("Customer_Historical_Invoice_Count", "Customer_Historical_Mean_Payment_Delay")
        if c in hist.columns
    ]
    if drop_cols:
        hist = hist.drop(columns=drop_cols)

    closed = fp.apply_closing(hist, cutoff)
    feat = fp.add_customer_history_pit(closed)
    closed_f = closed.copy()
    closed_f[feat.columns] = feat.loc[closed.index]
    # Les attributs de segmentation sont optionnels dans un historique
    # minimal. On conserve la valeur inconnue sans inventer une catégorie.
    for col in ("Revenue_Category", "Payment_Terms", "Amount"):
        if col not in closed_f.columns:
            closed_f[col] = np.nan if col == "Amount" else "__MISSING__"
    closed_f = fp.enrich_features(closed_f)

    grid = fp.survival_grid(closed_f, closed_f)
    refs = fp.build_reference_dists(closed_f, grid)
    refs["_grid"] = grid

    paid = closed_f[closed_f["Event"] == 1]
    emp_by_cust = {
        str(cust): pd.to_numeric(g["Payment_Delay"], errors="coerce").dropna().to_numpy()
        for cust, g in paid.groupby(paid["End_Customer"].astype("string"))
    }
    train_paid = paid["Payment_Delay"].astype(float)
    if not len(train_paid):
        raise ValueError("Aucun paiement observe a la cloture : prediction indisponible.")
    return {
        "cutoff": cutoff,
        "closed": closed_f,
        "grid": grid,
        "refs": refs,
        "emp_by_cust": emp_by_cust,
        "global_median": float(train_paid.median()) if len(train_paid) else np.nan,
        "global_mean": float(train_paid.mean()) if len(train_paid) else np.nan,
        # reference de segment (Revenue_Category x Payment_Terms) apprise sur
        # l'historique clos : meme echele de repli que predict_payment_delay
        "segment_reference": bl.segment_reference(closed_f),
    }


def _reference_cdf_for_row(
    rev_cat: Any, terms: Any, refs: Mapping[str, Any]
) -> Tuple[np.ndarray, np.ndarray, str]:
    """Selectionne la CDF de reference la plus specifique disponible."""
    grid = refs["_grid"]
    key = ("category", str(rev_cat))
    if key in refs:
        return grid, refs[key], f"KM_category:{rev_cat}"
    key_t = ("terms", str(terms))
    if key_t in refs:
        return grid, refs[key_t], f"KM_terms:{terms}"
    return grid, refs["global"], "KM_global"


# ---------------------------------------------------------------------------
# 8. Prediction conditionnelle des factures impayees
# ---------------------------------------------------------------------------
def predict_unpaid_conditional(
    context: Mapping[str, Any],
    *,
    min_hist_for_median: int = 3,
    model_name: str = "Hybride_Mediane_Client_KM_conditionnel",
    model_version: str = "2.0.0",
) -> pd.DataFrame:
    """Predit les factures **impayees a la cloture** par survie conditionnelle.

    Pour chaque facture emise <= cutoff et non payee <= cutoff :
      - age = cutoff - date de facture ;
      - distribution conditionnelle ``T > age`` : empirique client si au moins
        ``MIN_CONDITIONAL_SAMPLES`` delais client depassent l'age, sinon
        Kaplan-Meier de segment (categorie) ou global ;
      - delai total = quantile conditionnel (median), delai restant =
        total - age (toujours > 0) ;
      - date de paiement = cutoff + delai restant.
    """
    closed_f: pd.DataFrame = context["closed"]
    cutoff: pd.Timestamp = context["cutoff"]
    refs = context["refs"]
    emp_by_cust = context["emp_by_cust"]
    global_median = context["global_median"]

    # population impayee a la cloture
    issued = closed_f["Invoice_Date"].notna() & (closed_f["Invoice_Date"] <= cutoff)
    unpaid = closed_f[issued & (closed_f["Event"] == 0)].copy()
    # La fiabilite doit refleter l'historique effectivement disponible a la
    # cloture, et non le nombre de paiements a la date d'emission ancienne.
    for idx, row in unpaid.iterrows():
        samples = np.asarray(emp_by_cust.get(str(row.get("End_Customer")), []), dtype=float)
        unpaid.loc[idx, "Hist_Paid_Count"] = len(samples)
        unpaid.loc[idx, "Hist_Delay_Median"] = np.median(samples) if len(samples) else np.nan
        unpaid.loc[idx, "Hist_Delay_Mean"] = np.mean(samples) if len(samples) else np.nan

    rows: List[Dict[str, Any]] = []
    # meme echele de repli que predict_payment_delay (baseline.point_estimate) :
    # la regle de point et la fiabilite viennent d'une source unique.
    seg_ref = context.get("segment_reference")
    est = bl.published_point_estimate(unpaid, global_median, segment=seg_ref,
                                      min_history=min_hist_for_median)
    est_records = est.to_dict("records")
    for i, (_, row) in enumerate(unpaid.iterrows()):
        inv_date = pd.Timestamp(row["Invoice_Date"]).normalize()
        age = float((cutoff - inv_date).days)
        customer = str(row.get("End_Customer", "__NA__"))
        hist_paid = pd.to_numeric(row.get("Hist_Paid_Count", np.nan), errors="coerce")
        paid_n = float(hist_paid) if np.isfinite(hist_paid) else 0.0
        hist_median = pd.to_numeric(row.get("Hist_Delay_Median", np.nan), errors="coerce")
        hist_mean = pd.to_numeric(row.get("Hist_Delay_Mean", np.nan), errors="coerce")
        est_i = est_records[i]
        point_rule = str(est_i["Prediction_Method"])
        reliability = str(est_i["Prediction_Reliability"])

        emp = emp_by_cust.get(customer)
        cond_emp = conditional_quantiles_from_samples(emp, age, (0.25, 0.5, 0.75))
        use_empirical = cond_emp is not None and emp is not None and int(np.sum(np.asarray(emp) > age)) >= MIN_CONDITIONAL_SAMPLES

        grid, cdf, dist_name = _reference_cdf_for_row(
            row.get("Revenue_Category"), row.get("Payment_Terms"), refs
        )
        cond_km = conditional_quantiles_from_cdf(grid, cdf, age, (0.25, 0.5, 0.75))

        if use_empirical:
            q25, q50, q75 = cond_emp[0.25], cond_emp[0.5], cond_emp[0.75]
            dist_source = "empirique_client_conditionnel"
        else:
            q25 = cond_km["quantiles"][0.25]
            q50 = cond_km["quantiles"][0.5]
            q75 = cond_km["quantiles"][0.75]
            dist_source = dist_name + "_conditionnel"

        # point selon la regle de production (median/mean client) si atteignable
        if point_rule in ("mediane_client", "moyenne_client_fallback") and use_empirical:
            s = np.asarray(emp, dtype=float)
            s = s[np.isfinite(s) & (s > age)]
            total_point = float(np.median(s)) if point_rule == "mediane_client" else float(np.mean(s))
        elif point_rule == "mediane_client" and np.isfinite(q50):
            total_point = float(q50)
        elif point_rule == "moyenne_client_fallback" and np.isfinite(hist_mean):
            total_point = max(float(hist_mean), age + 1.0)
        else:
            total_point = float(q50) if np.isfinite(q50) else (float(global_median) + age if np.isfinite(global_median) else np.nan)

        # coherence : un delai total doit depasser l'age (facture encore impayee)
        if not np.isfinite(total_point) or total_point <= age:
            fallback = cond_km["quantiles"][0.5]
            base_fallback = float(global_median)
            total_point = float(fallback) if np.isfinite(fallback) else age + max(1.0, base_fallback)
            dist_source += "|repli_age"

        total_point = max(total_point, age + 1.0)
        remaining = total_point - age

        # probabilites conditionnelles
        probs = conditional_probabilities_from_cdf(grid, cdf, age, (30, 60, 90))
        if use_empirical:
            s = np.asarray(emp, dtype=float)
            s = s[np.isfinite(s) & (s > age)]
            probs = {
                h: float(np.mean(s <= age + h)) if s.size else np.nan
                for h in (30, 60, 90)
            }

        d_pay = inv_date + pd.to_timedelta(total_point, unit="D")
        q25 = float(q25) if np.isfinite(q25) else total_point
        q75 = float(q75) if np.isfinite(q75) else total_point
        q25 = min(max(q25, age + 1.0), total_point)
        q75 = max(q75, total_point)

        rows.append(
            {
                "Invoice_ID": str(row.get("Invoice_ID", "")),
                "Customer": customer,
                "Invoice_Date": inv_date.date().isoformat(),
                "Amount": float(row.get("Amount")) if np.isfinite(row.get("Amount", np.nan)) else np.nan,
                "Revenue_Category": row.get("Revenue_Category"),
                "Predicted_Delay_Days": float(total_point),
                "Predicted_Remaining_Days": float(remaining),
                "Predicted_Payment_Date": d_pay.date().isoformat(),
                "Q25_Delay": float(q25),
                "Q50_Delay": float(total_point),
                "Q75_Delay": float(q75),
                "Predicted_Payment_Date_Q25": (inv_date + pd.to_timedelta(q25, unit="D")).date().isoformat(),
                "Predicted_Payment_Date_Q75": (inv_date + pd.to_timedelta(q75, unit="D")).date().isoformat(),
                "Probability_30_Days": float(probs.get(30, np.nan)),
                "Probability_60_Days": float(probs.get(60, np.nan)),
                "Probability_90_Days": float(probs.get(90, np.nan)),
                "Prediction_Method": point_rule,
                "Prediction_Reliability": reliability,
                "Historical_Payment_Count": int(paid_n),
                "Distribution_Source": dist_source,
                "Invoice_Age_At_Cutoff": age,
                "Model_Name": model_name,
                "Model_Version": model_version,
            }
        )

    columns = [
        "Invoice_ID", "Customer", "Invoice_Date", "Amount", "Revenue_Category",
        "Predicted_Delay_Days", "Predicted_Remaining_Days", "Predicted_Payment_Date",
        "Q25_Delay", "Q50_Delay", "Q75_Delay",
        "Predicted_Payment_Date_Q25", "Predicted_Payment_Date_Q75",
        "Probability_30_Days", "Probability_60_Days", "Probability_90_Days",
        "Prediction_Method", "Prediction_Reliability", "Historical_Payment_Count", "Distribution_Source",
        "Invoice_Age_At_Cutoff",
        "Model_Name", "Model_Version",
    ]
    return pd.DataFrame(rows, columns=columns)


# ---------------------------------------------------------------------------
# 9. Controle de la sortie de prediction
# ---------------------------------------------------------------------------
def validate_prediction_output(predictions: pd.DataFrame) -> Dict[str, Any]:
    """Controles de coherence de la table de predictions.

    Verifie : colonnes requises, delais non negatifs, date de paiement >= date
    de facture, ordre des quantiles, monotonie des probabilites, absence de NaN
    critiques. Retourne un rapport (n'echoue pas sur donnees partielles).
    """
    required = [
        "Invoice_ID", "Invoice_Date", "Predicted_Delay_Days", "Predicted_Payment_Date",
        "Model_Name", "Model_Version", "Prediction_Status",
    ]
    checks: Dict[str, Any] = {}
    issues: List[str] = []

    missing = [c for c in required if c not in predictions.columns]
    checks["missing_columns"] = missing
    if missing:
        issues.append(f"Colonnes requises absentes : {missing}")

    def _as_date(col: str) -> pd.Series:
        return pd.to_datetime(predictions[col], errors="coerce")

    if "Predicted_Delay_Days" in predictions.columns:
        delay = pd.to_numeric(predictions["Predicted_Delay_Days"], errors="coerce")
        checks["n_negative_delay"] = int((delay < 0).sum())
        checks["n_nan_delay"] = int(delay.isna().sum())
        if checks["n_negative_delay"]:
            issues.append(f"{checks['n_negative_delay']} delai(s) predit(s) negatif(s).")
        if checks["n_nan_delay"]:
            issues.append(f"{checks['n_nan_delay']} delai(s) predit(s) manquant(s).")

    if {"Invoice_Date", "Predicted_Payment_Date"} <= set(predictions.columns):
        inv = _as_date("Invoice_Date")
        pay = _as_date("Predicted_Payment_Date")
        before = (inv.notna() & pay.notna() & (pay < inv)).sum()
        checks["n_payment_before_invoice"] = int(before)
        if before:
            issues.append(f"{int(before)} date(s) de paiement predite(s) avant la facture.")

    if {"Q25_Delay", "Q50_Delay", "Q75_Delay"} <= set(predictions.columns):
        q25 = pd.to_numeric(predictions["Q25_Delay"], errors="coerce")
        q50 = pd.to_numeric(predictions["Q50_Delay"], errors="coerce")
        q75 = pd.to_numeric(predictions["Q75_Delay"], errors="coerce")
        valid = q25.notna() & q50.notna() & q75.notna()
        ok_order = ((q25[valid] <= q50[valid]) & (q50[valid] <= q75[valid])).mean() if valid.any() else np.nan
        checks["quantile_order_rate"] = float(ok_order) if np.isfinite(ok_order) else np.nan
        if np.isfinite(ok_order) and ok_order < 0.999:
            issues.append(f"Ordre Q25<=Q50<=Q75 non respecte pour {1 - ok_order:.2%} des lignes.")

    p_cols = [c for c in ("Probability_30_Days", "Probability_60_Days", "Probability_90_Days") if c in predictions.columns]
    if len(p_cols) == 3:
        p30, p60, p90 = (pd.to_numeric(predictions[c], errors="coerce") for c in p_cols)
        valid = p30.notna() & p60.notna() & p90.notna()
        ok_mono = ((p30[valid] <= p60[valid]) & (p60[valid] <= p90[valid])).mean() if valid.any() else np.nan
        checks["probability_monotone_rate"] = float(ok_mono) if np.isfinite(ok_mono) else np.nan
        if np.isfinite(ok_mono) and ok_mono < 0.999:
            issues.append(f"Probabilites non monotones pour {1 - ok_mono:.2%} des lignes.")

    return {"ok": len(issues) == 0, "n_predictions": int(len(predictions)), "checks": checks, "issues": issues}


# ---------------------------------------------------------------------------
# 10. Orchestrateur haut niveau (reutilisable par Streamlit)
# ---------------------------------------------------------------------------
@dataclass
class CutoffPredictionConfig:
    """Parametrage d'une prediction par mois de cloture."""

    year: int
    month: int
    end_year: Optional[int] = None
    end_month: int = 12
    end_day: int = 31
    history_path: Optional[str] = None
    """Dataset historique (parquet) utilise par ``predict_payment_delay`` pour
    les factures futures ; ``None`` = chemin par defaut du moteur (resolu par
    rapport a ``final_pipeline.py``, donc independant du repertoire courant)."""
    min_hist_for_median: int = 3
    model_name: str = "Hybride_Mediane_Client_KM_conditionnel"
    model_version: str = "2.0.0"
    scenario: str = "Base case"
    future_source_note: str = (
        "Factures futures : fournies par la base de facturation (ForecastBC/MC/WC) ; "
        "le MRR n'entre pas dans le moteur de delai."
    )
    allow_observed_future: bool = False

    def resolve(self) -> Tuple[pd.Timestamp, pd.Timestamp, pd.Timestamp]:
        """Retourne (cutoff, prediction_start, prediction_end)."""
        cutoff = get_cutoff_date(self.year, self.month)
        start, end = get_prediction_period(cutoff, end_year=self.end_year, end_month=self.end_month, end_day=self.end_day)
        return cutoff, start, end


def predict_for_cutoff(
    history_df: pd.DataFrame,
    config: CutoffPredictionConfig,
    *,
    future_invoices: Optional[pd.DataFrame] = None,
) -> Dict[str, Any]:
    """Execute le protocole complet pour un mois de cloture.

    Parameters
    ----------
    history_df : DataFrame
        Historique des factures (au minimum ``Invoice_ID``, ``End_Customer``,
        ``Invoice_Date``, ``Date_Paid``). Les colonnes d'historique pre-calculees
        hors PIT sont ignorees.
    config : CutoffPredictionConfig
        Mois de cloture et bornes de prevision.
    future_invoices : DataFrame, optionnel
        Factures emises dans la fenetre de prevision (issues de la base de
        facturation). Si ``None``, seules les impayees a la cloture sont
        predites et un avertissement est emis.

    Returns
    -------
    dict
        ``predictions``, ``classified``, ``summary``, ``quality``,
        ``configuration``, ``availability``.
    """
    from . import final_pipeline as fp  # import paresseux

    cutoff, pred_start, pred_end = config.resolve()

    if future_invoices is not None and not config.allow_observed_future and "Date_Paid" in future_invoices:
        if pd.to_datetime(future_invoices["Date_Paid"], errors="coerce").notna().any():
            raise ValueError(
                "future_invoices contient des paiements observes; utilisez un portefeuille "
                "sans cible ou activez allow_observed_future uniquement pour le backtest."
            )

    # 1) classification a la cloture
    classified = classify_records(history_df, cutoff, pred_end)

    # 2) contexte PIT + impayees conditionnelles
    context = build_pit_context(history_df, cutoff)
    unpaid_pred = predict_unpaid_conditional(
        context,
        min_hist_for_median=config.min_hist_for_median,
        model_name=config.model_name,
        model_version=config.model_version,
    )

    # 3) factures futures (fenetre de prevision)
    if future_invoices is None:
        fut_src = pd.DataFrame()
        warnings.warn("Portefeuille futur absent : seules les impayees sont predites.", UserWarning)
    else:
        fut_src = future_invoices.copy()

    if len(fut_src):
        if not {"Invoice_ID", "Invoice_Date"} <= set(fut_src):
            raise ValueError("Portefeuille futur : Invoice_ID et Invoice_Date obligatoires.")
        dates = pd.to_datetime(fut_src["Invoice_Date"], errors="coerce")
        if dates.isna().any() or (dates <= cutoff).any() or (dates > pred_end).any():
            raise ValueError("Dates du portefeuille futur hors de la fenetre apres cloture.")
        if fut_src.Invoice_ID.isna().any() or fut_src.Invoice_ID.duplicated().any():
            raise ValueError("Identifiants absents ou dupliques dans le portefeuille futur.")

    future_pred = pd.DataFrame()
    if len(fut_src):
        payload = fut_src.copy()
        if "End_Customer" not in payload.columns and "Customer" in payload.columns:
            payload["End_Customer"] = payload["Customer"]
        future_pred = fp.predict_payment_delay(
            payload,
            cutoff_date=cutoff,
            forecast_end_date=pred_end,
            historical_path=config.history_path,
            min_hist_for_median=config.min_hist_for_median,
            history_df=history_df,
        )
        if len(future_pred):
            future_pred["Predicted_Remaining_Days"] = future_pred["Predicted_Delay_Days"]
            future_pred["Invoice_Age_At_Cutoff"] = 0.0
            future_pred["Model_Name"] = config.model_name
            future_pred["Distribution_Source"] = "reference_pipeline"

    # 4) unification
    predictions = _unify_predictions(
        unpaid_pred, future_pred, classified, cutoff, pred_start, pred_end,
        model_name=config.model_name, model_version=config.model_version,
    )
    if "Prediction_Reliability" in predictions:
        predictions["Review_Required"] = predictions["Prediction_Reliability"].astype('string').str.startswith(
            ("Tres_faible", "Faible"), na=True)
        predictions["Review_Reason"] = np.where(predictions["Review_Required"],
            "Historique client insuffisant : validation humaine requise", "")

    quality = {
        "cutoff_validation": validate_cutoff_data(history_df, cutoff),
        "prediction_validation": validate_prediction_output(predictions),
        "leakage": check_temporal_leakage(
            history_df, cutoff, _prediction_feature_columns(),
        ),
        "availability": _availability_summary(history_df),
    }
    summary = summarize_predictions(
        predictions, classified, cutoff, pred_start, pred_end,
        model_name=config.model_name, model_version=config.model_version,
    )
    configuration = {
        "cutoff_date": str(cutoff.date()),
        "prediction_start": str(pred_start.date()),
        "prediction_end": str(pred_end.date()),
        "year": config.year,
        "month": config.month,
        "scenario": config.scenario,
        "min_hist_for_median": config.min_hist_for_median,
        "model_name": config.model_name,
        "model_version": config.model_version,
        "future_source_note": config.future_source_note,
        "min_conditional_samples": MIN_CONDITIONAL_SAMPLES,
    }
    return {
        "predictions": predictions,
        "classified": classified,
        "summary": summary,
        "quality": quality,
        "configuration": configuration,
        "availability": quality["availability"],
    }


def _prediction_feature_columns() -> List[str]:
    """Variables explicatives effectivement utilisees par le moteur final."""
    try:
        from . import final_pipeline as fp

        return list(fp.NUMERIC_FEATURES) + list(fp.CATEGORICAL_FEATURES)
    except Exception:  # pragma: no cover
        return []


def _unify_predictions(
    unpaid_pred: pd.DataFrame,
    future_pred: pd.DataFrame,
    classified: pd.DataFrame,
    cutoff: pd.Timestamp,
    pred_start: pd.Timestamp,
    pred_end: pd.Timestamp,
    *,
    model_name: str,
    model_version: str,
) -> pd.DataFrame:
    """Assemble la table de sortie standard (impayees + futures)."""
    frames: List[pd.DataFrame] = []

    if len(unpaid_pred):
        u = unpaid_pred.copy()
        u["Population"] = POPULATION_UNPAID
        u["Payment_Status_At_Cutoff"] = STATUS_PREDICTED_UNPAID
        u["Prediction_Status"] = STATUS_PREDICTED_UNPAID
        frames.append(u)

    if len(future_pred):
        f = future_pred.copy()
        f["Population"] = POPULATION_FUTURE
        f["Payment_Status_At_Cutoff"] = "not_issued_at_cutoff"
        f["Prediction_Status"] = STATUS_PREDICTED_FUTURE
        if "Customer" not in f.columns and "End_Customer" in f.columns:
            f["Customer"] = f["End_Customer"]
        frames.append(f)

    if not frames:
        return pd.DataFrame(
            columns=[
                "Invoice_ID", "Customer", "Invoice_Date", "Cutoff_Date",
                "Prediction_Start_Date", "Prediction_End_Date",
                "Payment_Status_At_Cutoff", "Prediction_Status", "Invoice_Age_At_Cutoff",
                "Predicted_Delay_Days", "Predicted_Remaining_Days", "Predicted_Payment_Date",
                "Q25_Delay", "Q50_Delay", "Q75_Delay",
                "Probability_30_Days", "Probability_60_Days", "Probability_90_Days",
                "Prediction_Method", "Distribution_Source", "Availability_Status",
                "Model_Name", "Model_Version",
            ]
        )

    out = pd.concat(frames, ignore_index=True, sort=False)
    out["Cutoff_Date"] = cutoff
    out["Prediction_Start_Date"] = pred_start
    out["Prediction_End_Date"] = pred_end
    if "Model_Name" not in out.columns:
        out["Model_Name"] = model_name
    else:
        out["Model_Name"] = out["Model_Name"].fillna(model_name)
    if "Model_Version" not in out.columns:
        out["Model_Version"] = model_version
    else:
        out["Model_Version"] = out["Model_Version"].fillna(model_version)

    # rattacher le statut de disponibilite depuis la classification
    avail_map = (
        classified.drop_duplicates(subset=["Invoice_ID"])
        .assign(_id=lambda d: d["Invoice_ID"].astype(str))
        .set_index("_id")["Availability_Status"]
        .to_dict()
    )
    out["Availability_Status"] = (
        out["Invoice_ID"].astype(str).map(avail_map).fillna(AVAILABILITY_UNKNOWN)
    )

    # colonnes finales ordonnees
    final_cols = [
        "Invoice_ID", "Customer", "Invoice_Date", "Amount", "Prediction_Reliability", "Historical_Payment_Count", "Cutoff_Date",
        "Prediction_Start_Date", "Prediction_End_Date",
        "Payment_Status_At_Cutoff", "Prediction_Status", "Population",
        "Invoice_Age_At_Cutoff", "Predicted_Delay_Days", "Predicted_Remaining_Days",
        "Predicted_Payment_Date", "Q25_Delay", "Q50_Delay", "Q75_Delay",
        "Predicted_Payment_Date_Q25", "Predicted_Payment_Date_Q75",
        "Probability_30_Days", "Probability_60_Days", "Probability_90_Days",
        "Prediction_Method", "Distribution_Source", "Availability_Status",
        "Model_Name", "Model_Version",
    ]
    for c in final_cols:
        if c not in out.columns:
            out[c] = np.nan
    out = out[final_cols].reset_index(drop=True)

    # --- coherence des intervalles : garantir Q25 <= Q50 <= Q75 -------------
    # Le point (Q50) provient de la regle metier (mediane client) tandis que les
    # bornes proviennent de la distribution de reference : un leger
    # chevauchement est possible. On recale les bornes sans jamais modifier le
    # point ni inventer d'intervalle.
    if {"Q25_Delay", "Q50_Delay", "Q75_Delay"} <= set(out.columns):
        q25 = pd.to_numeric(out["Q25_Delay"], errors="coerce")
        q50 = pd.to_numeric(out["Q50_Delay"], errors="coerce")
        q75 = pd.to_numeric(out["Q75_Delay"], errors="coerce")
        q25n = np.minimum(q25, q50)
        q75n = np.maximum(q75, q50)
        out["Q25_Delay"] = q25n
        out["Q75_Delay"] = q75n
        inv = pd.to_datetime(out["Invoice_Date"], errors="coerce")
        out["Predicted_Payment_Date_Q25"] = (
            inv + pd.to_timedelta(q25n, unit="D")
        ).dt.date.astype("string")
        out["Predicted_Payment_Date_Q75"] = (
            inv + pd.to_timedelta(q75n, unit="D")
        ).dt.date.astype("string")
    return out


def summarize_predictions(
    predictions: pd.DataFrame,
    classified: pd.DataFrame,
    cutoff: pd.Timestamp,
    pred_start: pd.Timestamp,
    pred_end: pd.Timestamp,
    *,
    model_name: str,
    model_version: str,
) -> Dict[str, Any]:
    """Resume chiffre du protocole (compteurs de population + modeles)."""
    counts = classified["Population"].value_counts()
    delay = pd.to_numeric(predictions.get("Predicted_Delay_Days"), errors="coerce") if len(predictions) else pd.Series(dtype=float)
    summary = {
        "cutoff_date": str(cutoff.date()),
        "prediction_start": str(pred_start.date()),
        "prediction_end": str(pred_end.date()),
        "number_paid_at_cutoff": int(counts.get(POPULATION_PAID, 0)),
        "number_unpaid_at_cutoff": int(counts.get(POPULATION_UNPAID, 0)),
        "number_future": int(counts.get(POPULATION_FUTURE, 0)),
        "number_excluded": int(counts.get(POPULATION_EXCLUDED, 0)),
        "number_predicted": int(len(predictions)),
        "model_name": model_name,
        "model_version": model_version,
    }
    if len(delay) and delay.notna().any():
        summary["median_predicted_delay"] = float(delay.median())
        summary["mean_predicted_delay"] = float(delay.mean())
    else:
        summary["median_predicted_delay"] = np.nan
        summary["mean_predicted_delay"] = np.nan
    return summary


def make_prediction_output_path(
    output_dir: Union[str, Path],
    cutoff_date: Union[str, pd.Timestamp],
    prefix: str = "Predictions",
) -> Path:
    """Construit le chemin ``Predictions_YYYY_MM.xlsx`` pour un mois de cloture."""
    cutoff = pd.Timestamp(cutoff_date)
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    return out_dir / f"{prefix}_{cutoff.year:04d}_{cutoff.month:02d}.xlsx"


def export_predictions_excel(
    output_path: Union[str, Path],
    predictions: pd.DataFrame,
    summary: Mapping[str, Any],
    quality: Mapping[str, Any],
    configuration: Mapping[str, Any],
    *,
    backtest: Optional[pd.DataFrame] = None,
    audit: Optional[pd.DataFrame] = None,
) -> Path:
    """Ecrit le classeur Excel standard (Predictions, Summary, Data_Quality, Configuration).

    Le meme jeu de donnees n'est jamais duplique : chaque feuille a un role
    distinct. Une feuille ``Backtest`` est ajoutee si des resultats sont fournis.
    """
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    summary_df = pd.DataFrame(
        [{"Indicateur": k, "Valeur": v} for k, v in summary.items()]
    )
    quality_rows: List[Dict[str, Any]] = []
    for block, content in quality.items():
        if isinstance(content, Mapping):
            for k, v in content.items():
                quality_rows.append({"Controle": block, "Element": k, "Valeur": v})
        else:
            quality_rows.append({"Controle": block, "Element": "valeur", "Valeur": content})
    quality_df = pd.DataFrame(quality_rows)
    config_df = pd.DataFrame(
        [{"Parametre": k, "Valeur": v} for k, v in configuration.items()]
    )

    with pd.ExcelWriter(output_path, engine="openpyxl", datetime_format="yyyy-mm-dd", date_format="yyyy-mm-dd") as writer:
        predictions.to_excel(writer, sheet_name="Predictions", index=False)
        summary_df.to_excel(writer, sheet_name="Summary", index=False)
        quality_df.to_excel(writer, sheet_name="Data_Quality", index=False)
        config_df.to_excel(writer, sheet_name="Configuration", index=False)
        if backtest is not None and len(backtest):
            backtest.to_excel(writer, sheet_name="Backtest", index=False)
        if audit is not None and len(audit):
            audit.to_excel(writer, sheet_name="Audit_populations", index=False)

        for name, frame in (
            ("Predictions", predictions),
            ("Summary", summary_df),
            ("Data_Quality", quality_df),
            ("Configuration", config_df),
        ):
            sheet = writer.sheets[name]
            sheet.freeze_panes = "A2"
            if len(frame.columns):
                sheet.auto_filter.ref = sheet.dimensions
            for col in sheet.columns:
                width = max((len(str(c.value)) for c in col if c.value is not None), default=10)
                sheet.column_dimensions[col[0].column_letter].width = min(40, max(14, width + 2))
    return output_path
