"""T10 - intervalles P10-P90, calibration et couverture.

References :
- Specification etape T10 : intervalles, calibration et couverture empirique ;
- guide J3 : toute metrique publiee doit etre reproductible et evaluee hors test ;
- D-T5-04 : le test final 2026 reste gele.

Principes :
- trois methodes avec intervalles sont evaluees : Kaplan-Meier (T7), Cox (T8)
  et RSF (T9) ;
- la calibration est ajustee uniquement sur les paiements observes du bloc de
  selection ; le bloc calibration 2025 sert a l'evaluation hors echantillon ;
- les residus unilateraux sont traites par quantile conforme fini ;
- les deltas peuvent elargir ou reduire l'intervalle, mais les bornes sont
  bornees par la mediane P50 pour garantir P10 <= P50 <= P90 ;
- les lignes censurees restent dans le jeu de developpement mais sont exclues du
  calcul de couverture, faute d'issue observee.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable, Mapping

import numpy as np
import pandas as pd

INTERVAL_METHODS: tuple[str, ...] = ("KM", "COX", "RSF")


@dataclass(frozen=True)
class IntervalSpec:
    """Colonnes d'intervalle d'une methode et libelle de version."""

    method: str
    lower_column: str
    median_column: str
    upper_column: str
    version_column: str

    def __post_init__(self) -> None:
        if not self.method.strip():
            raise ValueError("IntervalSpec: method est vide")
        for column in (self.lower_column, self.median_column, self.upper_column):
            if not column.strip():
                raise ValueError("IntervalSpec: colonne vide")
        if len({self.lower_column, self.median_column, self.upper_column}) != 3:
            raise ValueError("IntervalSpec: colonnes dupliquees")


INTERVAL_SPECS: dict[str, IntervalSpec] = {
    "KM": IntervalSpec("KM", "km_P10", "km_P50", "km_P90", "km_version"),
    "COX": IntervalSpec("COX", "cox_P10", "cox_P50", "cox_P90", "cox_version"),
    "RSF": IntervalSpec("RSF", "rsf_P10", "rsf_P50", "rsf_P90", "rsf_version"),
}


def get_interval_spec(method: str) -> IntervalSpec:
    try:
        return INTERVAL_SPECS[method]
    except KeyError as exc:
        raise ValueError(f"methode d'intervalle inconnue: {method}") from exc


@dataclass(frozen=True)
class IntervalCalibration:
    """Parametres de calibration unilaterale d'une methode."""

    method: str
    fit_scope: str
    nominal_coverage: float
    n_calibration: int
    delta_low: float
    delta_high: float
    raw_coverage: float
    lower_column: str
    median_column: str
    upper_column: str

    def __post_init__(self) -> None:
        if not self.method.strip() or not self.fit_scope.strip():
            raise ValueError("IntervalCalibration: method/fit_scope vide")
        if not 0 < self.nominal_coverage < 1:
            raise ValueError("IntervalCalibration: nominal_coverage invalide")
        if self.n_calibration < 1:
            raise ValueError("IntervalCalibration: aucune observation de calibration")
        if not math.isfinite(self.delta_low) or not math.isfinite(self.delta_high):
            raise ValueError("IntervalCalibration: delta non fini")
        if not 0 <= self.raw_coverage <= 1:
            raise ValueError("IntervalCalibration: raw_coverage invalide")

    def as_dict(self) -> dict[str, object]:
        return {
            "method": self.method,
            "fit_scope": self.fit_scope,
            "nominal_coverage": self.nominal_coverage,
            "n_calibration": self.n_calibration,
            "delta_low": self.delta_low,
            "delta_high": self.delta_high,
            "raw_coverage": self.raw_coverage,
            "lower_column": self.lower_column,
            "median_column": self.median_column,
            "upper_column": self.upper_column,
        }


def _as_numeric(series: pd.Series) -> pd.Series:
    return pd.to_numeric(series, errors="coerce")


def conformal_quantile(values: Iterable[float], level: float) -> float:
    """Quantile conforme fini pour un intervalle unilaterale.

    Le rang est ceil((n + 1) * level) / n, borne a 1. Le quantile empirique est
    evalue avec ``method="higher"`` afin de rester conservateur.
    """

    if not 0 < level < 1:
        raise ValueError("level doit etre strictement entre 0 et 1")
    array = np.asarray(list(values), dtype=float)
    array = array[np.isfinite(array)]
    if array.size == 0:
        raise ValueError("aucune valeur finie pour le quantile conforme")
    rank = math.ceil((array.size + 1) * level) / array.size
    probability = min(1.0, max(0.0, rank))
    return float(np.quantile(array, probability, method="higher"))


def _calibration_sample(
    frame: pd.DataFrame,
    spec: IntervalSpec,
    duration_column: str = "duration_days",
    event_column: str = "event",
) -> pd.DataFrame:
    required = {
        duration_column,
        event_column,
        spec.lower_column,
        spec.median_column,
        spec.upper_column,
    }
    missing = sorted(required - set(frame.columns))
    if missing:
        raise ValueError(f"colonnes manquantes pour la calibration: {missing}")
    actual = _as_numeric(frame[duration_column])
    event = _as_numeric(frame[event_column])
    lower = _as_numeric(frame[spec.lower_column])
    median = _as_numeric(frame[spec.median_column])
    upper = _as_numeric(frame[spec.upper_column])
    available = (
        event.eq(1)
        & actual.notna()
        & lower.notna()
        & median.notna()
        & upper.notna()
    )
    sample = frame.loc[available, [duration_column, spec.lower_column, spec.median_column, spec.upper_column]].copy()
    sample.columns = ["actual", "lower", "median", "upper"]
    return sample.astype(float)


def fit_interval_calibration(
    frame: pd.DataFrame,
    spec: IntervalSpec,
    *,
    nominal_coverage: float = 0.80,
    min_observations: int = 100,
    fit_scope: str = "selection",
    duration_column: str = "duration_days",
    event_column: str = "event",
) -> IntervalCalibration:
    """Ajuste les deltas unilateraux sur les paiements observes."""

    if not 0 < nominal_coverage < 1:
        raise ValueError("nominal_coverage doit etre strictement entre 0 et 1")
    if min_observations < 1:
        raise ValueError("min_observations doit etre >= 1")
    sample = _calibration_sample(frame, spec, duration_column, event_column)
    if len(sample) < min_observations:
        raise ValueError(
            f"{spec.method}: {len(sample)} observations < minimum {min_observations}"
        )
    alpha = (1.0 - nominal_coverage) / 2.0
    level = 1.0 - alpha
    delta_low = conformal_quantile(sample["lower"] - sample["actual"], level)
    delta_high = conformal_quantile(sample["actual"] - sample["upper"], level)
    raw_covered = (sample["actual"] >= sample["lower"]) & (sample["actual"] <= sample["upper"])
    return IntervalCalibration(
        method=spec.method,
        fit_scope=fit_scope,
        nominal_coverage=float(nominal_coverage),
        n_calibration=int(len(sample)),
        delta_low=float(delta_low),
        delta_high=float(delta_high),
        raw_coverage=float(raw_covered.mean()),
        lower_column=spec.lower_column,
        median_column=spec.median_column,
        upper_column=spec.upper_column,
    )


def apply_interval_calibration(
    frame: pd.DataFrame,
    spec: IntervalSpec,
    calibration: IntervalCalibration,
    *,
    invoice_date_column: str = "invoice_date",
) -> pd.DataFrame:
    """Applique la calibration et ajoute les colonnes de diagnostic.

    Les colonnes retournees sont prefixees par ``cal_``. Les bornes brutes ne
    sont jamais modifiees.
    """

    required = {
        spec.lower_column,
        spec.median_column,
        spec.upper_column,
    }
    missing = sorted(required - set(frame.columns))
    if missing:
        raise ValueError(f"colonnes manquantes pour l'application: {missing}")
    result = frame.copy()
    lower = _as_numeric(frame[spec.lower_column])
    median = _as_numeric(frame[spec.median_column])
    upper = _as_numeric(frame[spec.upper_column])

    lower_cal = lower - calibration.delta_low
    upper_cal = upper + calibration.delta_high
    lower_cal = lower_cal.where(median.isna(), np.minimum(lower_cal, median))
    upper_cal = upper_cal.where(median.isna(), np.maximum(upper_cal, median))
    crossed = lower_cal > upper_cal
    lower_cal = lower_cal.mask(crossed, lower)
    upper_cal = upper_cal.mask(crossed, upper)

    actual = _as_numeric(frame["duration_days"]) if "duration_days" in frame.columns else pd.Series(np.nan, index=frame.index)
    raw_available = lower.notna() & upper.notna() & median.notna()
    cal_available = lower_cal.notna() & upper_cal.notna() & median.notna()

    result["cal_P10"] = lower_cal
    result["cal_P50"] = median
    result["cal_P90"] = upper_cal
    result["raw_width"] = upper - lower
    result["cal_width"] = upper_cal - lower_cal
    result["raw_covered"] = (actual >= lower) & (actual <= upper)
    result["cal_covered"] = (actual >= lower_cal) & (actual <= upper_cal)
    result["raw_lower_miss"] = actual < lower
    result["raw_upper_miss"] = actual > upper
    result["cal_lower_miss"] = actual < lower_cal
    result["cal_upper_miss"] = actual > upper_cal
    result["interval_available"] = raw_available
    result["calibration_available"] = cal_available
    result["delta_low"] = calibration.delta_low
    result["delta_high"] = calibration.delta_high
    result["nominal_coverage"] = calibration.nominal_coverage
    result["method"] = spec.method
    result["calibration_scope"] = calibration.fit_scope

    for target, source in (("cal_P10_date", lower_cal), ("cal_P90_date", upper_cal)):
        if invoice_date_column in frame.columns:
            invoice_date = pd.to_datetime(frame[invoice_date_column], errors="coerce")
            result[target] = invoice_date + pd.to_timedelta(source, unit="D")
        else:
            result[target] = pd.NaT
    return result


def coverage_metrics(
    actual: pd.Series,
    lower: pd.Series,
    upper: pd.Series,
    *,
    nominal_coverage: float = 0.80,
) -> dict[str, float | int]:
    """Calcule couverture, manques unilateraux et largeur sur un intervalle."""

    actual_num = _as_numeric(actual)
    lower_num = _as_numeric(lower)
    upper_num = _as_numeric(upper)
    available = actual_num.notna() & lower_num.notna() & upper_num.notna()
    n = int(available.sum())
    if n == 0:
        return {
            "n_intervals": 0,
            "coverage": math.nan,
            "coverage_gap": math.nan,
            "lower_miss_rate": math.nan,
            "upper_miss_rate": math.nan,
            "width_mean": math.nan,
            "width_median": math.nan,
        }
    a = actual_num[available]
    lo = lower_num[available]
    hi = upper_num[available]
    covered = (a >= lo) & (a <= hi)
    width = hi - lo
    coverage = float(covered.mean())
    return {
        "n_intervals": n,
        "coverage": coverage,
        "coverage_gap": coverage - float(nominal_coverage),
        "lower_miss_rate": float((a < lo).mean()),
        "upper_miss_rate": float((a > hi).mean()),
        "width_mean": float(width.mean()),
        "width_median": float(width.median()),
    }


def history_bucket(series: pd.Series) -> pd.Series:
    """Classe l'historique client observe en quatre niveaux lisibles."""

    values = _as_numeric(series)
    bucket = pd.Series("MISSING", index=series.index, dtype="object")
    bucket = bucket.mask(values.eq(0), "0")
    bucket = bucket.mask(values.between(1, 4, inclusive="both"), "1-4")
    bucket = bucket.mask(values.between(5, 9, inclusive="both"), "5-9")
    bucket = bucket.mask(values.ge(10), "10+")
    return bucket


def horizon_bucket(horizon_days: pd.Series) -> pd.Series:
    """Classe l'horizon entre l'ajustement et la facture."""

    values = _as_numeric(horizon_days)
    bucket = pd.Series("MISSING", index=horizon_days.index, dtype="object")
    bucket = bucket.mask(values.lt(0), "<0")
    bucket = bucket.mask(values.between(0, 30, inclusive="both"), "0-30")
    bucket = bucket.mask(values.between(31, 90, inclusive="both"), "31-90")
    bucket = bucket.mask(values.between(91, 180, inclusive="both"), "91-180")
    bucket = bucket.mask(values.between(181, 365, inclusive="both"), "181-365")
    bucket = bucket.mask(values.gt(365), ">365")
    return bucket


def summarize_intervals(
    frame: pd.DataFrame,
    group_columns: Iterable[str],
    *,
    nominal_coverage: float = 0.80,
) -> pd.DataFrame:
    """Agrege les metriques brutes et calibrees par groupe.

    Les lignes censurees sont comptees separement et exclues de la couverture.
    """

    groups = [column for column in group_columns if column in frame.columns]
    if not groups:
        raise ValueError("aucune colonne de regroupement disponible")
    rows: list[dict[str, object]] = []
    for keys, group in frame.groupby(groups, dropna=False, sort=True):
        if not isinstance(keys, tuple):
            keys = (keys,)
        row = dict(zip(groups, keys))
        event = _as_numeric(group.get("event", pd.Series(np.nan, index=group.index)))
        row["n_rows"] = int(len(group))
        row["n_events"] = int(event.eq(1).sum())
        row["n_censored_excluded"] = int(event.eq(0).sum())
        observed = group.loc[event.eq(1)]
        raw = coverage_metrics(
            observed.get("duration_days", pd.Series(np.nan, index=observed.index)),
            observed.get("P10", pd.Series(np.nan, index=observed.index)),
            observed.get("P90", pd.Series(np.nan, index=observed.index)),
            nominal_coverage=nominal_coverage,
        )
        cal = coverage_metrics(
            observed.get("duration_days", pd.Series(np.nan, index=observed.index)),
            observed.get("cal_P10", pd.Series(np.nan, index=observed.index)),
            observed.get("cal_P90", pd.Series(np.nan, index=observed.index)),
            nominal_coverage=nominal_coverage,
        )
        row["n_intervals"] = raw["n_intervals"]
        row["raw_coverage"] = raw["coverage"]
        row["raw_coverage_gap"] = raw["coverage_gap"]
        row["raw_lower_miss_rate"] = raw["lower_miss_rate"]
        row["raw_upper_miss_rate"] = raw["upper_miss_rate"]
        row["raw_width_mean"] = raw["width_mean"]
        row["raw_width_median"] = raw["width_median"]
        row["cal_coverage"] = cal["coverage"]
        row["cal_coverage_gap"] = cal["coverage_gap"]
        row["cal_lower_miss_rate"] = cal["lower_miss_rate"]
        row["cal_upper_miss_rate"] = cal["upper_miss_rate"]
        row["cal_width_mean"] = cal["width_mean"]
        row["cal_width_median"] = cal["width_median"]
        row["nominal_coverage"] = nominal_coverage
        ticks = pd.to_numeric(group.get("delta_low", pd.Series(np.nan, index=group.index)), errors="coerce")
        row["delta_low"] = float(ticks.iloc[0]) if ticks.notna().any() else math.nan
        ticks = pd.to_numeric(group.get("delta_high", pd.Series(np.nan, index=group.index)), errors="coerce")
        row["delta_high"] = float(ticks.iloc[0]) if ticks.notna().any() else math.nan
        rows.append(row)
    return pd.DataFrame(rows)


def calibration_stability(
    frame: pd.DataFrame,
    spec: IntervalSpec,
    scopes: Mapping[str, pd.Series],
    *,
    nominal_coverage: float = 0.80,
    min_observations: int = 100,
) -> pd.DataFrame:
    """Ajuste la calibration sur plusieurs sous-echantillons de selection."""

    rows: list[dict[str, object]] = []
    for scope, mask in scopes.items():
        subset = frame.loc[mask]
        calibration = fit_interval_calibration(
            subset,
            spec,
            nominal_coverage=nominal_coverage,
            min_observations=min_observations,
            fit_scope=scope,
        )
        row = calibration.as_dict()
        row["n_rows"] = int(len(subset))
        rows.append(row)
    return pd.DataFrame(rows)
