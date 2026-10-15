"""Tests du protocole de prediction par mois de cloture (``prediction.cutoff``).

Les tests sont ecrits dans le style pytest (fonctions ``test_*`` + ``assert``)
mais restent executables sans pytest grace au bloc ``__main__`` en bas de
fichier :

    python -X utf8 tests\test_cutoff.py

Les tests qui utilisent le moteur final (lifelines) sont ignores proprement si
l'historique de production est absent.
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import cutoff as ct  # noqa: E402

HISTORY_PATH = ROOT / "data" / "processed" / "survival_dataset.parquet"
OUTPUT_DIR = ROOT / "data" / "outputs" / "predictions"
PRED_END = "2025-12-31"

_ENGINE_CACHE: dict = {}


# ---------------------------------------------------------------------------
# Donnees synthetiques
# ---------------------------------------------------------------------------
def _synthetic_history() -> pd.DataFrame:
    """Petit historique couvrant toutes les populations a un cutoff 2024-06-30."""
    return pd.DataFrame(
        {
            "Invoice_ID": ["a", "b", "c", "d", "e", "f"],
            "End_Customer": ["x", "x", "y", "y", "z", "z"],
            "Invoice_Date": pd.to_datetime(
                [
                    "2024-01-01",  # payee avant cutoff
                    "2024-02-01",  # impayee a la cloture
                    "2024-03-01",  # payee apres cutoff -> impayee a la cloture
                    "2024-08-01",  # emise dans la fenetre -> future
                    "2026-01-01",  # apres la fin de prevision -> exclue
                    "2024-05-01",  # paiement avant facture -> exclue
                ]
            ),
            "Date_Paid": pd.to_datetime(
                ["2024-01-10", None, "2024-09-01", None, None, "2024-04-01"]
            ),
            "Amount": [100.0, 200.0, 300.0, 400.0, 500.0, 600.0],
        }
    )


def _real_history() -> pd.DataFrame:
    df = pd.read_parquet(HISTORY_PATH)
    if "Survival_Eligible" in df.columns:
        df = df[df["Survival_Eligible"].astype(bool)].copy()
    return df


def _engine(year: int, month: int) -> dict:
    key = (year, month)
    if key not in _ENGINE_CACHE:
        hist = _real_history()
        cfg = ct.CutoffPredictionConfig(
            year=year, month=month, history_path=str(HISTORY_PATH)
        )
        _ENGINE_CACHE[key] = ct.predict_for_cutoff(hist, cfg)
    return _ENGINE_CACHE[key]


# ---------------------------------------------------------------------------
# 1. Dates de cloture et periode
# ---------------------------------------------------------------------------
def test_get_cutoff_date_last_day():
    assert ct.get_cutoff_date(2026, 8) == pd.Timestamp("2026-08-31")
    assert ct.get_cutoff_date(2024, 2) == pd.Timestamp("2024-02-29")  # bissextile
    assert ct.get_cutoff_date(2025, 2) == pd.Timestamp("2025-02-28")
    assert ct.get_cutoff_date(2026, 12) == pd.Timestamp("2026-12-31")


def test_get_cutoff_date_invalid_month():
    for bad in (0, 13, -1, 20):
        try:
            ct.get_cutoff_date(2026, bad)
        except ValueError:
            continue
        raise AssertionError(f"mois invalide accepte : {bad}")


def test_prediction_period_default():
    start, end = ct.get_prediction_period("2026-08-31")
    assert start == pd.Timestamp("2026-09-01")
    assert end == pd.Timestamp("2027-12-31")


def test_prediction_period_custom_end():
    start, end = ct.get_prediction_period("2025-12-31", end_year=2026)
    assert start == pd.Timestamp("2026-01-01")
    assert end == pd.Timestamp("2026-12-31")


def test_prediction_period_invalid_raises():
    try:
        ct.get_prediction_period("2026-08-31", start_date="2028-01-01")
    except ValueError:
        return
    raise AssertionError("periode invalide acceptee")


# ---------------------------------------------------------------------------
# 2. Classification des populations
# ---------------------------------------------------------------------------
def test_classify_does_not_mutate_input():
    df = _synthetic_history()
    before = df.copy(deep=True)
    ct.classify_records(df, "2024-06-30", PRED_END)
    pd.testing.assert_frame_equal(df, before)


def test_classify_populations():
    out = ct.classify_records(_synthetic_history(), "2024-06-30", PRED_END)
    pop = out.set_index("Invoice_ID")["Population"]
    assert pop["a"] == ct.POPULATION_PAID
    assert pop["b"] == ct.POPULATION_UNPAID
    assert pop["c"] == ct.POPULATION_UNPAID
    assert pop["d"] == ct.POPULATION_FUTURE
    assert pop["e"] == ct.POPULATION_EXCLUDED
    assert pop["f"] == ct.POPULATION_EXCLUDED


def test_engine_does_not_use_historical_future_without_explicit_portfolio():
    hist = _synthetic_history()
    cfg = ct.CutoffPredictionConfig(year=2024, month=6, end_year=2024, end_month=12, end_day=31)
    result = ct.predict_for_cutoff(hist, cfg)
    assert not (result["predictions"]["Invoice_ID"] == "d").any()


def test_engine_rejects_observed_future_portfolio():
    hist = _synthetic_history()
    cfg = ct.CutoffPredictionConfig(year=2024, month=6, end_year=2024, end_month=12, end_day=31)
    future = hist[hist["Invoice_ID"].eq("d")].copy()
    future["Date_Paid"] = pd.Timestamp("2024-09-01")
    try:
        ct.predict_for_cutoff(hist, cfg, future_invoices=future)
    except ValueError:
        return
    raise AssertionError("Une date de paiement observee a ete acceptee dans le futur")


def test_classify_partition_is_disjoint_and_total():
    out = ct.classify_records(_synthetic_history(), "2024-06-30", PRED_END)
    assert out["Population"].isin(ct.POPULATIONS).all()
    assert out["Population"].value_counts().sum() == len(out)


def test_classify_paid_exactly_at_cutoff_is_paid():
    df = pd.DataFrame(
        {
            "Invoice_ID": ["a"],
            "End_Customer": ["x"],
            "Invoice_Date": pd.to_datetime(["2024-01-01"]),
            "Date_Paid": pd.to_datetime(["2024-06-30"]),
        }
    )
    out = ct.classify_records(df, "2024-06-30", PRED_END)
    assert out.loc[0, "Population"] == ct.POPULATION_PAID


def test_classify_invoice_age():
    out = ct.classify_records(_synthetic_history(), "2024-06-30", PRED_END)
    age = out.set_index("Invoice_ID")["Invoice_Age_At_Cutoff"]
    assert age["b"] == 150.0  # 2024-02-01 -> 2024-06-30
    assert pd.isna(age["d"])  # facture future : age non applicable


def test_classify_exclusion_reason_negative_duration():
    out = ct.classify_records(_synthetic_history(), "2024-06-30", PRED_END)
    reason = out.set_index("Invoice_ID")["Classification_Reason"]
    assert "negative_duration" in reason["f"]


# ---------------------------------------------------------------------------
# 3. Disponibilite historique (honnetete)
# ---------------------------------------------------------------------------
def test_availability_unknown_without_row_level():
    out = ct.classify_records(_synthetic_history(), "2024-06-30", PRED_END)
    av = out.set_index("Invoice_ID")["Availability_Status"]
    assert av["a"] == ct.AVAILABILITY_UNKNOWN
    assert av["b"] == ct.AVAILABILITY_UNKNOWN
    assert av["c"] == ct.AVAILABILITY_UNKNOWN
    assert av["d"] == ct.AVAILABILITY_NOT_AVAILABLE  # emise apres le cutoff
    assert av["e"] == ct.AVAILABILITY_NA


def test_availability_known_with_row_level_column():
    df = _synthetic_history()
    df["Created_Date"] = pd.to_datetime(
        [
            "2024-01-01",  # <= cutoff -> known
            "2024-07-15",  # > cutoff -> not available
            "2024-03-01",  # <= cutoff -> known
            None,          # aucune preuve -> unknown
            None,
            None,
        ]
    )
    out = ct.classify_records(df, "2024-06-30", PRED_END)
    av = out.set_index("Invoice_ID")["Availability_Status"]
    assert av["a"] == ct.AVAILABILITY_KNOWN
    assert av["b"] == ct.AVAILABILITY_NOT_AVAILABLE
    assert av["c"] == ct.AVAILABILITY_KNOWN
    assert av["e"] == ct.AVAILABILITY_NA  # exclue : prioritaire


def test_find_availability_columns_detects_aliases():
    df = _synthetic_history()
    df["created_date"] = pd.NaT
    cols = ct.find_availability_columns(df)
    assert cols["row_level"]["Created_Date"] == "created_date"
    assert cols["row_level"]["Load_Date"] is None


# ---------------------------------------------------------------------------
# 4. Survie conditionnelle
# ---------------------------------------------------------------------------
def test_conditional_quantiles_cdf_above_age_and_monotone():
    grid = np.arange(0.0, 400.0, 1.0)
    cdf = 1.0 - np.exp(-grid / 50.0)
    res = ct.conditional_quantiles_from_cdf(grid, cdf, age=100.0, quantiles=(0.25, 0.5, 0.75))
    assert res["reachable"]
    q = res["quantiles"]
    assert q[0.25] > 100.0 and q[0.5] > 100.0 and q[0.75] > 100.0
    assert q[0.25] <= q[0.5] <= q[0.75]


def test_conditional_probabilities_monotone():
    grid = np.arange(0.0, 400.0, 1.0)
    cdf = 1.0 - np.exp(-grid / 50.0)
    probs = ct.conditional_probabilities_from_cdf(grid, cdf, age=100.0, horizons=(30, 60, 90))
    assert 0.0 <= probs[30] <= probs[60] <= probs[90] <= 1.0


def test_conditional_quantiles_samples_none_when_unreachable():
    assert ct.conditional_quantiles_from_samples([10.0, 20.0, 30.0], age=50.0) is None
    assert ct.conditional_quantiles_from_samples(None, age=1.0) is None


def test_conditional_quantiles_samples_above_age():
    q = ct.conditional_quantiles_from_samples([10.0, 20.0, 30.0, 40.0], age=15.0)
    assert q is not None
    assert min(q.values()) > 15.0


# ---------------------------------------------------------------------------
# 5. Anti-fuite et validation de sortie
# ---------------------------------------------------------------------------
def test_check_temporal_leakage_flags_forbidden():
    df = _synthetic_history()
    bad = ct.check_temporal_leakage(df, "2024-06-30", ["Amount", "Date_Paid", "Duration"])
    assert bad["ok"] is False
    assert "Date_Paid" in bad["forbidden_features"]
    good = ct.check_temporal_leakage(df, "2024-06-30", ["Amount"])
    assert good["ok"] is True


def test_validate_prediction_output_detects_negative_delay():
    bad = pd.DataFrame(
        {
            "Invoice_ID": ["a"],
            "Invoice_Date": ["2024-01-01"],
            "Predicted_Delay_Days": [-5.0],
            "Predicted_Payment_Date": ["2023-12-27"],
            "Model_Name": ["m"],
            "Model_Version": ["2.0.0"],
            "Prediction_Status": [ct.STATUS_PREDICTED_UNPAID],
        }
    )
    report = ct.validate_prediction_output(bad)
    assert report["ok"] is False
    assert report["checks"]["n_negative_delay"] == 1


# ---------------------------------------------------------------------------
# 6. Sortie / export
# ---------------------------------------------------------------------------
def test_make_prediction_output_path():
    path = ct.make_prediction_output_path("some/dir", "2026-08-31")
    assert path.name == "Predictions_2026_08.xlsx"
    assert path.parent.name == "dir"


# ---------------------------------------------------------------------------
# 7. Moteur final sur donnees reelles (multi-cutoffs)
# ---------------------------------------------------------------------------
def _require_history():
    if not HISTORY_PATH.exists():
        raise RuntimeError(f"historique absent : {HISTORY_PATH}")


def test_default_historical_path_is_project_relative():
    """Le chemin par defaut du moteur ne depend pas du repertoire courant."""
    from prediction import final_pipeline as fp

    default = Path(fp.__file__).resolve().parents[2] / "data" / "processed" / "survival_dataset.parquet"
    assert default == HISTORY_PATH
    assert default.exists()


def test_engine_output_columns_and_version():
    _require_history()
    res = _engine(2026, 8)
    pred = res["predictions"]
    required = {
        "Invoice_ID", "Customer", "Invoice_Date", "Cutoff_Date",
        "Prediction_Start_Date", "Prediction_End_Date", "Predicted_Delay_Days",
        "Predicted_Remaining_Days", "Predicted_Payment_Date", "Q25_Delay",
        "Q50_Delay", "Q75_Delay", "Prediction_Status", "Model_Name",
        "Model_Version",
    }
    assert required <= set(pred.columns)
    assert set(pred["Model_Version"].unique()) == {"2.0.0"}


def test_engine_no_negative_delay_and_payment_after_invoice():
    _require_history()
    for year, month in [(2025, 8), (2025, 12), (2026, 3), (2026, 6), (2026, 8)]:
        pred = _engine(year, month)["predictions"]
        delay = pd.to_numeric(pred["Predicted_Delay_Days"], errors="coerce")
        assert (delay.dropna() >= 0).all()
        inv = pd.to_datetime(pred["Invoice_Date"])
        pay = pd.to_datetime(pred["Predicted_Payment_Date"])
        assert (pay >= inv).all()


def test_engine_unpaid_projection_after_cutoff():
    _require_history()
    for year, month in [(2025, 8), (2026, 3), (2026, 8)]:
        res = _engine(year, month)
        pred = res["predictions"]
        cutoff = pd.Timestamp(res["configuration"]["cutoff_date"])
        unpaid = pred[pred["Prediction_Status"] == ct.STATUS_PREDICTED_UNPAID]
        remaining = pd.to_numeric(unpaid["Predicted_Remaining_Days"], errors="coerce")
        assert (remaining.dropna() > 0).all()
        pay = pd.to_datetime(unpaid["Predicted_Payment_Date"])
        assert (pay > cutoff).all()


def test_engine_population_partition_matches_summary():
    _require_history()
    res = _engine(2026, 8)
    classified = res["classified"]
    summary = res["summary"]
    assert summary["number_paid_at_cutoff"] == int(
        (classified["Population"] == ct.POPULATION_PAID).sum()
    )
    assert summary["number_unpaid_at_cutoff"] == int(
        (classified["Population"] == ct.POPULATION_UNPAID).sum()
    )
    assert summary["number_future"] == int(
        (classified["Population"] == ct.POPULATION_FUTURE).sum()
    )


def test_engine_multi_cutoff_validation_ok():
    _require_history()
    for year, month in [(2025, 8), (2025, 12), (2026, 3), (2026, 6), (2026, 8)]:
        v = _engine(year, month)["quality"]["prediction_validation"]
        assert v["ok"] is True, (year, month, v["issues"])


def test_engine_availability_reported_unproven():
    _require_history()
    res = _engine(2026, 8)
    avail = res["availability"]
    hist = _real_history()
    if not avail["has_row_level_availability"]:
        pred = res["predictions"]
        assert (pred["Availability_Status"] != ct.AVAILABILITY_KNOWN).all()


# ---------------------------------------------------------------------------
# Execution autonome (sans pytest)
# ---------------------------------------------------------------------------
def _run_all() -> int:
    tests = [
        (name, fn)
        for name, fn in sorted(globals().items())
        if name.startswith("test_") and callable(fn)
    ]
    passed, skipped, failed = 0, 0, []
    for name, fn in tests:
        try:
            fn()
            passed += 1
            print(f"[PASS] {name}")
        except RuntimeError as exc:  # donnees de production absentes
            skipped += 1
            print(f"[SKIP] {name} ({exc})")
        except AssertionError as exc:
            failed.append((name, repr(exc)))
            print(f"[FAIL] {name} : {exc}")
        except Exception as exc:  # pragma: no cover
            failed.append((name, repr(exc)))
            print(f"[ERROR] {name} : {type(exc).__name__}: {exc}")
    print(f"\n{passed} passed, {skipped} skipped, {len(failed)} failed / {len(tests)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())
