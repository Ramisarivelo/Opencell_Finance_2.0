"""T7 - Kaplan-Meier, quantiles identifies et replis hierarchiques.

References :
- Specification etape T7 : courbes/quantiles par sous-population, censures
  conservees, quantiles hors support laisses indisponibles ;
- Guide J1 : Kaplan-Meier pour la distribution du delai, sans extrapolation ;
- Specification 8.2 : estimateur A, client -> categorie -> global.

Principes :
- la censure est conservee dans l'estimation (les factures ouvertes restent a
  risque jusqu'a leur derniere date de suivi) ;
- un quantile n'est produit que si la courbe l'atteint dans le support observe ;
- le repli est choisi sur le P50 : client si son P50 est identifiable, sinon
  categorie, sinon global ; les P10/P90 sont alors lus sur la meme courbe pour
  rester coherents ;
- aucun quantile n'est extrapole et aucune valeur n'est inventee.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from statistics import NormalDist
from typing import Iterable, Mapping

import numpy as np
import pandas as pd
from scipy import stats as scipy_stats

from .config import (
    T7_CONFIDENCE_LEVEL,
    T7_MIN_CATEGORY_EVENTS,
    T7_MIN_CATEGORY_OBSERVATIONS,
    T7_MIN_CLIENT_EVENTS,
    T7_MIN_CLIENT_OBSERVATIONS,
    T7_MIN_GLOBAL_EVENTS,
    T7_MIN_GLOBAL_OBSERVATIONS,
    T7_QUANTILES,
    T8_CATEGORICAL_FEATURES,
    T8_MAX_ITER,
    T8_MIN_CATEGORY_COUNT,
    T8_NUMERIC_FEATURES,
    T8_PENALTY,
    T8_TOLERANCE,
)

GROUP_GLOBAL = "GLOBAL"
GROUP_CATEGORY = "CATEGORY"
GROUP_CLIENT = "CLIENT"
SOURCE_UNAVAILABLE = "UNAVAILABLE"

QUANTILE_ESTIMATED = "ESTIMATED"
QUANTILE_NOT_REACHED = "NOT_REACHED_IN_SUPPORT"
QUANTILE_INSUFFICIENT_SUPPORT = "INSUFFICIENT_SUPPORT"
QUANTILE_NO_EVENTS = "NO_EVENTS"
QUANTILE_UNAVAILABLE = "UNAVAILABLE"

SUPPORT_OK = "SUPPORT_OK"
SUPPORT_NO_OBSERVATIONS = "NO_OBSERVATIONS"
SUPPORT_INSUFFICIENT_OBSERVATIONS = "INSUFFICIENT_OBSERVATIONS"
SUPPORT_INSUFFICIENT_EVENTS = "INSUFFICIENT_EVENTS"

P50_LEVEL = 0.50
CATEGORY_EXCLUDED_VALUES: frozenset[str] = frozenset({"REVIEW_CONFLICT"})

FIT_SUMMARY_COLUMNS: tuple[str, ...] = (
    "group_type",
    "group_value",
    "n_observations",
    "n_events",
    "n_censored",
    "min_duration_days",
    "max_support_days",
    "support_ok",
    "support_reason",
)

CURVE_COLUMNS: tuple[str, ...] = (
    "time",
    "at_risk",
    "n_events",
    "n_censored",
    "survival",
    "ci_lower",
    "ci_upper",
    "cumulative_variance",
)

QUANTILE_COLUMNS: tuple[str, ...] = (
    "quantile",
    "quantile_level",
    "quantile_days",
    "status",
    "reason",
)

PREDICTION_COLUMNS: tuple[str, ...] = (
    "km_P10",
    "km_P50",
    "km_P90",
    "km_P10_date",
    "km_P50_date",
    "km_P90_date",
    "km_P10_status",
    "km_P50_status",
    "km_P90_status",
    "km_P10_reason",
    "km_P50_reason",
    "km_P90_reason",
    "km_P50_source",
    "km_P50_method",
    "km_selected_group",
    "km_selected_support_days",
    "km_client_n_observations",
    "km_client_n_events",
    "km_category_n_observations",
    "km_category_n_events",
    "km_global_n_observations",
    "km_global_n_events",
)


def quantile_label(level: float) -> str:
    """Retourne le libelle P10/P50/P90 d'un niveau de quantile."""
    return f"P{int(round(float(level) * 100))}"


def cox_survival_from_base(
    base_survival: Iterable[float], linear_predictors: Iterable[float]
) -> np.ndarray:
    """Calcule S(t|x) = S0(t) ** exp(beta.x), comme le serving TypeScript."""
    base = np.asarray(tuple(base_survival), dtype="float64")
    eta = np.asarray(tuple(linear_predictors), dtype="float64")
    if base.ndim != 1 or eta.ndim != 1:
        raise ValueError("cox_survival_from_base: dimensions invalides")
    if not np.isfinite(base).all() or not np.isfinite(eta).all() or ((base < 0) | (base > 1)).any():
        raise ValueError("cox_survival_from_base: valeurs invalides")
    risk = np.exp(np.clip(eta, -50.0, 50.0))
    return np.power(base[np.newaxis, :], risk[:, np.newaxis])


def cox_quantile_days(
    time_days: Iterable[float], survival: Iterable[float], quantile: float
) -> float | None:
    """Premier jour du support où la courbe Cox atteint le quantile demandé."""
    times = np.asarray(tuple(time_days), dtype="float64")
    curve = np.asarray(tuple(survival), dtype="float64")
    if not 0 < quantile < 1 or times.ndim != 1 or curve.ndim != 1 or len(times) != len(curve):
        raise ValueError("cox_quantile_days: paramètres invalides")
    if not np.isfinite(times).all() or not np.isfinite(curve).all():
        raise ValueError("cox_quantile_days: courbe non finie")
    reached = curve <= (1.0 - quantile) + 1e-12
    if not reached.any():
        return None
    return float(times[int(np.argmax(reached))])


def _normal_quantile(confidence_level: float) -> float:
    return NormalDist().inv_cdf(0.5 + confidence_level / 2.0)


def _clean_quantiles(quantiles: Iterable[float]) -> tuple[float, ...]:
    cleaned = tuple(float(q) for q in quantiles)
    if not cleaned:
        raise ValueError("quantiles est vide")
    if len(set(cleaned)) != len(cleaned):
        raise ValueError("quantiles en double")
    if any(not 0 < q < 1 for q in cleaned):
        raise ValueError("chaque quantile doit etre strictement entre 0 et 1")
    if P50_LEVEL not in cleaned:
        raise ValueError("le quantile P50 (0.5) est requis pour le repli hierarchique")
    return tuple(sorted(cleaned))


def _normalized_text(series: pd.Series) -> pd.Series:
    text = series.astype("string").str.strip()
    return text.mask(text.eq(""))


def _prepare_survival_data(
    durations: Iterable[float] | pd.Series,
    events: Iterable[int] | pd.Series,
) -> pd.DataFrame:
    duration = pd.to_numeric(pd.Series(durations), errors="coerce")
    event = pd.to_numeric(pd.Series(events), errors="coerce")
    if len(duration) != len(event):
        raise ValueError("durations et events n'ont pas la meme longueur")
    frame = pd.DataFrame({"duration": duration, "event": event})
    if frame.empty:
        return frame
    if frame[["duration", "event"]].isna().any().any():
        raise ValueError("duree ou evenement manquant dans le jeu de survie")
    if not frame["event"].isin([0, 1]).all():
        raise ValueError("event doit valoir 0 ou 1")
    if frame["duration"].lt(0).any():
        raise ValueError("la duree de survie ne peut pas etre negative")
    frame["duration"] = frame["duration"].astype("float64")
    frame["event"] = frame["event"].astype("int64")
    return frame


def _greenwood_ci(
    survival: float,
    variance: float,
    z_value: float,
) -> tuple[float, float]:
    if survival <= 0:
        return 0.0, 0.0
    if survival >= 1:
        return 1.0, 1.0
    if not math.isfinite(variance) or variance <= 0:
        return max(0.0, min(1.0, survival)), max(0.0, min(1.0, survival))
    log_survival = math.log(survival)
    standard_error = math.sqrt(variance) / abs(log_survival)
    theta = math.exp(z_value * standard_error)
    lower = survival**theta
    upper = survival ** (1.0 / theta)
    return max(0.0, min(1.0, lower)), max(0.0, min(1.0, upper))


@dataclass(frozen=True)
class KaplanMeierFit:
    """Courbe de survie Kaplan-Meier et quantiles identifies."""

    group_type: str
    group_value: str
    quantiles: tuple[float, ...]
    n_observations: int
    n_events: int
    n_censored: int
    min_duration_days: float | None
    max_support_days: float | None
    times: tuple[float, ...] = ()
    at_risk: tuple[int, ...] = ()
    events: tuple[int, ...] = ()
    censored: tuple[int, ...] = ()
    survival: tuple[float, ...] = ()
    ci_lower: tuple[float, ...] = ()
    ci_upper: tuple[float, ...] = ()
    cumulative_variance: tuple[float, ...] = ()
    quantile_values: Mapping[float, float | None] = field(default_factory=dict)
    quantile_statuses: Mapping[float, str] = field(default_factory=dict)
    quantile_reasons: Mapping[float, str] = field(default_factory=dict)
    support_ok: bool = False
    support_reason: str = SUPPORT_NO_OBSERVATIONS

    def quantile_value(self, level: float) -> float | None:
        return self.quantile_values.get(float(level))

    def quantile_status(self, level: float) -> str:
        return self.quantile_statuses.get(float(level), QUANTILE_UNAVAILABLE)

    def quantile_reason(self, level: float) -> str:
        return self.quantile_reasons.get(float(level), QUANTILE_UNAVAILABLE)

    def support_summary(self) -> dict[str, object]:
        return {
            "group_type": self.group_type,
            "group_value": self.group_value,
            "n_observations": self.n_observations,
            "n_events": self.n_events,
            "n_censored": self.n_censored,
            "min_duration_days": self.min_duration_days,
            "max_support_days": self.max_support_days,
            "support_ok": self.support_ok,
            "support_reason": self.support_reason,
        }

    def curve_frame(self) -> pd.DataFrame:
        return pd.DataFrame(
            {
                "time": self.times,
                "at_risk": self.at_risk,
                "n_events": self.events,
                "n_censored": self.censored,
                "survival": self.survival,
                "ci_lower": self.ci_lower,
                "ci_upper": self.ci_upper,
                "cumulative_variance": self.cumulative_variance,
            },
            columns=list(CURVE_COLUMNS),
        )

    def quantile_frame(self) -> pd.DataFrame:
        rows = [
            {
                "quantile": quantile_label(level),
                "quantile_level": level,
                "quantile_days": self.quantile_value(level),
                "status": self.quantile_status(level),
                "reason": self.quantile_reason(level),
            }
            for level in self.quantiles
        ]
        return pd.DataFrame(rows, columns=list(QUANTILE_COLUMNS))


def fit_kaplan_meier(
    durations: Iterable[float] | pd.Series,
    events: Iterable[int] | pd.Series,
    *,
    group_type: str = GROUP_GLOBAL,
    group_value: str = "ALL",
    quantiles: Iterable[float] = T7_QUANTILES,
    confidence_level: float = T7_CONFIDENCE_LEVEL,
    min_observations: int = 1,
    min_events: int = 1,
) -> KaplanMeierFit:
    """Ajuste une courbe Kaplan-Meier avec censure a droite.

    Les quantiles sont les premiers temps d'evenement ou la survie passe au
    niveau cible (P10 : S <= 0,90 ; P50 : S <= 0,50 ; P90 : S <= 0,10). Un
    quantile non atteint dans le support observe reste ``None`` avec un statut
    explicite.
    """
    if min_observations < 1 or min_events < 1:
        raise ValueError("les seuils de support doivent etre >= 1")
    if not 0 < confidence_level < 1:
        raise ValueError("confidence_level doit etre strictement entre 0 et 1")
    levels = _clean_quantiles(quantiles)
    data = _prepare_survival_data(durations, events)
    n_observations = int(len(data))
    n_events = int(data["event"].sum()) if n_observations else 0
    n_censored = n_observations - n_events

    if n_observations == 0:
        return KaplanMeierFit(
            group_type=group_type,
            group_value=group_value,
            quantiles=levels,
            n_observations=0,
            n_events=0,
            n_censored=0,
            min_duration_days=None,
            max_support_days=None,
            quantile_values={level: None for level in levels},
            quantile_statuses={level: QUANTILE_INSUFFICIENT_SUPPORT for level in levels},
            quantile_reasons={level: SUPPORT_NO_OBSERVATIONS for level in levels},
            support_ok=False,
            support_reason=SUPPORT_NO_OBSERVATIONS,
        )

    if n_observations < min_observations:
        support_reason = SUPPORT_INSUFFICIENT_OBSERVATIONS
    elif n_events < min_events:
        support_reason = SUPPORT_INSUFFICIENT_EVENTS
    else:
        support_reason = SUPPORT_OK
    support_ok = support_reason == SUPPORT_OK

    unique_times = sorted(float(value) for value in data["duration"].unique())
    times: list[float] = []
    at_risk_values: list[int] = []
    event_values: list[int] = []
    censored_values: list[int] = []
    survival_values: list[float] = []
    lower_values: list[float] = []
    upper_values: list[float] = []
    variance_values: list[float] = []

    if unique_times[0] > 0:
        times.append(0.0)
        at_risk_values.append(n_observations)
        event_values.append(0)
        censored_values.append(0)
        survival_values.append(1.0)
        lower_values.append(1.0)
        upper_values.append(1.0)
        variance_values.append(0.0)

    survival = 1.0
    cumulative_variance = 0.0
    z_value = _normal_quantile(confidence_level)
    for time_value in unique_times:
        at_risk = int(data["duration"].ge(time_value).sum())
        deaths = int(
            (data["duration"].eq(time_value) & data["event"].eq(1)).sum()
        )
        censored = int(
            (data["duration"].eq(time_value) & data["event"].eq(0)).sum()
        )
        if deaths > at_risk:
            raise RuntimeError("incoherence Kaplan-Meier : deces > a risque")
        if deaths > 0:
            survival *= 1.0 - deaths / at_risk
            if at_risk > deaths:
                cumulative_variance += deaths / (at_risk * (at_risk - deaths))
            else:
                cumulative_variance = math.inf
        lower, upper = _greenwood_ci(survival, cumulative_variance, z_value)
        times.append(time_value)
        at_risk_values.append(at_risk)
        event_values.append(deaths)
        censored_values.append(censored)
        survival_values.append(float(max(0.0, min(1.0, survival))))
        lower_values.append(lower)
        upper_values.append(upper)
        variance_values.append(cumulative_variance)

    quantile_values: dict[float, float | None] = {}
    quantile_statuses: dict[float, str] = {}
    quantile_reasons: dict[float, str] = {}
    for level in levels:
        if not support_ok:
            quantile_values[level] = None
            quantile_statuses[level] = QUANTILE_INSUFFICIENT_SUPPORT
            quantile_reasons[level] = support_reason
            continue
        if n_events == 0:
            quantile_values[level] = None
            quantile_statuses[level] = QUANTILE_NO_EVENTS
            quantile_reasons[level] = QUANTILE_NO_EVENTS
            continue
        target_survival = 1.0 - level
        found: float | None = None
        for time_value, deaths, current_survival in zip(
            times, event_values, survival_values
        ):
            if deaths > 0 and current_survival <= target_survival + 1e-12:
                found = float(time_value)
                break
        if found is None:
            quantile_values[level] = None
            quantile_statuses[level] = QUANTILE_NOT_REACHED
            quantile_reasons[level] = QUANTILE_NOT_REACHED
        else:
            quantile_values[level] = found
            quantile_statuses[level] = QUANTILE_ESTIMATED
            quantile_reasons[level] = QUANTILE_ESTIMATED

    return KaplanMeierFit(
        group_type=group_type,
        group_value=str(group_value),
        quantiles=levels,
        n_observations=n_observations,
        n_events=n_events,
        n_censored=n_censored,
        min_duration_days=float(data["duration"].min()),
        max_support_days=float(data["duration"].max()),
        times=tuple(times),
        at_risk=tuple(at_risk_values),
        events=tuple(event_values),
        censored=tuple(censored_values),
        survival=tuple(survival_values),
        ci_lower=tuple(lower_values),
        ci_upper=tuple(upper_values),
        cumulative_variance=tuple(variance_values),
        quantile_values=quantile_values,
        quantile_statuses=quantile_statuses,
        quantile_reasons=quantile_reasons,
        support_ok=support_ok,
        support_reason=support_reason,
    )


def _group_counts(frame: pd.DataFrame, column: str) -> dict[str, tuple[int, int]]:
    if column not in frame.columns or frame.empty:
        return {}
    values = _normalized_text(frame[column])
    stage = frame.assign(_group=values).loc[values.notna()]
    if stage.empty:
        return {}
    grouped = stage.groupby("_group", dropna=True, observed=True)
    counts: dict[str, tuple[int, int]] = {}
    for key, group in grouped:
        counts[str(key)] = (int(len(group)), int(group["event"].sum()))
    return counts


def build_group_fits(
    frame: pd.DataFrame,
    *,
    group_column: str,
    group_type: str,
    quantiles: tuple[float, ...],
    confidence_level: float,
    min_observations: int,
    min_events: int,
    excluded_values: frozenset[str] = frozenset(),
) -> dict[str, KaplanMeierFit]:
    """Ajuste une courbe par valeur d'une colonne de sous-population."""
    if group_column not in frame.columns:
        raise ValueError(f"build_group_fits: colonne absente {group_column!r}")
    values = _normalized_text(frame[group_column])
    stage = frame.assign(_group=values).loc[values.notna()]
    if excluded_values and not stage.empty:
        stage = stage.loc[~stage["_group"].isin(excluded_values)]
    fits: dict[str, KaplanMeierFit] = {}
    if stage.empty:
        return fits
    for key, group in stage.groupby("_group", dropna=True, observed=True):
        fits[str(key)] = fit_kaplan_meier(
            group["duration_days"],
            group["event"],
            group_type=group_type,
            group_value=str(key),
            quantiles=quantiles,
            confidence_level=confidence_level,
            min_observations=min_observations,
            min_events=min_events,
        )
    return fits


@dataclass(frozen=True)
class HierarchicalKMPredictor:
    """Estimateur A : Kaplan-Meier client, replie categorie puis global."""

    global_fit: KaplanMeierFit
    category_fits: Mapping[str, KaplanMeierFit]
    client_fits: Mapping[str, KaplanMeierFit]
    category_counts: Mapping[str, tuple[int, int]]
    client_counts: Mapping[str, tuple[int, int]]
    quantiles: tuple[float, ...]
    confidence_level: float
    min_global_observations: int
    min_global_events: int
    min_category_observations: int
    min_category_events: int
    min_client_observations: int
    min_client_events: int
    fit_partition_id: str = ""
    fit_cutoff: pd.Timestamp | None = None

    def to_dict(self) -> dict[str, object]:
        return {
            "fit_partition_id": self.fit_partition_id,
            "fit_cutoff": (
                None if self.fit_cutoff is None else self.fit_cutoff.date().isoformat()
            ),
            "quantiles": list(self.quantiles),
            "confidence_level": self.confidence_level,
            "global": self.global_fit.support_summary(),
            "n_category_fits": len(self.category_fits),
            "n_client_fits": len(self.client_fits),
            "n_category_supported": int(
                sum(fit.support_ok for fit in self.category_fits.values())
            ),
            "n_client_supported": int(
                sum(fit.support_ok for fit in self.client_fits.values())
            ),
            "thresholds": {
                "global_observations": self.min_global_observations,
                "global_events": self.min_global_events,
                "category_observations": self.min_category_observations,
                "category_events": self.min_category_events,
                "client_observations": self.min_client_observations,
                "client_events": self.min_client_events,
            },
        }


def fit_hierarchical_km(
    train: pd.DataFrame,
    *,
    quantiles: Iterable[float] = T7_QUANTILES,
    confidence_level: float = T7_CONFIDENCE_LEVEL,
    min_global_observations: int = T7_MIN_GLOBAL_OBSERVATIONS,
    min_global_events: int = T7_MIN_GLOBAL_EVENTS,
    min_category_observations: int = T7_MIN_CATEGORY_OBSERVATIONS,
    min_category_events: int = T7_MIN_CATEGORY_EVENTS,
    min_client_observations: int = T7_MIN_CLIENT_OBSERVATIONS,
    min_client_events: int = T7_MIN_CLIENT_EVENTS,
    fit_partition_id: str = "",
    fit_cutoff: pd.Timestamp | None = None,
) -> HierarchicalKMPredictor:
    """Ajuste les courbes globales, par categorie et par client sur un train."""
    required = {"duration_days", "event", "client_id", "revenue_category"}
    missing = sorted(required - set(train.columns))
    if missing:
        raise ValueError(f"fit_hierarchical_km: colonnes absentes {missing}")
    levels = _clean_quantiles(quantiles)

    global_fit = fit_kaplan_meier(
        train["duration_days"],
        train["event"],
        group_type=GROUP_GLOBAL,
        group_value="ALL",
        quantiles=levels,
        confidence_level=confidence_level,
        min_observations=min_global_observations,
        min_events=min_global_events,
    )
    category_fits = build_group_fits(
        train,
        group_column="revenue_category",
        group_type=GROUP_CATEGORY,
        quantiles=levels,
        confidence_level=confidence_level,
        min_observations=min_category_observations,
        min_events=min_category_events,
        excluded_values=CATEGORY_EXCLUDED_VALUES,
    )
    client_fits = build_group_fits(
        train,
        group_column="client_id",
        group_type=GROUP_CLIENT,
        quantiles=levels,
        confidence_level=confidence_level,
        min_observations=min_client_observations,
        min_events=min_client_events,
    )
    return HierarchicalKMPredictor(
        global_fit=global_fit,
        category_fits=category_fits,
        client_fits=client_fits,
        category_counts=_group_counts(train, "revenue_category"),
        client_counts=_group_counts(train, "client_id"),
        quantiles=levels,
        confidence_level=confidence_level,
        min_global_observations=min_global_observations,
        min_global_events=min_global_events,
        min_category_observations=min_category_observations,
        min_category_events=min_category_events,
        min_client_observations=min_client_observations,
        min_client_events=min_client_events,
        fit_partition_id=fit_partition_id,
        fit_cutoff=fit_cutoff,
    )


def _select_central_fit(
    predictor: HierarchicalKMPredictor,
    client_value: str | None,
    category_value: str | None,
) -> tuple[str, KaplanMeierFit | None, list[str]]:
    attempts: list[str] = []
    candidates: list[tuple[str, str | None, KaplanMeierFit | None]] = [
        (GROUP_CLIENT, client_value, predictor.client_fits.get(client_value or "")),
        (
            GROUP_CATEGORY,
            category_value,
            predictor.category_fits.get(category_value or ""),
        ),
        (GROUP_GLOBAL, "ALL", predictor.global_fit),
    ]
    for source, key, fit in candidates:
        if source != GROUP_GLOBAL and (key is None or fit is None):
            attempts.append(f"{source}_NO_TRAIN_DATA")
            continue
        if fit is None:
            attempts.append(f"{source}_NO_FIT")
            continue
        status = fit.quantile_status(P50_LEVEL)
        if fit.support_ok and status == QUANTILE_ESTIMATED:
            return source, fit, attempts
        if not fit.support_ok:
            attempts.append(f"{source}_{fit.support_reason}")
        else:
            attempts.append(f"{source}_{status}")
    return SOURCE_UNAVAILABLE, None, attempts


def predict_km_quantiles(
    frame: pd.DataFrame,
    predictor: HierarchicalKMPredictor,
) -> pd.DataFrame:
    """Ajoute les quantiles KM et le niveau de repli a chaque ligne."""
    required = {"client_id", "revenue_category", "invoice_date"}
    missing = sorted(required - set(frame.columns))
    if missing:
        raise ValueError(f"predict_km_quantiles: colonnes absentes {missing}")

    work = frame.copy()
    client_values = _normalized_text(work["client_id"])
    category_values = _normalized_text(work["revenue_category"])
    invoice_dates = pd.to_datetime(work["invoice_date"], errors="coerce")
    records: list[dict[str, object]] = []

    for position in range(len(work)):
        client_value = (
            None if pd.isna(client_values.iloc[position]) else str(client_values.iloc[position])
        )
        category_value = (
            None
            if pd.isna(category_values.iloc[position])
            else str(category_values.iloc[position])
        )
        source, selected, attempts = _select_central_fit(
            predictor, client_value, category_value
        )
        record: dict[str, object] = {}
        client_count = predictor.client_counts.get(client_value or "", (0, 0))
        category_count = predictor.category_counts.get(category_value or "", (0, 0))

        for level in predictor.quantiles:
            label = quantile_label(level)
            if selected is None:
                record[f"km_{label}"] = None
                record[f"km_{label}_date"] = pd.NaT
                record[f"km_{label}_status"] = QUANTILE_UNAVAILABLE
                record[f"km_{label}_reason"] = ";".join(attempts)
            else:
                value = selected.quantile_value(level)
                record[f"km_{label}"] = value
                if value is None or pd.isna(invoice_dates.iloc[position]):
                    record[f"km_{label}_date"] = pd.NaT
                else:
                    record[f"km_{label}_date"] = invoice_dates.iloc[position] + pd.Timedelta(
                        days=int(round(float(value)))
                    )
                record[f"km_{label}_status"] = selected.quantile_status(level)
                record[f"km_{label}_reason"] = selected.quantile_reason(level)

        record["km_P50_source"] = source
        record["km_P50_method"] = (
            SOURCE_UNAVAILABLE if selected is None else f"KM_{source}"
        )
        record["km_selected_group"] = (
            None if selected is None else selected.group_value
        )
        record["km_selected_support_days"] = (
            None if selected is None else selected.max_support_days
        )
        record["km_client_n_observations"] = int(client_count[0])
        record["km_client_n_events"] = int(client_count[1])
        record["km_category_n_observations"] = int(category_count[0])
        record["km_category_n_events"] = int(category_count[1])
        record["km_global_n_observations"] = int(predictor.global_fit.n_observations)
        record["km_global_n_events"] = int(predictor.global_fit.n_events)
        records.append(record)

    if not records:
        result = work.copy()
        for column in PREDICTION_COLUMNS:
            result[column] = pd.Series(dtype="object")
        return result

    predictions = pd.DataFrame(records, index=work.index)
    ordered = [column for column in PREDICTION_COLUMNS if column in predictions.columns]
    extra = [column for column in predictions.columns if column not in ordered]
    predictions = predictions.loc[:, [*ordered, *extra]]
    return pd.concat([work, predictions], axis=1)


def collect_group_tables(
    predictor: HierarchicalKMPredictor,
    *,
    fit_partition_id: str,
    block: str,
    fold_id: str,
    fit_cutoff: pd.Timestamp | None,
) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Retourne (courbes, quantiles, resumes) pour toutes les sous-populations."""
    fits: list[KaplanMeierFit] = [predictor.global_fit]
    fits.extend(predictor.category_fits[key] for key in sorted(predictor.category_fits))
    fits.extend(predictor.client_fits[key] for key in sorted(predictor.client_fits))

    curve_rows: list[pd.DataFrame] = []
    quantile_rows: list[dict[str, object]] = []
    summary_rows: list[dict[str, object]] = []
    for fit in fits:
        curve = fit.curve_frame()
        if not curve.empty:
            curve.insert(0, "fit_partition_id", fit_partition_id)
            curve.insert(1, "block", block)
            curve.insert(2, "fold_id", fold_id)
            curve.insert(3, "fit_cutoff", fit_cutoff)
            curve.insert(4, "group_type", fit.group_type)
            curve.insert(5, "group_value", fit.group_value)
            curve.insert(6, "n_observations", fit.n_observations)
            curve.insert(7, "n_events_total", fit.n_events)
            curve.insert(8, "n_censored_total", fit.n_censored)
            curve.insert(9, "max_support_days", fit.max_support_days)
            curve.insert(10, "support_ok", fit.support_ok)
            curve.insert(11, "support_reason", fit.support_reason)
            curve_rows.append(curve)
        for level in fit.quantiles:
            quantile_rows.append(
                {
                    "fit_partition_id": fit_partition_id,
                    "block": block,
                    "fold_id": fold_id,
                    "fit_cutoff": fit_cutoff,
                    "group_type": fit.group_type,
                    "group_value": fit.group_value,
                    "n_observations": fit.n_observations,
                    "n_events": fit.n_events,
                    "n_censored": fit.n_censored,
                    "max_support_days": fit.max_support_days,
                    "support_ok": fit.support_ok,
                    "support_reason": fit.support_reason,
                    "quantile": quantile_label(level),
                    "quantile_level": level,
                    "quantile_days": fit.quantile_value(level),
                    "status": fit.quantile_status(level),
                    "reason": fit.quantile_reason(level),
                }
            )
        row = fit.support_summary()
        row.update(
            {
                "fit_partition_id": fit_partition_id,
                "block": block,
                "fold_id": fold_id,
                "fit_cutoff": fit_cutoff,
            }
        )
        summary_rows.append(row)

    curves = (
        pd.concat(curve_rows, ignore_index=True)
        if curve_rows
        else pd.DataFrame(columns=["fit_partition_id", "group_type", *CURVE_COLUMNS])
    )
    quantiles = pd.DataFrame(quantile_rows)
    summaries = pd.DataFrame(summary_rows)
    return curves, quantiles, summaries


# --- T8 - Cox proportional hazards (Specification etape T8, guide J2) --------

COX_METHOD = "COX_PH_RIDGE"
COX_SOURCE = "COX"
COX_LINEAR_PREDICTOR = "cox_linear_predictor"
COX_MISSING_LEVEL = "MISSING"
COX_OTHER_LEVEL = "OTHER"
COX_REFERENCE_PROFILE = "REFERENCE_X0"

COX_PREDICTION_COLUMNS: tuple[str, ...] = (
    "cox_P10",
    "cox_P50",
    "cox_P90",
    "cox_P10_date",
    "cox_P50_date",
    "cox_P90_date",
    "cox_P10_status",
    "cox_P50_status",
    "cox_P90_status",
    "cox_P10_reason",
    "cox_P50_reason",
    "cox_P90_reason",
    "cox_linear_predictor",
    "cox_P50_source",
    "cox_P50_method",
    "cox_n_features",
    "cox_penalty",
)


@dataclass(frozen=True)
class CoxFeatureSpec:
    """Definition explicite des variables entrees dans le Cox penalise.

    Les colonnes client et sous-categorie sont exclues de la matrice Cox
    primaire : le client est deja decrit par les variables d'historique et
    Kaplan-Meier reste l'estimateur client de reference (T7). La
    sous-categorie, tres incomplète, est contrôlée par la catégorie et le code.
    """

    numeric_columns: tuple[str, ...] = T8_NUMERIC_FEATURES
    categorical_columns: tuple[str, ...] = T8_CATEGORICAL_FEATURES
    min_category_count: int = T8_MIN_CATEGORY_COUNT
    missing_level: str = COX_MISSING_LEVEL
    other_level: str = COX_OTHER_LEVEL

    def __post_init__(self) -> None:
        if not self.numeric_columns and not self.categorical_columns:
            raise ValueError("CoxFeatureSpec: aucune feature configuree")
        if self.min_category_count < 1:
            raise ValueError("CoxFeatureSpec: min_category_count doit etre >= 1")
        overlap = set(self.numeric_columns) & set(self.categorical_columns)
        if overlap:
            raise ValueError(f"CoxFeatureSpec: colonnes a la fois numeriques et categorielles {sorted(overlap)}")

    @property
    def required_columns(self) -> tuple[str, ...]:
        return tuple(self.numeric_columns) + tuple(self.categorical_columns)


def _normalize_category(series: pd.Series, missing_level: str) -> pd.Series:
    text = series.astype("string").str.strip()
    text = text.mask(text.eq(""))
    return text.fillna(missing_level)


@dataclass
class CoxDesign:
    """Matrice de conception figeable : imputation, standardisation, modalites."""

    feature_spec: CoxFeatureSpec
    numeric_columns: tuple[str, ...]
    categorical_levels: Mapping[str, tuple[str, ...]]
    category_references: Mapping[str, str]
    numeric_medians: Mapping[str, float]
    numeric_means: Mapping[str, float]
    numeric_stds: Mapping[str, float]
    feature_names: tuple[str, ...]

    @classmethod
    def from_frame(cls, frame: pd.DataFrame, spec: CoxFeatureSpec) -> "CoxDesign":
        missing = sorted(set(spec.required_columns) - set(frame.columns))
        if missing:
            raise ValueError(f"CoxDesign: colonnes absentes {missing}")
        if frame.empty:
            raise ValueError("CoxDesign: train vide")

        numeric_medians: dict[str, float] = {}
        numeric_means: dict[str, float] = {}
        numeric_stds: dict[str, float] = {}
        kept_numeric: list[str] = []
        for column in spec.numeric_columns:
            values = pd.to_numeric(frame[column], errors="coerce").astype("float64")
            median = float(values.median()) if values.notna().any() else 0.0
            if not math.isfinite(median):
                median = 0.0
            filled = values.fillna(median)
            mean = float(filled.mean())
            std = float(filled.std(ddof=0))
            if not math.isfinite(std) or std <= 1e-12:
                # Une variable constante dans le train n'apporte aucune information
                # et rendrait le coefficient artificiellement instable.
                continue
            numeric_medians[column] = median
            numeric_means[column] = mean
            numeric_stds[column] = std
            kept_numeric.append(column)
        numeric_columns = tuple(kept_numeric)

        categorical_levels: dict[str, tuple[str, ...]] = {}
        category_references: dict[str, str] = {}
        for column in spec.categorical_columns:
            values = _normalize_category(frame[column], spec.missing_level)
            counts = values.value_counts(dropna=False)
            if counts.empty:
                category_references[column] = spec.missing_level
                categorical_levels[column] = ()
                continue
            reference = str(counts.index[0])
            kept = {
                str(value)
                for value, count in counts.items()
                if int(count) >= spec.min_category_count
            }
            if spec.missing_level in set(values):
                kept.add(spec.missing_level)
            known = set(counts.index.astype(str))
            collapsed = known - kept - {reference}
            levels = sorted(kept - {reference})
            if collapsed and spec.other_level != reference:
                if spec.other_level not in levels:
                    levels.append(spec.other_level)
                    levels = sorted(set(levels))
            category_references[column] = reference
            categorical_levels[column] = tuple(levels)

        feature_names: list[str] = list(numeric_columns)
        for column in spec.categorical_columns:
            for level in categorical_levels[column]:
                feature_names.append(f"{column}={level}")

        return cls(
            feature_spec=spec,
            numeric_columns=numeric_columns,
            categorical_levels=categorical_levels,
            category_references=category_references,
            numeric_medians=numeric_medians,
            numeric_means=numeric_means,
            numeric_stds=numeric_stds,
            feature_names=tuple(feature_names),
        )

    def transform(self, frame: pd.DataFrame) -> np.ndarray:
        missing = sorted(set(self.feature_spec.required_columns) - set(frame.columns))
        if missing:
            raise ValueError(f"CoxDesign.transform: colonnes absentes {missing}")
        n_rows = len(frame)
        columns: list[np.ndarray] = []
        for column in self.numeric_columns:
            values = pd.to_numeric(frame[column], errors="coerce").astype("float64")
            values = values.fillna(self.numeric_medians[column])
            standardized = (
                values.to_numpy(dtype="float64") - self.numeric_means[column]
            ) / self.numeric_stds[column]
            columns.append(standardized)
        for column in self.feature_spec.categorical_columns:
            values = _normalize_category(frame[column], self.feature_spec.missing_level)
            reference = self.category_references[column]
            levels = set(self.categorical_levels[column])
            mapped = values.map(
                lambda value: (
                    value
                    if value in levels or value == reference
                    else (self.feature_spec.other_level if self.feature_spec.other_level in levels else reference)
                )
            )
            for level in self.categorical_levels[column]:
                columns.append(mapped.eq(level).to_numpy(dtype="float64"))
        if not columns:
            return np.empty((n_rows, 0), dtype="float64")
        return np.column_stack(columns).astype("float64", copy=False)

    def to_dict(self) -> dict[str, object]:
        return {
            "numeric_columns": list(self.numeric_columns),
            "categorical_columns": list(self.feature_spec.categorical_columns),
            "numeric_medians": dict(self.numeric_medians),
            "numeric_means": dict(self.numeric_means),
            "numeric_stds": dict(self.numeric_stds),
            "categorical_levels": {key: list(value) for key, value in self.categorical_levels.items()},
            "category_references": dict(self.category_references),
            "n_features": len(self.feature_names),
            "feature_names": list(self.feature_names),
            "min_category_count": self.feature_spec.min_category_count,
            "dropped_constant_numeric": sorted(
                set(self.feature_spec.numeric_columns) - set(self.numeric_columns)
            ),
        }


def _prepare_cox_training(
    frame: pd.DataFrame,
    spec: CoxFeatureSpec,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, CoxDesign]:
    required = {"duration_days", "event", *spec.required_columns}
    missing = sorted(required - set(frame.columns))
    if missing:
        raise ValueError(f"fit_cox_ph: colonnes absentes {missing}")
    data = frame.copy()
    duration = pd.to_numeric(data["duration_days"], errors="coerce")
    event = pd.to_numeric(data["event"], errors="coerce")
    if duration.isna().any() or event.isna().any():
        raise ValueError("fit_cox_ph: duree ou evenement manquant")
    if not event.isin([0, 1]).all():
        raise ValueError("fit_cox_ph: event doit valoir 0 ou 1")
    if duration.lt(0).any():
        raise ValueError("fit_cox_ph: duree negative")
    design = CoxDesign.from_frame(data, spec)
    x_matrix = design.transform(data)
    if x_matrix.shape[1] == 0:
        raise ValueError("fit_cox_ph: aucune variable de conception")
    return (
        x_matrix,
        duration.to_numpy(dtype="float64"),
        event.to_numpy(dtype="int64"),
        design,
    )


def _cox_terms(
    beta: np.ndarray,
    x_matrix: np.ndarray,
    duration: np.ndarray,
    event: np.ndarray,
    penalty: float,
) -> tuple[float, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Log-vraisemblance partielle Breslow, gradient, information et residus."""
    n_rows, n_features = x_matrix.shape
    eta = np.clip(x_matrix @ beta, -50.0, 50.0)
    exp_eta = np.exp(eta)
    order = np.argsort(duration, kind="mergesort")
    durations_sorted = duration[order]
    x_sorted = x_matrix[order]
    events_sorted = event[order]
    exp_sorted = exp_eta[order]

    risk_exp = np.cumsum(exp_sorted[::-1])[::-1]
    risk_x = np.cumsum((x_sorted * exp_sorted[:, None])[::-1], axis=0)[::-1]
    weighted_xx = np.einsum("ij,ik,i->ijk", x_sorted, x_sorted, exp_sorted)
    risk_xx = np.cumsum(weighted_xx[::-1], axis=0)[::-1]

    unique_times, starts, counts = np.unique(
        durations_sorted, return_index=True, return_counts=True
    )
    log_likelihood = 0.0
    gradient = np.zeros(n_features, dtype="float64")
    information = np.zeros((n_features, n_features), dtype="float64")
    schoenfeld_rows: list[np.ndarray] = []
    schoenfeld_times: list[float] = []

    for time_value, start, count in zip(unique_times, starts, counts):
        end = int(start + count)
        group_events = events_sorted[int(start) : end]
        n_deaths = int(group_events.sum())
        if n_deaths == 0:
            continue
        risk_sum = float(risk_exp[int(start)])
        if not math.isfinite(risk_sum) or risk_sum <= 0:
            raise RuntimeError("Cox: somme des risques non finie")
        mean_x = risk_x[int(start)] / risk_sum
        event_x = x_sorted[int(start) : end][group_events == 1].sum(axis=0)
        log_likelihood += float(event_x @ beta) - n_deaths * math.log(risk_sum)
        gradient += event_x - n_deaths * mean_x
        second_moment = risk_xx[int(start)] / risk_sum
        information += n_deaths * (second_moment - np.outer(mean_x, mean_x))
        event_rows = x_sorted[int(start) : end][group_events == 1]
        if len(event_rows):
            schoenfeld_rows.append(event_rows - mean_x)
            schoenfeld_times.extend([float(time_value)] * len(event_rows))

    log_likelihood -= 0.5 * penalty * float(beta @ beta)
    gradient -= penalty * beta
    information += penalty * np.eye(n_features)
    schoenfeld = (
        np.vstack(schoenfeld_rows)
        if schoenfeld_rows
        else np.empty((0, n_features), dtype="float64")
    )
    return (
        float(log_likelihood),
        gradient,
        information,
        schoenfeld,
        np.asarray(schoenfeld_times, dtype="float64"),
    )


def _cox_log_likelihood(
    beta: np.ndarray,
    x_matrix: np.ndarray,
    duration: np.ndarray,
    event: np.ndarray,
    penalty: float,
) -> float:
    eta = np.clip(x_matrix @ beta, -50.0, 50.0)
    exp_eta = np.exp(eta)
    order = np.argsort(duration, kind="mergesort")
    durations_sorted = duration[order]
    events_sorted = event[order]
    exp_sorted = exp_eta[order]
    risk_exp = np.cumsum(exp_sorted[::-1])[::-1]
    unique_times, starts, counts = np.unique(
        durations_sorted, return_index=True, return_counts=True
    )
    log_likelihood = 0.0
    for _, start, count in zip(unique_times, starts, counts):
        end = int(start + count)
        group_events = events_sorted[int(start) : end]
        n_deaths = int(group_events.sum())
        if n_deaths == 0:
            continue
        risk_sum = float(risk_exp[int(start)])
        if not math.isfinite(risk_sum) or risk_sum <= 0:
            raise RuntimeError("Cox: somme des risques non finie")
        event_rows = x_matrix[order][int(start) : end][group_events == 1]
        log_likelihood += float(event_rows.sum(axis=0) @ beta) - n_deaths * math.log(
            risk_sum
        )
    return float(log_likelihood - 0.5 * penalty * float(beta @ beta))


def _fit_cox_core(
    x_matrix: np.ndarray,
    duration: np.ndarray,
    event: np.ndarray,
    *,
    penalty: float,
    max_iter: int,
    tolerance: float,
) -> dict[str, object]:
    n_features = x_matrix.shape[1]
    beta = np.zeros(n_features, dtype="float64")
    converged = False
    n_iterations = 0
    gradient_norm = math.inf
    for iteration in range(1, max_iter + 1):
        n_iterations = iteration
        log_likelihood, gradient, information, _, _ = _cox_terms(
            beta, x_matrix, duration, event, penalty
        )
        gradient_norm = float(np.linalg.norm(gradient, ord=np.inf))
        if not math.isfinite(gradient_norm):
            break
        if gradient_norm <= tolerance:
            converged = True
            break
        try:
            step = np.linalg.solve(information, gradient)
        except np.linalg.LinAlgError:
            step = np.linalg.lstsq(information, gradient, rcond=None)[0]
        if not np.all(np.isfinite(step)):
            break
        step_norm = float(np.linalg.norm(step, ord=np.inf))
        if step_norm <= tolerance:
            converged = True
            break
        improved = False
        alpha = 1.0
        for _ in range(25):
            candidate = beta + alpha * step
            candidate_log_likelihood = _cox_log_likelihood(
                candidate, x_matrix, duration, event, penalty
            )
            if candidate_log_likelihood >= log_likelihood - 1e-10:
                beta = candidate
                improved = True
                break
            alpha *= 0.5
        if not improved:
            break
    return {
        "beta": beta,
        "converged": converged,
        "n_iterations": n_iterations,
        "gradient_norm": gradient_norm,
    }


def _cox_baseline(
    beta: np.ndarray,
    x_matrix: np.ndarray,
    duration: np.ndarray,
    event: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Hazard cumule de Breslow aux temps d'evenement observes."""
    eta = np.clip(x_matrix @ beta, -50.0, 50.0)
    exp_eta = np.exp(eta)
    order = np.argsort(duration, kind="mergesort")
    durations_sorted = duration[order]
    events_sorted = event[order]
    exp_sorted = exp_eta[order]
    risk_exp = np.cumsum(exp_sorted[::-1])[::-1]
    unique_times, starts, counts = np.unique(
        durations_sorted, return_index=True, return_counts=True
    )
    cumulative_hazard: list[float] = []
    event_times: list[float] = []
    total = 0.0
    for time_value, start, count in zip(unique_times, starts, counts):
        end = int(start + count)
        n_deaths = int(events_sorted[int(start) : end].sum())
        if n_deaths == 0:
            continue
        risk_sum = float(risk_exp[int(start)])
        if not math.isfinite(risk_sum) or risk_sum <= 0:
            raise RuntimeError("Cox: baseline impossible, somme des risques non finie")
        total += n_deaths / risk_sum
        event_times.append(float(time_value))
        cumulative_hazard.append(float(total))
    return (
        np.asarray(event_times, dtype="float64"),
        np.asarray(cumulative_hazard, dtype="float64"),
    )


def _coefficient_stability(
    frame: pd.DataFrame,
    design: CoxDesign,
    reference_beta: np.ndarray,
    *,
    penalty: float,
    max_iter: int,
    tolerance: float,
) -> dict[str, object]:
    """Stabilite temporelle : deux moities chronologiques, meme conception."""
    if "invoice_date" not in frame.columns:
        return {"status": "SKIPPED", "reason": "invoice_date_absente"}
    dates = pd.to_datetime(frame["invoice_date"], errors="coerce")
    if dates.isna().any():
        return {"status": "SKIPPED", "reason": "invoice_date_invalide"}
    median_date = dates.median()
    early = frame.loc[dates.le(median_date)]
    late = frame.loc[dates.gt(median_date)]
    if early.empty or late.empty:
        return {"status": "SKIPPED", "reason": "moitie_vide"}
    betas: list[np.ndarray] = []
    events: list[int] = []
    matrices: list[np.ndarray] = []
    for subset in (early, late):
        duration = pd.to_numeric(subset["duration_days"], errors="coerce").to_numpy(
            dtype="float64"
        )
        event = pd.to_numeric(subset["event"], errors="coerce").to_numpy(dtype="int64")
        if int(event.sum()) < 2:
            return {"status": "SKIPPED", "reason": "moins_de_2_evenements_dans_une_moitie"}
        x_subset = design.transform(subset)
        core = _fit_cox_core(
            x_subset,
            duration,
            event,
            penalty=penalty,
            max_iter=max_iter,
            tolerance=tolerance,
        )
        betas.append(np.asarray(core["beta"], dtype="float64"))
        events.append(int(event.sum()))
        matrices.append(x_subset)
    first, second = betas
    # Les variables constantes dans une moitie n'ont pas de coefficient
    # identifiable : les exclure evite un faux signal d'instabilite.
    identifiable = (np.std(matrices[0], axis=0) > 1e-12) & (
        np.std(matrices[1], axis=0) > 1e-12
    )
    n_identifiable = int(identifiable.sum())
    if n_identifiable == 0:
        return {"status": "SKIPPED", "reason": "aucune_variable_identifiable"}
    first_id = first[identifiable]
    second_id = second[identifiable]
    denominator = np.abs(first_id) + np.abs(second_id) + 1e-9
    relative_changes = np.abs(first_id - second_id) / denominator
    relative_change = float(np.max(relative_changes))
    worst_position = int(np.argmax(relative_changes))
    identifiable_names = [
        name for name, keep in zip(design.feature_names, identifiable) if keep
    ]
    sign_agreement = float(np.mean(np.sign(first_id) == np.sign(second_id)))
    if np.std(first_id) > 0 and np.std(second_id) > 0:
        beta_correlation = float(np.corrcoef(first_id, second_id)[0, 1])
    else:
        beta_correlation = math.nan
    reference_norm = float(np.linalg.norm(reference_beta))
    return {
        "status": "COMPUTED",
        "median_invoice_date": median_date.date().isoformat(),
        "n_early": int(len(early)),
        "n_late": int(len(late)),
        "n_events_early": events[0],
        "n_events_late": events[1],
        "n_identifiable_features": n_identifiable,
        "n_excluded_non_identifiable": int(len(identifiable) - n_identifiable),
        "max_abs_relative_change": relative_change,
        "max_abs_relative_change_feature": identifiable_names[worst_position],
        "max_abs_relative_change_beta_early": float(first_id[worst_position]),
        "max_abs_relative_change_beta_late": float(second_id[worst_position]),
        "sign_agreement": sign_agreement,
        "beta_correlation": beta_correlation,
        "reference_beta_norm": reference_norm,
    }


@dataclass
class CoxPHFit:
    """Modele Cox penalise fige a une origine d'entrainement."""

    design: CoxDesign
    beta: np.ndarray
    penalty: float
    n_observations: int
    n_events: int
    n_censored: int
    log_likelihood: float
    n_iterations: int
    converged: bool
    gradient_norm: float
    condition_number: float
    max_abs_feature_correlation: float
    n_high_correlations: int
    standard_errors: np.ndarray
    wald_z: np.ndarray
    wald_p: np.ndarray
    baseline_times: np.ndarray
    baseline_cumulative_hazard: np.ndarray
    ph_correlations: Mapping[str, float]
    ph_pvalues: Mapping[str, float]
    ph_flagged_features: tuple[str, ...]
    stability: Mapping[str, object]
    influential_max_abs: float
    influential_count: int
    max_correlation_pair: tuple[str, str] = ()
    fit_cutoff: pd.Timestamp | None = None
    fit_partition_id: str = ""
    confidence_level: float = T7_CONFIDENCE_LEVEL

    @property
    def feature_names(self) -> tuple[str, ...]:
        return self.design.feature_names

    def baseline_frame(self) -> pd.DataFrame:
        survival = np.exp(-self.baseline_cumulative_hazard)
        return pd.DataFrame(
            {
                "time": self.baseline_times,
                "cumulative_hazard": self.baseline_cumulative_hazard,
                "survival": survival,
            }
        )

    def coefficient_frame(self) -> pd.DataFrame:
        z_value = _normal_quantile(self.confidence_level)
        hazard_ratio = np.exp(self.beta)
        lower = np.exp(self.beta - z_value * self.standard_errors)
        upper = np.exp(self.beta + z_value * self.standard_errors)
        return pd.DataFrame(
            {
                "fit_partition_id": self.fit_partition_id,
                "fit_cutoff": self.fit_cutoff,
                "feature": list(self.feature_names),
                "beta": self.beta,
                "standard_error": self.standard_errors,
                "wald_z": self.wald_z,
                "wald_p": self.wald_p,
                "hazard_ratio": hazard_ratio,
                "hr_ci_lower": lower,
                "hr_ci_upper": upper,
                "ph_time_correlation": [
                    self.ph_correlations.get(name, math.nan) for name in self.feature_names
                ],
                "ph_p_value": [
                    self.ph_pvalues.get(name, math.nan) for name in self.feature_names
                ],
                "interpretation": "hazard_ratio_information_only_not_days",
            }
        )

    def summary(self) -> dict[str, object]:
        return {
            "fit_partition_id": self.fit_partition_id,
            "fit_cutoff": (
                None if self.fit_cutoff is None else self.fit_cutoff.date().isoformat()
            ),
            "method": COX_METHOD,
            "penalty": self.penalty,
            "n_observations": self.n_observations,
            "n_events": self.n_events,
            "n_censored": self.n_censored,
            "n_features": len(self.design.feature_names),
            "converged": self.converged,
            "n_iterations": self.n_iterations,
            "log_likelihood": self.log_likelihood,
            "gradient_norm": self.gradient_norm,
            "condition_number": self.condition_number,
            "max_abs_feature_correlation": self.max_abs_feature_correlation,
            "max_correlation_pair": list(self.max_correlation_pair),
            "n_high_correlations": self.n_high_correlations,
            "n_baseline_times": int(len(self.baseline_times)),
            "max_baseline_time": (
                None if len(self.baseline_times) == 0 else float(self.baseline_times[-1])
            ),
            "ph_flagged_features": list(self.ph_flagged_features),
            "n_ph_flagged": len(self.ph_flagged_features),
            "ph_min_p_value": (
                min(
                    value
                    for value in self.ph_pvalues.values()
                    if value is not None and math.isfinite(value)
                )
                if any(
                    value is not None and math.isfinite(value)
                    for value in self.ph_pvalues.values()
                )
                else None
            ),
            "stability_status": self.stability.get("status"),
            "stability_max_abs_relative_change": self.stability.get(
                "max_abs_relative_change"
            ),
            "stability_sign_agreement": self.stability.get("sign_agreement"),
            "stability_n_identifiable_features": self.stability.get(
                "n_identifiable_features"
            ),
            "stability_n_excluded_non_identifiable": self.stability.get(
                "n_excluded_non_identifiable"
            ),
            "influential_max_abs_standardized_dfbeta": self.influential_max_abs,
            "influential_count_above_1": self.influential_count,
        }

    def predict_eta(self, frame: pd.DataFrame) -> np.ndarray:
        return np.clip(self.design.transform(frame) @ self.beta, -50.0, 50.0)

    def predict_quantiles(
        self,
        frame: pd.DataFrame,
        *,
        quantiles: Iterable[float] = T7_QUANTILES,
        invoice_date_column: str = "invoice_date",
    ) -> pd.DataFrame:
        levels = _clean_quantiles(tuple(sorted(set(T7_QUANTILES) | set(quantiles))))
        work = frame.copy()
        if invoice_date_column not in work.columns:
            raise ValueError(
                f"predict_cox_quantiles: colonne absente {invoice_date_column!r}"
            )
        invoice_dates = pd.to_datetime(work[invoice_date_column], errors="coerce")
        if self.baseline_times.size == 0:
            survival = np.empty((len(work), 0), dtype="float64")
        else:
            eta = self.predict_eta(work)
            baseline_survival = np.exp(-self.baseline_cumulative_hazard)
            survival = cox_survival_from_base(
                baseline_survival,
                eta,
            )
        status_base = (
            QUANTILE_ESTIMATED
            if self.converged and self.baseline_times.size > 0
            else (
                "MODEL_NOT_CONVERGED"
                if not self.converged
                else QUANTILE_NO_EVENTS
            )
        )
        record: dict[str, object] = {}
        for level in levels:
            label = quantile_label(level)
            if survival.shape[1] == 0:
                values = np.full(len(work), np.nan)
                status = status_base
                reason = status_base
            else:
                quantile_values = [
                    cox_quantile_days(self.baseline_times, row, level) for row in survival
                ]
                has_value = np.asarray([value is not None for value in quantile_values])
                values = np.asarray(
                    [np.nan if value is None else value for value in quantile_values],
                    dtype="float64",
                )
                status = np.where(has_value, QUANTILE_ESTIMATED, QUANTILE_NOT_REACHED)
                reason = np.where(has_value, QUANTILE_ESTIMATED, QUANTILE_NOT_REACHED)
            record[f"cox_{label}"] = values
            dates = [
                (
                    pd.NaT
                    if pd.isna(value) or pd.isna(invoice_date)
                    else invoice_date + pd.Timedelta(days=int(round(float(value))))
                )
                for value, invoice_date in zip(values, invoice_dates)
            ]
            record[f"cox_{label}_date"] = dates
            record[f"cox_{label}_status"] = status
            record[f"cox_{label}_reason"] = reason
        eta_vector = self.predict_eta(work)
        record[COX_LINEAR_PREDICTOR] = eta_vector
        record["cox_P50_source"] = np.where(
            pd.notna(record["cox_P50"]), COX_SOURCE, "UNAVAILABLE"
        )
        record["cox_P50_method"] = np.where(
            pd.notna(record["cox_P50"]), COX_METHOD, "UNAVAILABLE"
        )
        record["cox_n_features"] = len(self.design.feature_names)
        record["cox_penalty"] = self.penalty
        predictions = pd.DataFrame(record, index=work.index)
        predictions = predictions.loc[:, list(COX_PREDICTION_COLUMNS)]
        return pd.concat([work, predictions], axis=1)

    def reference_quantiles(
        self, *, quantiles: Iterable[float] = T7_QUANTILES
    ) -> pd.DataFrame:
        levels = _clean_quantiles(quantiles)
        baseline_survival = np.exp(-self.baseline_cumulative_hazard)
        rows: list[dict[str, object]] = []
        for level in levels:
            reached = baseline_survival <= (1.0 - level) + 1e-12
            if reached.any():
                value = float(self.baseline_times[int(np.argmax(reached))])
                status = QUANTILE_ESTIMATED
                reason = QUANTILE_ESTIMATED
            else:
                value = None
                status = QUANTILE_NOT_REACHED
                reason = QUANTILE_NOT_REACHED
            rows.append(
                {
                    "fit_partition_id": self.fit_partition_id,
                    "profile": COX_REFERENCE_PROFILE,
                    "quantile": quantile_label(level),
                    "quantile_level": level,
                    "quantile_days": value,
                    "status": status,
                    "reason": reason,
                    "max_support_days": (
                        None
                        if self.baseline_times.size == 0
                        else float(self.baseline_times[-1])
                    ),
                }
            )
        return pd.DataFrame(rows)


def fit_cox_ph(
    train: pd.DataFrame,
    *,
    feature_spec: CoxFeatureSpec | None = None,
    penalty: float = T8_PENALTY,
    max_iter: int = T8_MAX_ITER,
    tolerance: float = T8_TOLERANCE,
    confidence_level: float = T7_CONFIDENCE_LEVEL,
    fit_partition_id: str = "",
    fit_cutoff: pd.Timestamp | None = None,
    ph_alpha: float = 0.05,
) -> CoxPHFit:
    """Ajuste un Cox a risques proportionnels penalise (ridge, Breslow).

    La vraisemblance partielle est maximisee par Newton-Raphson avec recherche
    lineaire. Le coefficient est interprete comme un log hazard ratio : il
    n'est jamais converti directement en jours. Les dates proviennent de la
    courbe de survie de base et des quantiles identifies.
    """
    if penalty < 0:
        raise ValueError("fit_cox_ph: penalty doit etre >= 0")
    if max_iter < 1:
        raise ValueError("fit_cox_ph: max_iter doit etre >= 1")
    if tolerance <= 0:
        raise ValueError("fit_cox_ph: tolerance doit etre > 0")
    if not 0 < confidence_level < 1:
        raise ValueError("fit_cox_ph: confidence_level doit etre entre 0 et 1")
    spec = feature_spec if feature_spec is not None else CoxFeatureSpec()
    x_matrix, duration, event, design = _prepare_cox_training(train, spec)
    n_events = int(event.sum())
    if n_events == 0:
        raise ValueError("fit_cox_ph: aucun evenement observe dans le train")

    core = _fit_cox_core(
        x_matrix,
        duration,
        event,
        penalty=penalty,
        max_iter=max_iter,
        tolerance=tolerance,
    )
    beta = np.asarray(core["beta"], dtype="float64")
    log_likelihood, gradient, information, schoenfeld, schoenfeld_times = _cox_terms(
        beta, x_matrix, duration, event, penalty
    )
    try:
        covariance = np.linalg.inv(information)
    except np.linalg.LinAlgError:
        covariance = np.linalg.pinv(information)
    standard_errors = np.sqrt(np.clip(np.diag(covariance), 0.0, None))
    with np.errstate(divide="ignore", invalid="ignore"):
        wald_z = np.where(standard_errors > 0, beta / standard_errors, np.nan)
    wald_p = 2.0 * scipy_stats.norm.sf(np.abs(wald_z))
    condition_number = float(np.linalg.cond(information))

    with np.errstate(invalid="ignore", divide="ignore"):
        correlations = (
            np.corrcoef(x_matrix, rowvar=False)
            if x_matrix.shape[1] > 1
            else np.ones((1, 1))
        )
    correlations = np.nan_to_num(correlations, nan=0.0, posinf=0.0, neginf=0.0)
    off_diagonal = correlations - np.eye(correlations.shape[0])
    if off_diagonal.size:
        max_abs_correlation = float(np.max(np.abs(off_diagonal)))
        flat_position = int(np.argmax(np.abs(off_diagonal)))
        row_position, column_position = np.unravel_index(
            flat_position, off_diagonal.shape
        )
        max_correlation_pair = (
            design.feature_names[int(row_position)],
            design.feature_names[int(column_position)],
        )
    else:
        max_abs_correlation = 0.0
        max_correlation_pair = ()
    n_high_correlations = int((np.abs(off_diagonal) > 0.90).sum() // 2)

    ph_correlations: dict[str, float] = {}
    ph_pvalues: dict[str, float] = {}
    if schoenfeld.shape[0] >= 3 and schoenfeld.shape[0] == len(schoenfeld_times):
        for position, name in enumerate(design.feature_names):
            column = schoenfeld[:, position]
            if np.std(column) <= 0 or np.std(schoenfeld_times) <= 0:
                ph_correlations[name] = math.nan
                ph_pvalues[name] = math.nan
                continue
            result = scipy_stats.pearsonr(schoenfeld_times, column)
            ph_correlations[name] = float(result.statistic)
            ph_pvalues[name] = float(result.pvalue)
    else:
        for name in design.feature_names:
            ph_correlations[name] = math.nan
            ph_pvalues[name] = math.nan

    finite_pvalues = {
        name: value
        for name, value in ph_pvalues.items()
        if math.isfinite(value) and value is not None
    }
    threshold = ph_alpha / max(len(finite_pvalues), 1)
    ph_flagged = tuple(
        sorted(name for name, value in finite_pvalues.items() if value < threshold)
    )

    if schoenfeld.shape[0] > 0:
        dfbeta = schoenfeld @ covariance
        standardized = dfbeta / np.where(
            standard_errors > 0, standard_errors, 1.0
        )
        influential_max = float(np.max(np.abs(standardized)))
        influential_count = int((np.abs(standardized) > 1.0).any(axis=1).sum())
    else:
        influential_max = math.nan
        influential_count = 0

    stability = _coefficient_stability(
        train,
        design,
        beta,
        penalty=penalty,
        max_iter=max_iter,
        tolerance=tolerance,
    )
    baseline_times, baseline_hazard = _cox_baseline(beta, x_matrix, duration, event)

    return CoxPHFit(
        design=design,
        beta=beta,
        penalty=float(penalty),
        n_observations=int(len(duration)),
        n_events=n_events,
        n_censored=int(len(duration) - n_events),
        log_likelihood=float(log_likelihood),
        n_iterations=int(core["n_iterations"]),
        converged=bool(core["converged"]),
        gradient_norm=float(core["gradient_norm"]),
        condition_number=condition_number,
        max_abs_feature_correlation=max_abs_correlation,
        n_high_correlations=n_high_correlations,
        standard_errors=standard_errors,
        wald_z=wald_z,
        wald_p=wald_p,
        baseline_times=baseline_times,
        baseline_cumulative_hazard=baseline_hazard,
        ph_correlations=ph_correlations,
        ph_pvalues=ph_pvalues,
        ph_flagged_features=ph_flagged,
        stability=stability,
        influential_max_abs=influential_max,
        influential_count=influential_count,
        max_correlation_pair=max_correlation_pair,
        fit_cutoff=fit_cutoff,
        fit_partition_id=fit_partition_id,
        confidence_level=confidence_level,
    )
