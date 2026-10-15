# -*- coding: utf-8 -*-
"""Tests de l'échelle de repli, de la fiabilité et de la publication.

Couvre la règle de production décrite dans ``src/prediction/baseline.py`` et
arbitrée par ``data/outputs/model_selection_report.json`` :
  - les trois crans de repli (>= 3, 1-2, 0 paiement) et l'absence de valeur
    inventée ;
  - le rétrécissement documenté (λ, portée) et la référence de segment
    (apprise sur le train seul, ≥ 5 paiements) ;
  - ``Prediction_Reliability`` (production == expériences) ;
  - le gate de publication (critères a-g, défaut = baseline) ;
  - la cohérence code <-> rapport de sélection.

Style pytest (fonctions ``test_*`` + ``assert``), exécutable sans pytest :

    python -X utf8 tests\\test_baseline_fallback.py
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import baseline as bl                    # noqa: E402
from prediction import final_pipeline as fp              # noqa: E402
from prediction import survival_experiments as se        # noqa: E402

REPORT = ROOT / "data" / "outputs" / "model_selection_report.json"
DATASET = ROOT / "data" / "processed" / "survival_dataset.parquet"
G_MED = 40.0


def _frame(counts, meds=None, means=None, cats=None, terms=None):
    n = len(counts)
    return pd.DataFrame({
        "Hist_Paid_Count": counts,
        "Hist_Delay_Median": meds if meds is not None else [np.nan] * n,
        "Hist_Delay_Mean": means if means is not None else [np.nan] * n,
        "Revenue_Category": cats if cats is not None else ["License"] * n,
        "Payment_Terms": terms if terms is not None else ["30_days"] * n,
    })


# ---------------------------------------------------------------------------
# Échelle de repli
# ---------------------------------------------------------------------------
def test_echelle_de_repli_trois_cran():
    f = _frame([5, 2, 0], meds=[30.0, 25.0, np.nan], means=[31.0, 25.0, np.nan])
    out = bl.point_estimate(f, G_MED, fallback="global")
    assert out["Prediction_Method"].tolist() == [
        bl.METHOD_MEDIAN_CLIENT, bl.METHOD_MEAN_CLIENT, bl.METHOD_GLOBAL]
    assert out["Predicted_Delay_Days"].tolist() == [30.0, 25.0, G_MED]
    assert out["Hist_Paid_Count"].tolist() == [5, 2, 0]


def test_repli_segment_pour_les_nouveaux_clients():
    f = _frame([0, 0], cats=["License", "Services"], terms=["30_days", "60_days"])
    seg = {"License||30_days": 33.0, "__GLOBAL__": G_MED}
    out = bl.point_estimate(f, G_MED, segment=seg, fallback="segment")
    assert out["Prediction_Method"].tolist() == [bl.METHOD_SEGMENT, bl.METHOD_GLOBAL]
    assert out["Predicted_Delay_Days"].tolist() == [33.0, G_MED]
    assert out["Segment_Reference_Delay_Days"].tolist()[0] == 33.0
    assert np.isnan(out["Segment_Reference_Delay_Days"].tolist()[1])


def test_rapport_du_segment_informatif_meme_si_non_publie():
    """La variante segment n'est pas publiée : la valeur segment reste lisible
    (colonne informative) mais la prédiction suit le repli publié."""
    f = _frame([0, 4], meds=[np.nan, 30.0], means=[np.nan, 31.0],
               cats=["License", "License"], terms=["30_days", "30_days"])
    seg = {"License||30_days": 33.0, "__GLOBAL__": G_MED}
    out = bl.point_estimate(f, G_MED, segment=seg, fallback="global")
    assert out["Segment_Reference_Delay_Days"].tolist() == [33.0, 33.0]
    assert out["Predicted_Delay_Days"].tolist()[0] == G_MED
    assert out["Prediction_Method"].tolist()[0] == bl.METHOD_GLOBAL


def test_aucune_valeur_inventee():
    """Sans historique, sans segment et sans médiane globale -> NaN explicite."""
    f = _frame([0, 0, 0], cats=["X", "X", "X"], terms=["90_days"] * 3)
    out = bl.point_estimate(f, np.nan, segment=None, fallback="segment")
    assert out["Predicted_Delay_Days"].isna().all()
    assert set(out["Prediction_Method"]) <= set(bl.METHODS)


def test_repli_global_reproduit_la_baseline_publiee():
    """Non-régression : fallback global + λ=0 == formule BD publiée."""
    rng = np.random.default_rng(2026)
    n = 400
    counts = rng.integers(0, 12, n)
    meds = np.where(counts >= 1, rng.uniform(5, 60, n), np.nan)
    means = np.where(counts >= 1, rng.uniform(5, 60, n), np.nan)
    f = _frame(counts, meds=meds, means=means)
    bd = np.where(counts >= fp.MEDIAN_MIN_HISTORY, meds,
                  np.where(counts >= 1, means, G_MED))
    out = bl.point_estimate(f, G_MED, fallback="global")
    assert np.allclose(out["Predicted_Delay_Days"].to_numpy(float), bd, equal_nan=True)


# ---------------------------------------------------------------------------
# Référence de segment et rétrécissement
# ---------------------------------------------------------------------------
def test_segment_reference_apprend_sur_le_train_seul():
    train = pd.DataFrame({
        "Event": [1, 1, 1, 1, 1, 1, 1, 0],
        "Payment_Delay": [10.0, 12.0, 14.0, 16.0, 18.0, 40.0, 999.0, 1.0],
        "Revenue_Category": ["License"] * 6 + ["Services"] + ["License"],
        "Payment_Terms": ["30_days"] * 7 + ["30_days"],
    })
    ref = bl.segment_reference(train, min_count=5)
    assert bl.GLOBAL_KEY in ref
    assert "License||30_days" in ref            # 6 payées >= 5
    assert "Services||30_days" not in ref       # 1 payée < 5 -> repli global
    # une facture censurée (Event=0) n'entre jamais dans la référence
    assert ref[bl.GLOBAL_KEY] != 999.0
    assert np.isclose(ref["License||30_days"], np.median([10, 12, 14, 16, 18, 40]))


def test_segment_reference_vide_sans_paiement():
    train = pd.DataFrame({"Event": [0, 0], "Payment_Delay": [np.nan, np.nan],
                          "Revenue_Category": ["A", "A"],
                          "Payment_Terms": ["30_days", "30_days"]})
    assert bl.segment_reference(train) == {}


def test_lissage_lisse_vers_la_cible():
    f = _frame([2, 4], meds=[10.0, 10.0], means=[10.0, 10.0])
    seg = {"License||30_days": 30.0, "__GLOBAL__": 40.0}
    out = bl.point_estimate(f, 40.0, segment=seg, shrink_lambda=2.0,
                            scope="ladder", fallback="segment")
    # branche 1-2 lissée, branche >= 3 inchangée (scope ladder)
    assert np.isclose(out["Predicted_Delay_Days"].tolist()[0], (2 * 10 + 2 * 30) / 4)
    assert out["Predicted_Delay_Days"].tolist()[1] == 10.0
    assert out["Prediction_Method"].tolist() == [bl.METHOD_SHRINKAGE, bl.METHOD_MEDIAN_CLIENT]

    out_all = bl.point_estimate(f, 40.0, segment=seg, shrink_lambda=2.0,
                                scope="all", fallback="segment")
    assert np.isclose(out_all["Predicted_Delay_Days"].tolist()[1], (4 * 10 + 2 * 30) / 6)


def test_lissage_zero_est_la_regle_brute():
    f = _frame([4], meds=[27.0], means=[28.0])
    brute = bl.point_estimate(f, G_MED, shrink_lambda=0.0, fallback="global")
    assert brute["Prediction_Method"].tolist() == [bl.METHOD_MEDIAN_CLIENT]
    assert brute["Predicted_Delay_Days"].tolist() == [27.0]


def test_parametres_invalides_rejetes():
    f = _frame([1], means=[20.0])
    for kwargs in ({"scope": "zip"}, {"fallback": "client"}, {"shrink_lambda": -1}):
        try:
            bl.point_estimate(f, G_MED, **kwargs)
        except ValueError:
            continue
        raise AssertionError("paramètre invalide accepté : %s" % kwargs)


# ---------------------------------------------------------------------------
# Fiabilité
# ---------------------------------------------------------------------------
def test_reliabilite_par_nombre_de_paiements():
    assert bl.reliability_level(0) == "Tres_faible_0_paiement"
    assert bl.reliability_level(1) == "Faible_1-2_paiements"
    assert bl.reliability_level(2) == "Faible_1-2_paiements"
    assert bl.reliability_level(3) == "Moyenne_3-9_paiements"
    assert bl.reliability_level(9) == "Moyenne_3-9_paiements"
    assert bl.reliability_level(10) == "Elevee_10+_paiements"
    assert bl.reliability_level(np.nan) == "Tres_faible_0_paiement"


def test_reliabilite_identique_entre_modules():
    f = _frame([0, 1, 2, 3, 9, 10])
    got = list(se.prediction_reliability(f))
    assert got == list(bl.reliability_levels(f["Hist_Paid_Count"]))
    assert se.RELIABILITY_LEVELS == bl.RELIABILITY_LEVELS
    out = bl.point_estimate(f, G_MED, fallback="global")
    assert out["Prediction_Reliability"].tolist() == got


def test_reliabilite_colonne_attendue_dans_la_sortie():
    f = _frame([0, 5], meds=[np.nan, 30.0], means=[np.nan, 31.0])
    out = bl.published_point_estimate(f, G_MED)
    assert "Prediction_Reliability" in out.columns
    assert out["Prediction_Reliability"].tolist()[0] == "Tres_faible_0_paiement"


# ---------------------------------------------------------------------------
# Règle publiée et gate de publication
# ---------------------------------------------------------------------------
def test_regle_publiee_cohérente_avec_le_rapport():
    """Le code ne doit pas diverger du rapport de sélection régénéré."""
    assert REPORT.exists(), "rapport absent : python -X utf8 tools/run_production_selection.py"
    rep = json.loads(REPORT.read_text(encoding="utf-8"))
    assert rep["published_rule"] == bl.published_rule()
    assert bl.PUBLISHED_FALLBACK in bl.FALLBACKS
    assert bl.PUBLISHED_SHRINK_LAMBDA == 0.0
    assert rep["published_rule"]["min_history"] == bl.MIN_HISTORY_MEDIAN


def test_rapport_conserve_la_baseline_comme_modele_retenu():
    rep = json.loads(REPORT.read_text(encoding="utf-8"))
    assert rep["selection"]["modele_retenu"] == "Baseline_Mediane_Client"
    assert rep["baseline_reference"]["nom"] == "Baseline_Mediane_Client"
    assert rep["data"]["sha256"] and len(rep["data"]["sha256"]) == 64
    assert rep["selection"]["date_decision"]
    assert rep["publication_gate"]["allowed"] is False
    assert rep["selection"]["phase_confirmation"]["decision"]["decision"] is False
    # au moins un critère a ou b a été cherché : la recherche a produit des candidats
    assert len(rep["candidats"]) >= 10
    # plis gagnants et IC95 documentés pour la confirmation
    conf = rep["selection"]["phase_confirmation"]
    assert conf["plis_gagnants"] and conf["ic95"] is not None


def test_gate_bloque_tous_les_criteres_manquants():
    gate = bl.publication_gate({"crit_a_gain": False, "crit_b_folds": False,
                                "crit_c_ci": False, "crit_d_wilcoxon": False,
                                "gain_pct": 0.0, "fold_win_rate": 0.0})
    assert gate["allowed"] is False
    assert len(gate["reasons"]) == 4


def test_gate_autorise_une_preuve_complete():
    gate = bl.publication_gate({"crit_a_gain": True, "crit_b_folds": True,
                                "crit_c_ci": True, "crit_d_wilcoxon": True,
                                "gain_pct": 5.0, "fold_win_rate": 0.75,
                                "rule": "a-d"})
    assert gate["allowed"] is True and gate["reasons"] == []
    # un motif supplémentaire (§9) bloque malgré a-d satisfaits
    blocked = bl.publication_gate(
        {"crit_a_gain": True, "crit_b_folds": True, "crit_c_ci": True,
         "crit_d_wilcoxon": True, "gain_pct": 5.0, "fold_win_rate": 0.75},
        extra_blocks=["régression sur un sous-groupe"])
    assert blocked["allowed"] is False and len(blocked["reasons"]) == 1


def test_gate_sans_decision_bloque():
    assert bl.publication_gate(None)["allowed"] is False


def test_description_de_la_regle_complete():
    desc = bl.describe_rule()
    assert desc["min_history_median"] == bl.MIN_HISTORY_MEDIAN
    assert desc["published"] == bl.published_rule()
    assert len(desc["rules"]) == 3
    assert desc["rules"][2]["condition"] == "Hist_Paid_Count == 0"
    assert desc["reliability_levels"] == bl.RELIABILITY_LEVELS


# ---------------------------------------------------------------------------
# Intégration : fonctions publiques du moteur
# ---------------------------------------------------------------------------
def test_predict_payment_delay_expose_reliabilite_et_methode():
    assert DATASET.exists(), "dataset absent"
    hist = pd.read_parquet(DATASET)
    paid = hist[(hist["Event"] == 1) & (pd.to_datetime(hist["Date_Paid"], errors="coerce")
                                        <= pd.Timestamp("2026-08-31"))]
    vieux = paid["End_Customer"].astype(str).value_counts().idxmax()
    out = fp.predict_payment_delay(
        pd.DataFrame({
            "End_Customer": [vieux, "CLIENT_SANS_HISTORIQUE"],
            "Invoice_Date": ["2026-09-15", "2026-09-15"],
            "Amount": [1000.0, 500.0],
            "Payment_Terms": ["30_days", "60_days"],
            "Revenue_Category": ["License", "Services"],
        }),
        cutoff_date="2026-08-31",
        historical_path=str(DATASET),
    )
    for col in ("Prediction_Method", "Prediction_Reliability",
                "Historical_Payment_Count", "Segment_Reference_Delay_Days",
                "Q25_Delay", "Q50_Delay", "Q75_Delay"):
        assert col in out.columns, col
    assert set(out["Prediction_Method"]) <= set(bl.METHODS)
    vieux_row = out[out["Customer"] == vieux].iloc[0]
    assert vieux_row["Prediction_Method"] == bl.METHOD_MEDIAN_CLIENT
    assert vieux_row["Historical_Payment_Count"] >= bl.MIN_HISTORY_MEDIAN
    nouveau_row = out[out["Customer"] == "CLIENT_SANS_HISTORIQUE"].iloc[0]
    assert nouveau_row["Historical_Payment_Count"] == 0
    assert nouveau_row["Prediction_Method"] == bl.METHOD_GLOBAL  # repli publié
    assert nouveau_row["Prediction_Reliability"] == "Tres_faible_0_paiement"
    assert out["Prediction_Reliability"].tolist() == [
        bl.reliability_level(v) for v in out["Historical_Payment_Count"]]


def test_module_cloture_reutilise_la_meme_regle():
    from prediction import cutoff as ct  # import paresseux (lifelines)
    assert DATASET.exists(), "dataset absent"
    hist = pd.read_parquet(DATASET)
    ctx = ct.build_pit_context(hist, "2026-08-31")
    assert "segment_reference" in ctx
    pred = ct.predict_unpaid_conditional(ctx)
    assert "Prediction_Reliability" in pred.columns
    assert set(pred["Prediction_Method"]) <= set(bl.METHODS)
    assert pred["Prediction_Reliability"].notna().all()


# ---------------------------------------------------------------------------
# Exécution autonome (sans pytest)
# ---------------------------------------------------------------------------
def _run_all() -> int:
    tests = [(name, fn) for name, fn in sorted(globals().items())
             if name.startswith("test_") and callable(fn)]
    passed, failed = 0, []
    for name, fn in tests:
        try:
            fn()
            passed += 1
            print("[PASS] %s" % name)
        except AssertionError as exc:
            failed.append((name, repr(exc)))
            print("[FAIL] %s : %s" % (name, exc))
        except Exception as exc:  # pragma: no cover
            failed.append((name, repr(exc)))
            print("[ERROR] %s : %s: %s" % (name, type(exc).__name__, exc))
    print("\n%d passed, %d failed / %d" % (passed, len(failed), len(tests)))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())
