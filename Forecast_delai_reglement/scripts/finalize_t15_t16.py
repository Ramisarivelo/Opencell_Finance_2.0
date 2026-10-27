"""Finalise T15/T16 à partir des trois clôtures rejouées.

Les clôtures 2026-07-31, 2026-08-31 et 2026-09-30 sont des replays as-of sur le
même snapshot Power BI. Elles ne constituent pas des preuves prospectives : la
porte de publication reste fermée et le mode reste OMBRE.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
CLOSURES = DATA / "t15" / "three_closures"
T15 = DATA / "t15"
T16 = DATA / "t16"
REPORTS = DATA / "reports" / "eda"

SIGNATURE_COLUMNS = ("event_id", "Predicted payment date", "Prediction method")


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False, default=str), encoding="utf-8")


def prediction_signature(frame: pd.DataFrame) -> str:
    columns = [c for c in SIGNATURE_COLUMNS if c in frame.columns]
    if len(columns) != len(SIGNATURE_COLUMNS):
        missing = sorted(set(SIGNATURE_COLUMNS) - set(columns))
        raise ValueError(f"Colonnes de signature absentes : {missing}")
    payload = frame.loc[:, columns].astype("string").fillna("").to_csv(index=False).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def main() -> dict:
    summary_path = CLOSURES / "summary.json"
    if not summary_path.exists():
        raise FileNotFoundError(f"Résumé des clôtures introuvable : {summary_path}")
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    closures = summary.get("closures", [])
    if len(closures) != 3:
        raise ValueError(f"Trois clôtures attendues, {len(closures)} trouvées")

    signatures = {}
    invoice_min = None
    invoice_max = None
    for closure in closures:
        closing = closure["closing"]
        path = CLOSURES / closing / "predictions_shadow.csv"
        frame = pd.read_csv(path, low_memory=False)
        signatures[closing] = prediction_signature(frame)
        dates = pd.to_datetime(frame["Invoice date"], errors="coerce")
        current_min = dates.min()
        current_max = dates.max()
        if invoice_min is None or (pd.notna(current_min) and current_min < invoice_min):
            invoice_min = current_min
        if invoice_max is None or (pd.notna(current_max) and current_max > invoice_max):
            invoice_max = current_max

    distinct_sets = len(set(signatures.values()))
    observed = sum(int(c.get("observed_forecast_payments", 0)) for c in closures)
    source_paid_max = closures[0].get("source_paid_max")
    maturity_days = 120
    observation_date = datetime.now(timezone.utc).date()
    mature_closures = [
        c["closing"]
        for c in closures
        if (observation_date - pd.Timestamp(c["closing"]).date()).days >= maturity_days
    ]
    publication_authorized = False

    t15_report = {
        "task": "T15",
        "status": "REPLAY_ONLY_THREE_CLOSURES",
        "register_directory": "data/t15/three_closures",
        "pipeline_outputs": "data/outputs/forecast_pipeline/closures",
        "monthly_closures_replayed": len(closures),
        "prospective_closures_observed": 0,
        "observed_forecast_payments": observed,
        "distinct_prediction_sets": distinct_sets,
        "replays_are_identical": distinct_sets == 1,
        "maturity_days_required": maturity_days,
        "observation_date": str(observation_date),
        "closures_mature_at_observation": len(mature_closures),
        "source_paid_max": source_paid_max,
        "forecast_invoice_date_min": str(invoice_min.date()) if invoice_min is not None and pd.notna(invoice_min) else None,
        "forecast_invoice_date_max": str(invoice_max.date()) if invoice_max is not None and pd.notna(invoice_max) else None,
        "publication_authorized": publication_authorized,
        "reason": (
            "Les trois clôtures sont des replays sur le même snapshot ; "
            "aucune prédiction n'a été gelée avant observation, aucune clôture n'a atteint "
            "120 jours de maturité et aucun paiement Forecast n'est observé après les dates de facture."
        ),
        "next_step": (
            "Geler les prédictions avant la première facture Forecast, puis attendre "
            "une extraction postérieure d'au moins 120 jours pour rapprocher les paiements observés."
        ),
        "closures": closures,
        "prediction_signatures": signatures,
    }
    write_json(T15 / "report.json", t15_report)

    reasons = [
        "T11-T12 rétrospectifs uniquement : aucune validation hors échantillon",
        "T15 : 3 clôtures rejouées sur le même snapshot, 0 clôture prospective mature et 0 paiement Forecast observé",
        "adaptateur ML Cox/RSF non validé en production",
        "validation humaine et arrêté métier non signés",
    ]
    gate = {
        "status": "BLOCKED",
        "publication_authorized": False,
        "mode": "OMBRE",
        "reasons": reasons,
        "evidence": {
            "closures": [c["closing"] for c in closures],
            "monthly_closures_replayed": len(closures),
            "prospective_closures_observed": 0,
            "observed_forecast_payments": observed,
            "distinct_prediction_sets": distinct_sets,
            "replays_are_identical": distinct_sets == 1,
            "maturity_days_required": maturity_days,
            "observation_date": str(observation_date),
            "closures_mature_at_observation": len(mature_closures),
            "source_paid_max": source_paid_max,
            "forecast_invoice_date_min": t15_report["forecast_invoice_date_min"],
            "forecast_invoice_date_max": t15_report["forecast_invoice_date_max"],
        },
        "verification": {
            "t11_t12_retrospective_only": {
                "resolved": False,
                "evidence": "T11=VALIDATED_DEVELOPMENT_ONLY ; T12=FROZEN_SHADOW_SELECTOR (selection_scope=development_only, test_used=false)",
            },
            "t15_no_prospective_closure": {
                "resolved": False,
                "evidence": (
                    f"{len(closures)} replays identiques, 0 clôture prospective, "
                    "0 paiement Forecast observé, 0 clôture mature à 120 jours"
                ),
            },
            "cox_rsf_not_validated_production": {
                "resolved": False,
                "evidence": "Cox=TESTED_NOT_VALIDATED_PRODUCTION ; RSF=CHALLENGER_TESTED_INSUFFICIENT_OR_UNSTABLE",
            },
            "human_validation_not_signed": {
                "resolved": False,
                "evidence": "aucune validation finance ni arrêté métier signé",
            },
        },
        "blockers_resolved": 0,
        "model_status": {
            "Baseline_Mediane_Client": "SELECTED_SHADOW",
            "Kaplan_Meier": "EVALUATED_NOT_RETAINED",
            "Cox": "TESTED_NOT_VALIDATED_PRODUCTION",
            "RSF": "CHALLENGER_TESTED_INSUFFICIENT_OR_UNSTABLE",
            "Hybrid_Selector": "FROZEN_SHADOW_SELECTOR",
        },
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
    }
    write_json(T16 / "publication_gate.json", gate)
    write_json(
        T16 / "report.json",
        {
            "task": "T16",
            "status": "GOVERNANCE_READY_EXECUTION_PENDING",
            "publication_status": "BLOCKED",
            "gate": gate,
        },
    )

    final_path = REPORTS / "t11_t16_final_report.json"
    final = json.loads(final_path.read_text(encoding="utf-8")) if final_path.exists() else {}
    final.setdefault("tasks", {})
    final["tasks"]["T15"] = "REPLAY_ONLY_THREE_CLOSURES"
    final["tasks"]["T16"] = "BLOCKED_PUBLICATION"
    final["publication_authorized"] = False
    final["three_closures"] = {
        "closures": [c["closing"] for c in closures],
        "distinct_prediction_sets": distinct_sets,
        "prospective_closures_observed": 0,
        "observed_forecast_payments": observed,
        "closures_mature_at_observation": len(mature_closures),
    }
    final["updated_at_utc"] = datetime.now(timezone.utc).isoformat()
    write_json(final_path, final)

    result = {
        "t15_status": t15_report["status"],
        "t16_status": gate["status"],
        "publication_authorized": publication_authorized,
        "distinct_prediction_sets": distinct_sets,
        "observed_forecast_payments": observed,
        "closures_mature_at_observation": len(mature_closures),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return result


if __name__ == "__main__":
    main()
