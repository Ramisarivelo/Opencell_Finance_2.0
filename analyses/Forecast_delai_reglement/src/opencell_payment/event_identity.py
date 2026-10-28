"""T2 — Identité d'événement Forecast, collisions et invariance de scénario.

Références :
- Spécification, §5.1 (clé candidate), §5.2 (invariance entre scénarios),
  étape T2 « Grain et événements » ;
- Guide OpenCode, sous-tâches D4/D5, E (codes projet) ;
- BR-18 (un événement = une identité canonique), BR-19 (pas de fusion
  approximative), BR-21 (prédiction une fois par événement).

Règles :
- la clé candidate est AUDITÉE, pas déclarée définitive (OD-07) ;
- aucune fusion approximative : les quasi-collisions sont rapportées, jamais
  résolues automatiquement ;
- les lignes incomplètes (champ de clé manquant) reçoivent un statut
  explicite et ne sont pas assignées à un événement « à peu près » ;
- le scénario et les montants ne font jamais partie de la clé.
"""

from __future__ import annotations

import hashlib
import logging
from typing import Iterable

import pandas as pd

from .config import (
    FORECAST_EVENT_KEY_COLUMNS,
    FORECAST_INVARIANCE_COLUMNS,
    FORECAST_NEAR_MISS_KEY_COLUMNS,
    FORECAST_SOURCE,
)

logger = logging.getLogger(__name__)

EVENT_ID_COLUMN = "event_id"
EVENT_KEY_STATUS_OK = "OK"
EVENT_KEY_STATUS_INCOMPLETE = "IDENTITY_INCOMPLETE"
EVENT_KEY_STATUS_MISSING_COLUMN = "COLUMN_MISSING"

COLLISION_TYPE_COMPLETE_DIVERGENCE = "SAME_NEAR_MISS_KEY_DIVERGENT_EVENT_KEY"
COLLISION_TYPE_SCENARIO_ATTRIBUTE = "SCENARIO_ATTRIBUTE_DIVERGENCE"


def _require_columns(frame: pd.DataFrame, columns: Iterable[str], context: str) -> None:
    missing = [c for c in columns if c not in frame.columns]
    if missing:
        raise ValueError(f"{context}: colonnes absentes {sorted(missing)}")


def _cell_text(value: object) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return "<NA>"
    try:
        if pd.isna(value):
            return "<NA>"
    except (TypeError, ValueError):
        pass
    if isinstance(value, str) and value.strip() == "":
        return "<EMPTY>"
    if hasattr(value, "isoformat") and not isinstance(value, str):
        try:
            return value.isoformat()
        except (ValueError, AttributeError):
            pass
    return str(value)


def compute_event_key(frame: pd.DataFrame, key_columns: Iterable[str]) -> pd.Series:
    """Clé textuelle déterministe de l'événement Forecast.

    Les valeurs absentes sont encodées ``<NA>`` ; la clé est hachée en SHA-256
    tronqué (16 hex) pour servir d'``event_id`` stable et reproductible.
    """
    columns = list(key_columns)
    _require_columns(frame, columns, "compute_event_key")
    parts = frame[columns].apply(lambda column: column.map(_cell_text))
    joined = parts.agg("|".join, axis=1)
    return joined.map(lambda text: hashlib.sha256(text.encode("utf-8")).hexdigest()[:16])


def filter_forecast_rows(
    frame: pd.DataFrame,
    source: str = FORECAST_SOURCE,
) -> pd.DataFrame:
    """Sélectionne les lignes ``Source == Forecast`` (périmètre T2, BR-01)."""
    _require_columns(frame, ["Source"], "filter_forecast_rows")
    subset = frame.loc[frame["Source"].eq(source)].copy()
    logger.info("Lignes Forecast sélectionnées: %d (Source=%s)", len(subset), source)
    return subset


def assign_event_identity(
    frame: pd.DataFrame,
    key_columns: Iterable[str] = FORECAST_EVENT_KEY_COLUMNS,
    source: str = FORECAST_SOURCE,
) -> pd.DataFrame:
    """Ajoute ``event_id``, ``event_key_text`` et ``event_key_status``.

    - ``OK`` : tous les champs de clé sont renseignés ;
    - ``IDENTITY_INCOMPLETE`` : au moins un champ de clé est absent (la ligne
      n'est assignée à aucun événement canonique) ;
    - ``COLUMN_MISSING`` : une colonne de clé est absente du schéma (erreur).
    """
    columns = list(key_columns)
    missing_columns = [c for c in columns if c not in frame.columns]
    if missing_columns:
        raise ValueError(f"assign_event_identity: colonnes de clé absentes {missing_columns}")

    subset = filter_forecast_rows(frame, source=source)
    parts = subset[columns].apply(lambda column: column.map(_cell_text))
    incomplete = parts.eq("<NA>").any(axis=1) | parts.eq("<EMPTY>").any(axis=1)
    joined = parts.agg("|".join, axis=1)
    event_id = joined.map(lambda text: hashlib.sha256(text.encode("utf-8")).hexdigest()[:16])

    subset[EVENT_ID_COLUMN] = event_id.astype("string")
    subset["event_key_text"] = joined.astype("string")
    status = pd.Series(EVENT_KEY_STATUS_OK, index=subset.index, dtype="string")
    status[incomplete] = EVENT_KEY_STATUS_INCOMPLETE
    subset["event_key_status"] = status
    # Une ligne incomplète ne reçoit pas d'event_id exploitable.
    subset.loc[incomplete, EVENT_ID_COLUMN] = pd.NA

    n_ok = int((status == EVENT_KEY_STATUS_OK).sum())
    n_incomplete = int((status == EVENT_KEY_STATUS_INCOMPLETE).sum())
    n_events = int(subset.loc[status == EVENT_KEY_STATUS_OK, EVENT_ID_COLUMN].nunique())
    logger.info(
        "Identité Forecast: %d lignes OK -> %d événements, %d incomplètes",
        n_ok,
        n_events,
        n_incomplete,
    )
    return subset


def summarize_events(
    forecast_rows: pd.DataFrame,
    key_columns: Iterable[str] = FORECAST_EVENT_KEY_COLUMNS,
) -> pd.DataFrame:
    """Table événementielles : une ligne par ``event_id`` non incomplet."""
    columns = list(key_columns)
    _require_columns(forecast_rows, [EVENT_ID_COLUMN, *columns], "summarize_events")
    valid = forecast_rows.loc[forecast_rows["event_key_status"] == EVENT_KEY_STATUS_OK]
    if valid.empty:
        return pd.DataFrame(columns=[EVENT_ID_COLUMN, *columns, "n_rows", "n_scenarios", "n_periods"])
    grouped = valid.groupby(EVENT_ID_COLUMN, observed=True)
    records: list[dict[str, object]] = []
    for event_id, group in grouped:
        first = group.iloc[0]
        row: dict[str, object] = {
            EVENT_ID_COLUMN: event_id,
            "n_rows": int(len(group)),
            "n_scenarios": int(group["Scenario"].nunique(dropna=True))
            if "Scenario" in group.columns
            else 0,
            "n_periods": int(group["Period"].nunique(dropna=True))
            if "Period" in group.columns
            else 0,
        }
        for column in columns:
            row[column] = first[column]
        records.append(row)
    summary = pd.DataFrame(records)
    return summary.sort_values(EVENT_ID_COLUMN, kind="mergesort").reset_index(drop=True)


def detect_near_miss_collisions(
    forecast_rows: pd.DataFrame,
    near_miss_columns: Iterable[str] = FORECAST_NEAR_MISS_KEY_COLUMNS,
    event_key_columns: Iterable[str] = FORECAST_EVENT_KEY_COLUMNS,
) -> pd.DataFrame:
    """Détecte les quasi-collisions : même sous-clé, clé d'événement divergente.

    Aucune fusion n'est effectuée (BR-19) : chaque groupe signalé est destiné
    à la revue métier.
    """
    near = list(near_miss_columns)
    full = list(event_key_columns)
    _require_columns(forecast_rows, [EVENT_ID_COLUMN, *near, *full], "detect_near_miss_collisions")
    valid = forecast_rows.loc[forecast_rows["event_key_status"] == EVENT_KEY_STATUS_OK].copy()
    if valid.empty:
        return pd.DataFrame(
            columns=[
                "near_miss_key",
                "n_event_ids",
                "n_rows",
                "event_ids",
                "collision_type",
            ]
        )
    valid["_near_key"] = valid[near].apply(lambda column: column.map(_cell_text)).agg(
        "|".join, axis=1
    )
    grouped = valid.groupby("_near_key", observed=True)
    records: list[dict[str, object]] = []
    for near_key, group in grouped:
        event_ids = sorted(group[EVENT_ID_COLUMN].dropna().unique())
        if len(event_ids) <= 1:
            continue
        # Vérifie que les clés d'événement diffèrent réellement sur au moins un champ.
        distinct_keys = group["event_key_text"].nunique() if "event_key_text" in group else len(
            event_ids
        )
        if distinct_keys <= 1:
            continue
        divergent_fields: list[str] = []
        for column in full:
            if column in near:
                continue
            if group[column].map(_cell_text).nunique() > 1:
                divergent_fields.append(column)
        records.append(
            {
                "near_miss_key": near_key,
                "n_event_ids": len(event_ids),
                "n_rows": int(len(group)),
                "event_ids": ", ".join(event_ids),
                "collision_type": COLLISION_TYPE_COMPLETE_DIVERGENCE,
                "divergent_fields": ", ".join(divergent_fields),
            }
        )
    collisions = pd.DataFrame(records)
    if not collisions.empty:
        collisions = collisions.sort_values(
            ["n_event_ids", "near_miss_key"], ascending=[False, True]
        ).reset_index(drop=True)
    logger.info("Quasi-collisions détectées: %d", len(collisions))
    return collisions


def check_scenario_invariance(
    forecast_rows: pd.DataFrame,
    invariance_columns: Iterable[str] = FORECAST_INVARIANCE_COLUMNS,
) -> pd.DataFrame:
    """Contrôle BR-18 : attributs identiques entre scénarios pour un événement.

    Retourne, par ``event_id`` et colonne contrôlée, le nombre de valeurs
    distinctes. Une valeur > 1 sur un événement présent dans plusieurs
    scénarios est une divergence à investiguer (conservée, jamais corrigée).
    """
    columns = list(invariance_columns)
    _require_columns(
        forecast_rows,
        [EVENT_ID_COLUMN, "Scenario", *columns],
        "check_scenario_invariance",
    )
    valid = forecast_rows.loc[forecast_rows["event_key_status"] == EVENT_KEY_STATUS_OK]
    records: list[dict[str, object]] = []
    grouped = valid.groupby(EVENT_ID_COLUMN, observed=True)
    for event_id, group in grouped:
        n_scenarios = int(group["Scenario"].nunique(dropna=True))
        for column in columns:
            distinct = int(group[column].map(_cell_text).nunique())
            records.append(
                {
                    EVENT_ID_COLUMN: event_id,
                    "column": column,
                    "n_scenarios": n_scenarios,
                    "n_distinct_values": distinct,
                    "invariant": distinct <= 1,
                    "multi_scenario": n_scenarios > 1,
                }
            )
    result = pd.DataFrame(records)
    if not result.empty:
        divergent = result.loc[
            result["multi_scenario"] & ~result["invariant"], EVENT_ID_COLUMN
        ].nunique()
        logger.info("Invariance scénarios: %d événements multi-scénarios en divergence", int(divergent))
    return result


def build_event_row_mapping(
    forecast_rows: pd.DataFrame,
    row_id_column: str = "source_row_position",
) -> pd.DataFrame:
    """Table de correspondance ligne source → événement canonique.

    Chaque ligne Forecast reçoit une entrée, y compris les lignes à identité
    incomplète (``event_id`` vide, statut explicite). Aucune ligne n'est
    perdue ni dupliquée.
    """
    _require_columns(
        forecast_rows,
        [EVENT_ID_COLUMN, "event_key_status", "Scenario"],
        "build_event_row_mapping",
    )
    mapping = forecast_rows[
        [row_id_column, EVENT_ID_COLUMN, "event_key_status", "Scenario", "event_key_text"]
    ].copy()
    mapping = mapping.rename(columns={row_id_column: "source_row_position"})
    mapping["source_row_position"] = mapping["source_row_position"].astype("int64")
    return mapping.reset_index(drop=True)


def forecast_identity_summary(
    forecast_rows: pd.DataFrame,
    events: pd.DataFrame,
    collisions: pd.DataFrame,
    invariance: pd.DataFrame,
) -> pd.DataFrame:
    """Synthèse des contrôles d'identité pour le rapport T2."""
    n_rows = int(len(forecast_rows))
    n_ok = int((forecast_rows["event_key_status"] == EVENT_KEY_STATUS_OK).sum())
    n_incomplete = int(
        (forecast_rows["event_key_status"] == EVENT_KEY_STATUS_INCOMPLETE).sum()
    )
    multi_scenario = 0
    invariant_multi = 0
    if not invariance.empty:
        multi_ids = invariance.loc[invariance["multi_scenario"], EVENT_ID_COLUMN].unique()
        multi_scenario = len(multi_ids)
        bad = invariance.loc[
            invariance["multi_scenario"] & ~invariance["invariant"], EVENT_ID_COLUMN
        ].unique()
        invariant_multi = multi_scenario - len(bad)
    rows = [
        {"metric": "n_forecast_rows", "value": n_rows},
        {"metric": "n_rows_identity_ok", "value": n_ok},
        {"metric": "n_rows_identity_incomplete", "value": n_incomplete},
        {"metric": "n_canonical_events", "value": int(len(events))},
        {"metric": "n_near_miss_collision_groups", "value": int(len(collisions))},
        {"metric": "n_events_multi_scenario", "value": multi_scenario},
        {"metric": "n_events_multi_scenario_invariant", "value": invariant_multi},
    ]
    if not events.empty:
        rows.append(
            {
                "metric": "rows_per_event_median",
                "value": float(events["n_rows"].median()),
            }
        )
    return pd.DataFrame(rows)
