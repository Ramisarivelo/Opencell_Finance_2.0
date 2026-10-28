"""Tests de l'identité d'événement Forecast (T2, BR-18/19/21)."""

from __future__ import annotations

from datetime import datetime

import pandas as pd
import pytest

from opencell_payment.event_identity import (
    EVENT_KEY_STATUS_INCOMPLETE,
    EVENT_KEY_STATUS_OK,
    assign_event_identity,
    build_event_row_mapping,
    check_scenario_invariance,
    detect_near_miss_collisions,
    filter_forecast_rows,
    forecast_identity_summary,
    summarize_events,
)

FORECAST_COLUMNS = [
    "Source",
    "TransType",
    "Invoice ID",
    "Scenario",
    "Period",
    "Invoice date",
    "Date paid",
    "Date payment expected",
    "Period start date",
    "Period end date",
    "Billable customer",
    "End customer",
    "Short code",
    "Long code",
    "Project",
    "Revenue category",
    "Revenue sub-category",
    "Base Amount Ex VAT",
]


def _fc_row(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "Source": "Forecast",
        "TransType": "Forecast",
        "Invoice ID": "01/12/2026",
        "Scenario": "Sales - Funnel",
        "Period": "2026-12-31",
        "Invoice date": datetime(2026, 12, 1),
        "Date paid": None,
        "Date payment expected": datetime(2027, 1, 15),
        "Period start date": datetime(2026, 12, 1),
        "Period end date": datetime(2026, 12, 31),
        "Billable customer": "Alpiq",
        "End customer": "Alpiq",
        "Short code": "SUALQ",
        "Long code": "SUALQ-FR-B2C",
        "Project": "Retail B2C",
        "Revenue category": "License",
        "Revenue sub-category": "License Enterprise SaaS",
        "Base Amount Ex VAT": 6800.0,
    }
    base.update(overrides)
    return base


def build_forecast_frame() -> pd.DataFrame:
    rows = [
        # Événement E1 présent dans les deux scénarios, 2 périodes chacun
        _fc_row(**{"Scenario": "Sales - Funnel", "Period": "2026-12-31"}),
        _fc_row(**{"Scenario": "Sales - Funnel", "Period": "2027-01-31"}),
        _fc_row(**{"Scenario": "Board - Forecast", "Period": "2026-12-31"}),
        _fc_row(**{"Scenario": "Board - Forecast", "Period": "2027-01-31"}),
        # Événement E1b : même near-miss key (client + long code + Invoice date)
        # mais Period end date divergente -> quasi-collision (BR-19, pas de fusion)
        _fc_row(
            **{
                "Period": "2026-12-31",
                "Period end date": datetime(2027, 1, 31),
            }
        ),
        # Événement E2 : autre mois, présent dans les deux scénarios
        _fc_row(
            **{
                "Invoice date": datetime(2027, 1, 1),
                "Period start date": datetime(2027, 1, 1),
                "Period end date": datetime(2027, 1, 31),
                "Period": "2027-01-31",
                "Date payment expected": datetime(2027, 2, 15),
            }
        ),
        _fc_row(
            **{
                "Scenario": "Board - Forecast",
                "Invoice date": datetime(2027, 1, 1),
                "Period start date": datetime(2027, 1, 1),
                "Period end date": datetime(2027, 1, 31),
                "Period": "2027-01-31",
                "Date payment expected": datetime(2027, 2, 15),
            }
        ),
        # Événement E3 : identité incomplète (Long code manquant)
        _fc_row(
            **{
                "Long code": None,
                "Invoice date": datetime(2027, 3, 1),
                "Period start date": datetime(2027, 3, 1),
                "Period end date": datetime(2027, 3, 31),
            }
        ),
        # Hors périmètre
        _fc_row(**{"Source": "Legacy", "TransType": "Invoice", "Invoice ID": "LEG-1"}),
    ]
    return pd.DataFrame(rows, columns=FORECAST_COLUMNS)


def test_filter_forecast_rows_excludes_historical() -> None:
    frame = build_forecast_frame()
    subset = filter_forecast_rows(frame)
    assert len(frame) == 9
    assert len(subset) == 8
    assert set(subset["Source"]) == {"Forecast"}


def test_same_event_across_scenarios_shares_event_id() -> None:
    rows = assign_event_identity(build_forecast_frame())
    ok = rows.loc[rows["event_key_status"] == EVENT_KEY_STATUS_OK]
    e1 = ok.loc[
        (ok["Invoice date"] == datetime(2026, 12, 1))
        & (ok["Period end date"] == datetime(2026, 12, 31))
    ]
    assert e1["event_id"].nunique() == 1
    assert set(e1["Scenario"]) == {"Sales - Funnel", "Board - Forecast"}
    # BR-21 : un seul event_id pour les 4 lignes de l'événement
    assert len(e1) == 4


def test_incomplete_identity_gets_status_and_no_event_id() -> None:
    rows = assign_event_identity(build_forecast_frame())
    incomplete = rows.loc[rows["event_key_status"] == EVENT_KEY_STATUS_INCOMPLETE]
    assert len(incomplete) == 1
    assert bool(pd.isna(incomplete.iloc[0]["event_id"]))
    assert incomplete.iloc[0]["Long code"] is None or pd.isna(incomplete.iloc[0]["Long code"])


def test_summarize_events_one_row_per_event() -> None:
    rows = assign_event_identity(build_forecast_frame())
    events = summarize_events(rows)
    # E1 + E1b + E2 = 3 événements exploitables ; E3 exclu (identité incomplète)
    assert len(events) == 3
    e1 = events.loc[
        (events["Invoice date"] == datetime(2026, 12, 1))
        & (events["Period end date"] == datetime(2026, 12, 31))
    ].iloc[0]
    assert int(e1["n_rows"]) == 4
    assert int(e1["n_scenarios"]) == 2
    assert int(e1["n_periods"]) == 2


def test_near_miss_collision_is_reported_not_merged() -> None:
    rows = assign_event_identity(build_forecast_frame())
    collisions = detect_near_miss_collisions(rows)
    # E1 et E1b partagent near-miss key (Alpiq + SUALQ-FR-B2C + Invoice date)
    # mais divergent sur Period end date -> quasi-collision signalée, pas fusionnée
    assert len(collisions) == 1
    collision = collisions.iloc[0]
    assert int(collision["n_event_ids"]) == 2
    assert "Period end date" in str(collision["divergent_fields"])
    # aucune fusion : les événements restent distincts dans le mapping
    events = summarize_events(rows)
    assert len(events) == 3


def test_scenario_invariance_detects_divergence() -> None:
    frame = build_forecast_frame()
    # brise l'invariance : Date payment expected différente entre scénarios sur E1
    frame.loc[
        (frame["Scenario"] == "Board - Forecast")
        & (frame["Invoice date"] == datetime(2026, 12, 1)),
        "Date payment expected",
    ] = datetime(2027, 3, 1)
    rows = assign_event_identity(frame)
    invariance = check_scenario_invariance(rows)
    bad = invariance.loc[
        (invariance["column"] == "Date payment expected") & ~invariance["invariant"]
    ]
    assert len(bad) == 1
    assert bool(bad.iloc[0]["multi_scenario"])


def test_scenario_invariance_ok_when_consistent() -> None:
    rows = assign_event_identity(build_forecast_frame())
    invariance = check_scenario_invariance(rows)
    assert bool(invariance["invariant"].all())


def test_row_mapping_covers_every_forecast_row_once() -> None:
    frame = build_forecast_frame()
    frame = frame.reset_index(drop=True)
    frame["source_row_position"] = frame.index
    rows = assign_event_identity(frame)
    mapping = build_event_row_mapping(rows)
    assert len(mapping) == 8
    assert mapping["source_row_position"].is_unique
    # la ligne hors périmètre n'apparaît pas
    assert set(mapping["source_row_position"]) == set(range(8))


def test_event_id_is_deterministic() -> None:
    first = assign_event_identity(build_forecast_frame())
    second = assign_event_identity(build_forecast_frame())
    assert first["event_id"].tolist() == second["event_id"].tolist()
    assert first["event_key_text"].tolist() == second["event_key_text"].tolist()
    assert first["event_key_status"].tolist() == second["event_key_status"].tolist()


def test_missing_key_column_raises() -> None:
    frame = build_forecast_frame().drop(columns=["Long code"])
    with pytest.raises(ValueError, match="colonnes de clé absentes"):
        assign_event_identity(frame)


def test_identity_summary_metrics() -> None:
    rows = assign_event_identity(build_forecast_frame())
    events = summarize_events(rows)
    collisions = detect_near_miss_collisions(rows)
    invariance = check_scenario_invariance(rows)
    summary = forecast_identity_summary(rows, events, collisions, invariance)
    metrics = dict(zip(summary["metric"], summary["value"]))
    assert metrics["n_forecast_rows"] == 8
    assert metrics["n_rows_identity_ok"] == 7
    assert metrics["n_rows_identity_incomplete"] == 1
    assert metrics["n_canonical_events"] == 3
    assert metrics["n_near_miss_collision_groups"] == 1
    assert metrics["n_events_multi_scenario"] == 2
    assert metrics["n_events_multi_scenario_invariant"] == 2
