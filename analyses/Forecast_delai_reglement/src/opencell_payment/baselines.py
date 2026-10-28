"""T4 — Baselines de délai de règlement, ajustées uniquement sur le passé.

Références :
- Spécification §8.1 (références de comparaison) et tableau des méthodes
  B0/B1/B2 ;
- guide OpenCode §I (baselines avant modèles, historique client « as of ») ;
- BR-07 (pas de plafond arbitraire), BR-25 (pas de gain = pas de remplacement).

Méthodes :
- ``B0_THEORETICAL_DATE`` : date théorique source ``Date payment expected``,
  comparateur seulement (OPEN_DECISION OD-02) ;
- ``B1_GLOBAL_MEDIAN`` : médiane globale des délais observés à l'origine ;
- ``B2_CATEGORY_MEDIAN`` : médiane par catégorie de revenu, repli global ;
- ``B3_CLIENT_MEDIAN`` : médiane client, repli catégorie puis global.

Aucune méthode de survie n'est implémentée ici (T7/T8). Les médianes
n'utilisent que les paiements dont la date est observée **au plus tard à
l'origine d'entraînement** ; les censures du train ne sont pas traitées comme
des paiements observés.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable, Mapping

import pandas as pd

from .metrics import DELAY_METRIC_KEYS, delay_metrics, relative_mae_gain

BASELINE_B0 = "B0_THEORETICAL_DATE"
BASELINE_B1 = "B1_GLOBAL_MEDIAN"
BASELINE_B2 = "B2_CATEGORY_MEDIAN"
BASELINE_B3 = "B3_CLIENT_MEDIAN"

BASELINE_METHODS: tuple[str, ...] = (BASELINE_B0, BASELINE_B1, BASELINE_B2, BASELINE_B3)
MEDIAN_BASELINES: tuple[str, ...] = (BASELINE_B1, BASELINE_B2, BASELINE_B3)

FALLBACK_CLIENT = "CLIENT"
FALLBACK_CATEGORY = "CATEGORY"
FALLBACK_GLOBAL = "GLOBAL"
FALLBACK_NONE = "NONE"

BASELINE_COLUMNS: dict[str, str] = {
    BASELINE_B0: "B0_delay",
    BASELINE_B1: "B1_delay",
    BASELINE_B2: "B2_delay",
    BASELINE_B3: "B3_delay",
}

CLIENT_COLUMN = "client_id"
CATEGORY_COLUMN = "revenue_category"


def _require_columns(frame: pd.DataFrame, columns: Iterable[str], context: str) -> None:
    missing = [c for c in columns if c not in frame.columns]
    if missing:
        raise ValueError(f"{context}: colonnes absentes {sorted(missing)}")


def _normalized_text(series: pd.Series) -> pd.Series:
    text = series.astype("string").str.strip()
    text = text.mask(text.eq(""))
    return text


def _observed_payments(train: pd.DataFrame) -> pd.DataFrame:
    """Paiements réellement observés, seuls autorisés à estimer une médiane."""
    _require_columns(train, {"event", "duration_days"}, "fit_median_baselines")
    event = pd.to_numeric(train["event"], errors="coerce")
    duration = pd.to_numeric(train["duration_days"], errors="coerce")
    observed = train.loc[event.eq(1) & duration.notna()].copy()
    observed["duration_days"] = duration.loc[observed.index]
    negative = observed["duration_days"].lt(0)
    if bool(negative.any()):
        raise ValueError(
            "fit_median_baselines: durée négative dans les paiements observés "
            f"({int(negative.sum())})"
        )
    return observed


@dataclass(frozen=True)
class MedianBaselineModel:
    """Statistiques de médiane figées à une origine d'entraînement."""

    global_median: float
    category_medians: Mapping[str, float]
    client_medians: Mapping[str, float]
    category_counts: Mapping[str, int]
    client_counts: Mapping[str, int]
    min_client_history: int
    min_category_history: int
    n_train_observed: int
    fitted_cutoff: pd.Timestamp | None = None

    def to_dict(self) -> dict[str, object]:
        return {
            "global_median": self.global_median,
            "category_medians": dict(self.category_medians),
            "client_medians": dict(self.client_medians),
            "category_counts": dict(self.category_counts),
            "client_counts": dict(self.client_counts),
            "min_client_history": self.min_client_history,
            "min_category_history": self.min_category_history,
            "n_train_observed": self.n_train_observed,
            "fitted_cutoff": (
                None if self.fitted_cutoff is None else self.fitted_cutoff.date().isoformat()
            ),
        }


def fit_median_baselines(
    train: pd.DataFrame,
    *,
    min_client_history: int = 5,
    min_category_history: int = 10,
    fitted_cutoff: pd.Timestamp | None = None,
) -> MedianBaselineModel:
    """Ajuste B1/B2/B3 sur les seuls paiements observés du train.

    Un groupe (client ou catégorie) dont l'effectif observé est inférieur au
    seuil n'obtient pas de médiane propre : la prédiction retombera au niveau
    supérieur, de façon traçable.
    """
    _require_columns(train, {CLIENT_COLUMN, CATEGORY_COLUMN}, "fit_median_baselines")
    if min_client_history < 1 or min_category_history < 1:
        raise ValueError("les seuils d'historique doivent être >= 1")

    observed = _observed_payments(train)
    if observed.empty:
        raise ValueError("fit_median_baselines: aucun paiement observé dans le train")

    global_median = float(observed["duration_days"].median())

    category_counts_series = observed.groupby(
        observed[CATEGORY_COLUMN].astype("string"), dropna=False, observed=True
    ).size()
    category_medians_series = observed.groupby(
        observed[CATEGORY_COLUMN].astype("string"), dropna=False, observed=True
    )["duration_days"].median()
    client_counts_series = observed.groupby(
        observed[CLIENT_COLUMN].astype("string"), dropna=False, observed=True
    ).size()
    client_medians_series = observed.groupby(
        observed[CLIENT_COLUMN].astype("string"), dropna=False, observed=True
    )["duration_days"].median()

    category_counts = {
        str(key): int(value)
        for key, value in category_counts_series.items()
        if key is not None and not pd.isna(key)
    }
    category_medians = {
        str(key): float(value)
        for key, value in category_medians_series.items()
        if key is not None
        and not pd.isna(key)
        and category_counts.get(str(key), 0) >= min_category_history
    }
    client_counts = {
        str(key): int(value)
        for key, value in client_counts_series.items()
        if key is not None and not pd.isna(key)
    }
    client_medians = {
        str(key): float(value)
        for key, value in client_medians_series.items()
        if key is not None
        and not pd.isna(key)
        and client_counts.get(str(key), 0) >= min_client_history
    }

    return MedianBaselineModel(
        global_median=global_median,
        category_medians=category_medians,
        client_medians=client_medians,
        category_counts=category_counts,
        client_counts=client_counts,
        min_client_history=min_client_history,
        min_category_history=min_category_history,
        n_train_observed=int(len(observed)),
        fitted_cutoff=fitted_cutoff,
    )


def predict_theoretical_delay(frame: pd.DataFrame) -> pd.Series:
    """Délai implicite de la date théorique source (peut être négatif)."""
    _require_columns(
        frame, {"invoice_date", "date_payment_expected"}, "predict_theoretical_delay"
    )
    invoice_date = pd.to_datetime(frame["invoice_date"], errors="coerce")
    expected = pd.to_datetime(frame["date_payment_expected"], errors="coerce")
    return (expected - invoice_date).dt.days.astype("Float64")


def predict_median_delay(
    frame: pd.DataFrame,
    model: MedianBaselineModel,
    method: str,
) -> tuple[pd.Series, pd.Series]:
    """Prédit un délai médian et le niveau de repli utilisé.

    Retourne ``(delay_days, fallback_level)``. Aucune valeur n'est imputée pour
    un client/catégorie absent : le repli est explicite.
    """
    if method not in MEDIAN_BASELINES:
        raise ValueError(f"méthode médiane inconnue: {method!r}")
    _require_columns(frame, {CLIENT_COLUMN, CATEGORY_COLUMN}, "predict_median_delay")
    index = frame.index
    delays = pd.Series(math.nan, index=index, dtype="float64")
    levels = pd.Series(FALLBACK_NONE, index=index, dtype="object")

    if method == BASELINE_B1:
        delays[:] = model.global_median
        levels[:] = FALLBACK_GLOBAL
        return delays, levels

    categories = _normalized_text(frame[CATEGORY_COLUMN])
    category_pred = categories.map(model.category_medians)
    category_pred = pd.to_numeric(category_pred, errors="coerce")
    has_category = category_pred.notna()

    if method == BASELINE_B2:
        delays.loc[has_category] = category_pred.loc[has_category]
        levels.loc[has_category] = FALLBACK_CATEGORY
        delays.loc[~has_category] = model.global_median
        levels.loc[~has_category] = FALLBACK_GLOBAL
        return delays, levels

    clients = _normalized_text(frame[CLIENT_COLUMN])
    client_pred = pd.to_numeric(clients.map(model.client_medians), errors="coerce")
    has_client = client_pred.notna()
    delays.loc[has_client] = client_pred.loc[has_client]
    levels.loc[has_client] = FALLBACK_CLIENT

    needs_category = ~has_client & has_category
    delays.loc[needs_category] = category_pred.loc[needs_category]
    levels.loc[needs_category] = FALLBACK_CATEGORY

    needs_global = ~has_client & ~has_category
    delays.loc[needs_global] = model.global_median
    levels.loc[needs_global] = FALLBACK_GLOBAL
    return delays, levels


def build_baseline_predictions(
    test: pd.DataFrame,
    model: MedianBaselineModel,
) -> pd.DataFrame:
    """Assemble les prédictions des quatre baselines sur les mêmes lignes test.

    Les lignes censurées restent présentes (pour la couverture opérationnelle)
    mais ``actual_delay`` y est nul : elles ne participent pas aux métriques de
    date.
    """
    _require_columns(
        test,
        {"invoice_date", "event", "duration_days"},
        "build_baseline_predictions",
    )
    predictions = test.copy()
    invoice_date = pd.to_datetime(predictions["invoice_date"], errors="coerce")
    predictions["invoice_date"] = invoice_date
    event = pd.to_numeric(predictions["event"], errors="coerce")
    duration = pd.to_numeric(predictions["duration_days"], errors="coerce")
    predictions["actual_delay"] = duration.where(event.eq(1))
    predictions["actual_payment_date"] = invoice_date + pd.to_timedelta(
        predictions["actual_delay"], unit="D"
    )

    predictions[BASELINE_COLUMNS[BASELINE_B0]] = predict_theoretical_delay(predictions)
    for method in MEDIAN_BASELINES:
        delay, level = predict_median_delay(predictions, model, method)
        predictions[BASELINE_COLUMNS[method]] = delay
        if method == BASELINE_B3:
            predictions[f"{method}_fallback"] = level

    for method, column in BASELINE_COLUMNS.items():
        predictions[f"{method}_date"] = invoice_date + pd.to_timedelta(
            predictions[column], unit="D"
        )
    return predictions


def _coverage(predictions: pd.DataFrame, column: str) -> tuple[float, int]:
    forecastable = pd.to_numeric(predictions[column], errors="coerce")
    observed = pd.to_numeric(predictions["event"], errors="coerce").eq(1)
    n_observed = int(observed.sum())
    if n_observed == 0:
        return math.nan, 0
    available_observed = int((forecastable.notna() & observed).sum())
    return available_observed / n_observed, available_observed


def baseline_scores(
    predictions: pd.DataFrame,
    reference: str = BASELINE_B1,
    population: str = "all_test_observed",
) -> pd.DataFrame:
    """Métriques et couverture par baseline sur les paiements observés du test."""
    _require_columns(predictions, {"event", "actual_delay"}, "baseline_scores")
    if reference not in BASELINE_COLUMNS:
        raise ValueError(f"référence inconnue: {reference!r}")

    actual = pd.to_numeric(predictions["actual_delay"], errors="coerce")
    rows: list[dict[str, object]] = []
    for method, column in BASELINE_COLUMNS.items():
        predicted = pd.to_numeric(predictions[column], errors="coerce")
        metrics = delay_metrics(actual, predicted)
        coverage_observed, n_available = _coverage(predictions, column)
        gain = relative_mae_gain(
            actual, predicted, pd.to_numeric(predictions[BASELINE_COLUMNS[reference]], errors="coerce")
        )
        row: dict[str, object] = {
            "method": method,
            "population": population,
            "n_evaluated": int(metrics["n"]),
            "n_available_observed": n_available,
            "coverage_observed": coverage_observed,
            "coverage_all": float(predicted.notna().mean()),
            "n_negative_delay": int(predicted.lt(0).sum()),
            "mae_gain_vs_B1": gain["gain"],
            "n_gain_paired": int(gain["n"]),
        }
        for key in DELAY_METRIC_KEYS:
            row[key] = metrics[key]
        rows.append(row)
    return pd.DataFrame(rows)


def paired_baseline_scores(
    predictions: pd.DataFrame,
    methods: Iterable[str] = BASELINE_METHODS,
    population: str = "paired_common_support",
) -> pd.DataFrame:
    """Scores appariés sur les lignes où toutes les méthodes demandées prédisent."""
    selected = list(methods)
    columns = [BASELINE_COLUMNS[m] for m in selected]
    _require_columns(predictions, {"actual_delay", *columns}, "paired_baseline_scores")
    stage = predictions[["actual_delay", *columns]].apply(pd.to_numeric, errors="coerce")
    stage = stage.dropna()
    rows: list[dict[str, object]] = []
    for method, column in zip(selected, columns):
        metrics = delay_metrics(stage["actual_delay"], stage[column])
        row = {"method": method, "population": population, "n_evaluated": int(metrics["n"])}
        for key in DELAY_METRIC_KEYS:
            row[key] = metrics[key]
        rows.append(row)
    return pd.DataFrame(rows)


def baseline_scores_by_segment(
    predictions: pd.DataFrame,
    segment_column: str,
    methods: Iterable[str] = BASELINE_METHODS,
    min_observed: int = 10,
) -> pd.DataFrame:
    """Scores par segment (ex. catégorie) sans masquer les petits effectifs."""
    _require_columns(predictions, {segment_column, "actual_delay"}, "baseline_scores_by_segment")
    segments = _normalized_text(predictions[segment_column]).fillna("MISSING")
    rows: list[dict[str, object]] = []
    for segment_value in sorted(segments.unique()):
        mask = segments.eq(segment_value)
        subset = predictions.loc[mask]
        observed = pd.to_numeric(subset["actual_delay"], errors="coerce").notna()
        n_observed = int(observed.sum())
        for method in methods:
            column = BASELINE_COLUMNS[method]
            metrics = delay_metrics(
                pd.to_numeric(subset["actual_delay"], errors="coerce"),
                pd.to_numeric(subset[column], errors="coerce"),
            )
            row = {
                "segment": segment_value,
                "method": method,
                "n_rows": int(len(subset)),
                "n_observed": n_observed,
                "reliable": bool(n_observed >= min_observed),
            }
            for key in DELAY_METRIC_KEYS:
                row[key] = metrics[key]
            rows.append(row)
    return pd.DataFrame(rows)


def fallback_level_counts(predictions: pd.DataFrame) -> pd.DataFrame:
    """Répartition des niveaux de repli de B3 (client/catégorie/global)."""
    column = f"{BASELINE_B3}_fallback"
    _require_columns(predictions, {column}, "fallback_level_counts")
    counts = predictions[column].astype("string").fillna(FALLBACK_NONE).value_counts()
    total = float(len(predictions))
    rows = [
        {"fallback_level": str(level), "n": int(count), "share": float(count) / total if total else math.nan}
        for level, count in counts.items()
    ]
    result = pd.DataFrame(rows, columns=["fallback_level", "n", "share"])
    return result.sort_values("n", ascending=False, kind="mergesort").reset_index(drop=True)


def client_threshold_sensitivity(
    train: pd.DataFrame,
    test: pd.DataFrame,
    thresholds: Iterable[int],
    *,
    min_category_history: int = 10,
    fitted_cutoff: pd.Timestamp | None = None,
) -> pd.DataFrame:
    """Sensibilité de B3 au seuil d'historique client (aucune sélection ici)."""
    rows: list[dict[str, object]] = []
    for threshold in thresholds:
        model = fit_median_baselines(
            train,
            min_client_history=int(threshold),
            min_category_history=min_category_history,
            fitted_cutoff=fitted_cutoff,
        )
        predictions = build_baseline_predictions(test, model)
        scores = baseline_scores(predictions, population="all_test_observed")
        b3 = scores[scores["method"] == BASELINE_B3].iloc[0]
        fallback = fallback_level_counts(predictions)
        level_counts = dict(zip(fallback["fallback_level"], fallback["n"]))
        row: dict[str, object] = {
            "min_client_history": int(threshold),
            "n_train_observed": model.n_train_observed,
            "n_clients_eligible": len(model.client_medians),
        }
        for key in DELAY_METRIC_KEYS:
            row[key] = b3[key]
        row["coverage_observed"] = b3["coverage_observed"]
        for level in (FALLBACK_CLIENT, FALLBACK_CATEGORY, FALLBACK_GLOBAL, FALLBACK_NONE):
            row[f"n_{level.lower()}"] = int(level_counts.get(level, 0))
        rows.append(row)
    return pd.DataFrame(rows)
