"""T4 — Métriques d'erreur de date, sans traitement des censures.

Références :
- Spécification §9.4 (métriques obligatoires), tableau « Erreur de date » et
  « Biais » ;
- guide OpenCode §I2 (MAE, médiane de l'erreur absolue, biais, proportions à
  ±7/±15/±30 jours).

Règle impérative : une MAE n'est calculée que sur les factures dont la date de
paiement réelle est observable (``event = 1``). Les observations censurées ne
sont jamais scorées comme si leur date était connue.
"""

from __future__ import annotations

import math
from typing import Mapping

import numpy as np
import pandas as pd

DELAY_METRIC_KEYS: tuple[str, ...] = (
    "n",
    "mae_days",
    "medae_days",
    "rmse_days",
    "bias_days",
    "share_within_7_days",
    "share_within_15_days",
    "share_within_30_days",
    "mean_actual_days",
    "mean_predicted_days",
)


def _empty_metrics() -> dict[str, float]:
    metrics: dict[str, float] = {key: math.nan for key in DELAY_METRIC_KEYS}
    metrics["n"] = 0.0
    return metrics


def delay_metrics(
    actual_days: pd.Series,
    predicted_days: pd.Series,
) -> dict[str, float]:
    """Calcule les métriques de délai sur les paires réellement disponibles.

    Les valeurs manquantes sont retirées **par paire** : ``n`` reflète donc le
    support effectivement évalué pour la méthode. Aucune imputation n'est faite.
    """
    actual = pd.to_numeric(pd.Series(actual_days), errors="coerce")
    predicted = pd.to_numeric(pd.Series(predicted_days), errors="coerce")
    paired = pd.DataFrame({"actual": actual, "predicted": predicted}).dropna()
    n = int(len(paired))
    if n == 0:
        return _empty_metrics()

    error = paired["predicted"] - paired["actual"]
    abs_error = error.abs()
    metrics: dict[str, float] = {
        "n": float(n),
        "mae_days": float(abs_error.mean()),
        "medae_days": float(abs_error.median()),
        "rmse_days": float(np.sqrt(np.mean(np.square(error)))),
        "bias_days": float(error.mean()),
        "share_within_7_days": float((abs_error <= 7).mean()),
        "share_within_15_days": float((abs_error <= 15).mean()),
        "share_within_30_days": float((abs_error <= 30).mean()),
        "mean_actual_days": float(paired["actual"].mean()),
        "mean_predicted_days": float(paired["predicted"].mean()),
    }
    return metrics


def paired_delay_metrics(
    frame: pd.DataFrame,
    actual_column: str,
    prediction_columns: Mapping[str, str],
) -> pd.DataFrame:
    """Métriques sur le sous-ensemble commun où toutes les méthodes prédisent.

    La comparaison appariée garantit que les méthodes sont jugées sur les mêmes
    factures (Spécification §9.5), au prix d'une réduction du support qui doit
    être rapportée.
    """
    columns = list(prediction_columns.values())
    missing = [c for c in [actual_column, *columns] if c not in frame.columns]
    if missing:
        raise ValueError(f"paired_delay_metrics: colonnes absentes {sorted(missing)}")

    stage = frame[[actual_column, *columns]].apply(pd.to_numeric, errors="coerce")
    stage = stage.dropna()
    rows: list[dict[str, object]] = []
    for label, column in prediction_columns.items():
        metrics = delay_metrics(stage[actual_column], stage[column])
        metrics["method"] = label
        metrics["population"] = "paired_common_support"
        rows.append(metrics)
    return pd.DataFrame(rows)


def relative_mae_gain(
    actual_days: pd.Series,
    candidate_days: pd.Series,
    reference_days: pd.Series,
) -> dict[str, float]:
    """Gain relatif de MAE d'une méthode vs une référence, à support apparié.

    ``gain = (MAE_reference - MAE_candidat) / MAE_reference``. Un gain positif
    signifie que le candidat fait moins d'erreur. Aucune conclusion de
    supériorité n'est tirée sans intervalle de confiance (T11).
    """
    actual = pd.to_numeric(pd.Series(actual_days), errors="coerce")
    candidate = pd.to_numeric(pd.Series(candidate_days), errors="coerce")
    reference = pd.to_numeric(pd.Series(reference_days), errors="coerce")
    paired = pd.DataFrame(
        {"actual": actual, "candidate": candidate, "reference": reference}
    ).dropna()
    if paired.empty:
        return {"n": 0.0, "mae_candidate": math.nan, "mae_reference": math.nan, "gain": math.nan}
    mae_candidate = float((paired["candidate"] - paired["actual"]).abs().mean())
    mae_reference = float((paired["reference"] - paired["actual"]).abs().mean())
    gain = (
        (mae_reference - mae_candidate) / mae_reference
        if mae_reference > 0
        else math.nan
    )
    return {
        "n": float(len(paired)),
        "mae_candidate": mae_candidate,
        "mae_reference": mae_reference,
        "gain": float(gain),
    }
