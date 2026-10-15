from datetime import date

import pandas as pd

from opencell.billing.mrr_input.billing_adapter import build_billing_reader
from opencell.billing.scenarios import scenario_for


def _grid():
    return pd.DataFrame([
        {"Client": "Client A", "Projet (code)": "PRJ", "Produit": "Support",
         "Fréquence": "Monthly", "Mois": date(2026, 1, 1), "MRR (€)": 100},
        {"Client": "Client A", "Projet (code)": "PRJ", "Produit": "Support",
         "Fréquence": "Monthly", "Mois": date(2026, 2, 1), "MRR (€)": 120},
    ])


def test_adapter_reconstructs_aligned_blocks_and_metadata():
    reader = build_billing_reader({"BC": _grid(), "MC": _grid()}, version_id="v1", closing="2026-01")
    assert reader["metadata"]["format"] == "manual_sections"
    assert reader["metadata"]["source_version_id"] == "v1"
    assert reader["metadata"]["closing_month"] == "2026-01-01"
    assert set(reader["data"]["scenario"]) == {"BC", "MC"}
    assert set(reader["data"]["source_block"]) == {"Opening", "Churn", "Downsell", "Upsell", "New", "Closing"}
    closing = reader["data"].query("scenario == 'BC' and source_block == 'Closing'")
    assert sorted(closing["amount"].tolist()) == [100.0, 120.0]
    upsell = reader["data"].query("scenario == 'BC' and source_block == 'Upsell'")
    assert sorted(upsell["amount"].tolist()) == [0.0, 20.0]
    assert reader["data"]["revenue_category"].eq("Licensing").all()


def test_adapter_rejects_invalid_mrr_before_transfer():
    frame = _grid()
    frame.loc[1, "Fréquence"] = "Mensuel"
    try:
        build_billing_reader({"BC": frame, "MC": _grid()})
    except ValueError as exc:
        assert "contrôles MRR" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("Un MRR invalide doit bloquer le transfert")


def test_scenario_aliases_keep_legacy_and_current_labels_compatible():
    assert scenario_for("Board - Forecast") == "BC"
    assert scenario_for("Sales - Funnel") == "MC"
    assert scenario_for("SF") == "MC"
    assert scenario_for("Base case") == "BC"
    assert scenario_for("Mid case") == "MC"
