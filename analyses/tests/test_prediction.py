"""Tests de non-régression du moteur de prédiction de survie et des tâches
d'optimisation (``prediction.final_pipeline``, ``prediction.optimisation``,
``prediction.survival_experiments``).

Style pytest (fonctions ``test_*`` + ``assert``), exécutable sans pytest :

    python -X utf8 tests\test_prediction.py

Les expériences T4/T6/T7 s'appuient sur un historique synthétique déterministe
(3 années, 60 clients, ~1 260 factures payées) — aucun fichier de production
n'est requis.
"""
import sys
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import final_pipeline as fp  # noqa: E402
from prediction import optimisation as opt   # noqa: E402
from prediction import survival_experiments as se  # noqa: E402

SEED = 2026


# ---------------------------------------------------------------------------
# Données synthétiques
# ---------------------------------------------------------------------------
def _synthetic_survival_df(n_clients=60, n_per_year=7) -> pd.DataFrame:
    """~1 260 factures payées sur 2019-2021 (>=150 événements train, >=30
    payées test par pli) — satisfait les contraintes de ``temporal_folds``.
    Une strate rare est volontairement injectée en 2019 pour déclencher le
    repli ``__OTHER__`` chez le Cox stratifié (plis 4/6 de production)."""
    rng = np.random.default_rng(SEED)
    cats = {
        "Revenue_Category": ["Services", "Produits", "Maintenance", "Retenue"],
        "Project": ["PRJ-SE", "PRJ-PR", "PRJ-MA", "PRJ-SA", "PRJ-RE", "PRJ-XX"],
        "Billable_Customer": ["BC-1", "BC-2", "BC-3", "BC-4", "BC-5"],
        "Revenue_Subcategory": [f"SUB-{i}" for i in range(1, 9)],
        "Payment_Terms": ["30J"],
        "Source": ["CRM", "ERP"],
        "Sales_Status": ["Signe", "Cree"],
        "Deal_Status": ["Actif", "Gagne"],
    }
    rows = []
    for year in (2019, 2020, 2021):
        for c in range(n_clients):
            for j in range(n_per_year):
                inv = pd.Timestamp(
                    f"{year}-{int(rng.integers(1, 13)):02d}-{int(rng.integers(1, 28)):02d}"
                )
                delay = int(rng.integers(5, 60))
                rows.append({
                    "Invoice_ID": f"INV-{year}-{c:03d}-{j}",
                    "End_Customer": f"C{c:03d}",
                    "Invoice_Date": inv,
                    "Date_Paid": inv + pd.Timedelta(days=delay),
                    "Payment_Terms_Days": 30,
                    "Amount": float(rng.integers(50, 20000)),
                    "Duration": float(delay),
                    "Event": 1,
                })
    df = pd.DataFrame(rows)
    for k, vals in cats.items():
        df[k] = [vals[int(rng.integers(len(vals)))] for _ in range(len(df))]
    rare = df["Invoice_Date"].dt.year.eq(2019).to_numpy().nonzero()[0][:3]
    df.loc[rare, "Revenue_Category"] = "Rare"
    df["Data_Cutoff_Date"] = pd.Timestamp("2022-01-31")
    return df


def _pred_paid(n_rows=600, n_folds=4, n_clients=40, rng_seed=42) -> pd.DataFrame:
    """DataFrame poolé de prédictions (tous plis confondus) où Q50_Perfect
    approxime la vérité et BD est systématiquement en retard de 10 j."""
    rng = np.random.default_rng(rng_seed)
    dur = rng.uniform(10, 120, n_rows)
    clients = np.array([f"C{i:03d}" for i in range(n_clients)])
    folds = np.repeat(np.arange(1, n_folds + 1), np.ceil(n_rows / n_folds).astype(int))[:n_rows]
    return pd.DataFrame({
        "Duration": dur,
        "Event": np.ones(n_rows, dtype=int),
        "Fold": folds,
        "End_Customer": clients[rng.integers(0, n_clients, size=n_rows)],
        "BD": dur + 10.0,
        "BG": dur + 15.0,
        "BM": dur + 12.0,
        "Q50_Perfect": dur + rng.normal(0, 1.5, n_rows),
    })


def _legacy_cox_strata(tr_f, Xtr, grid):
    """Reconstruction de l'ancien CoxStataPredictor (avant repli __OTHER__)."""
    from lifelines import CoxPHFitter

    class _Legacy(se.CoxStrataPredictor):
        name = "Cox_Strat_legacy"

        def fit(self, tr_df, Xx, g):
            s = self._strata_series(tr_df)
            train = pd.concat([Xx.reset_index(drop=True), s.reset_index(drop=True),
                               tr_df[["Duration", "Event"]].reset_index(drop=True)], axis=1)
            train.columns = list(Xx.columns) + [self.strata, "Duration", "Event"]
            model = CoxPHFitter(strata=[self.strata], penalizer=0.1).fit(
                train, duration_col="Duration", event_col="Event")
            self.model, self.err, self.pen = model, "ok", 0.1
            self.level_map = None
            return self

        def predict(self, te_df, Xx, g):
            if self.model is None:
                return None, None
            s_map = self._strata_series(te_df)
            Xp = pd.concat([Xx.reset_index(drop=True), s_map.reset_index(drop=True)], axis=1)
            Xp.columns = list(Xx.columns) + [self.strata]
            try:
                S = self.model.predict_survival_function(Xp, times=list(g)).to_numpy().T
                risk = self.model.predict_partial_hazard(Xp).to_numpy(float).ravel()
                return S, risk
            except Exception:
                return None, None

    return _Legacy(strata="Revenue_Category", penalizer=0.1,
                   min_strata_count=5).fit(tr_f, Xtr, grid)


# ---------------------------------------------------------------------------
# 1. MAE poolée (convention unique)
# ---------------------------------------------------------------------------
def test_pooled_mae_masks_nonfinite():
    actual = np.array([10.0, 20.0, 30.0, 40.0])
    pred = np.array([12.0, np.nan, 28.0, 42.0])
    mae, n = fp.pooled_mae(actual, pred)
    assert n == 3
    assert abs(mae - 2.0) < 1e-9  # (2+2+2)/3


def test_pooled_mae_empty_returns_nan():
    mae, n = fp.pooled_mae(np.array([]), np.array([]))
    assert n == 0 and np.isnan(mae)


def test_pooled_mae_accepts_weights():
    actual = np.array([10.0, 20.0])
    pred = np.array([20.0, 21.0])
    w = np.array([10.0, 1.0])
    mae, _ = fp.pooled_mae(actual, pred, weights=w)
    # moyenne pondérée : (10*10 + 1*1) / 11 = 101/11
    assert abs(mae - 101.0 / 11.0) < 1e-9


# ---------------------------------------------------------------------------
# 2. Bootstrap et tests par client
# ---------------------------------------------------------------------------
def test_bootstrap_ci_per_invoice_structure():
    pred = _pred_paid()
    out = fp.bootstrap_ci(pred[["Duration", "Q50_Perfect", "End_Customer"]],
                          ["Perfect"], ["Q50_Perfect"], n_boot=100, seed=SEED)
    assert len(out) == 1 and out["Model"].iloc[0] == "Perfect"
    row = out.iloc[0]
    assert row["MAE_lo95"] <= row["MAE"] <= row["MAE_hi95"]
    assert row["MAE"] > 0 and row["N"] == 600


def test_bootstrap_ci_too_small_skipped():
    pred = _pred_paid(n_rows=10)
    out = fp.bootstrap_ci(pred[["Duration", "Q50_Perfect", "End_Customer"]],
                          ["Perfect"], ["Q50_Perfect"], n_boot=50, seed=SEED)
    assert out.empty


def test_diff_mae_ci_detects_better_model():
    pred = _pred_paid()
    out = fp.diff_mae_ci(pred, "Q50_Perfect", "BD", n_boot=100, seed=SEED)
    assert out["mode"] == "client"
    assert out["diff_mae"] < 0
    assert out["significant"] is True  # IC95 < 0


def test_diff_mae_ci_detects_worse_model():
    pred = _pred_paid()
    pred["Q50_Worse"] = pred["Duration"] + 30.0
    out = fp.diff_mae_ci(pred, "Q50_Worse", "BD", n_boot=100, seed=SEED)
    assert out["diff_mae"] > 0
    assert out["significant"] is False


def test_wilcoxon_paired_by_client_better_model():
    pred = _pred_paid()
    out = fp.wilcoxon_paired_by_client(pred, "Q50_Perfect", "BD")
    assert out is not None
    assert out["n_clients"] >= 6
    assert out["direction_model_better"] is True
    assert out["p_value"] < 0.05


def test_wilcoxon_paired_by_client_insufficient_clients():
    pred = _pred_paid(n_clients=3)
    assert fp.wilcoxon_paired_by_client(pred, "Q50_Perfect", "BD") is None


# ---------------------------------------------------------------------------
# 3. Règle de décision
# ---------------------------------------------------------------------------
def test_decision_rule_perfect_model_passes():
    d = fp.decision_rule(_pred_paid(), "Q50_Perfect", "BD",
                         n_boot=100, seed=SEED)
    assert d["crit_a_gain"] is True
    assert d["crit_b_folds"] is True
    assert d["fold_win_rate"] == 1.0
    assert d["crit_c_ci"] is True
    assert d["crit_d_wilcoxon"] is True
    assert d["decision"] is True


def test_decision_rule_worse_model_fails():
    pred = _pred_paid()
    pred["Q50_Worse"] = pred["Duration"] + 30.0
    d = fp.decision_rule(pred, "Q50_Worse", "BD", n_boot=100, seed=SEED)
    assert d["gain_pct"] < 0
    assert d["crit_a_gain"] is False
    assert d["decision"] is False


def test_fold_gains_table_counts_and_direction():
    pred = _pred_paid(n_folds=4)
    gt = fp.fold_gains_table(pred, "Q50_Perfect", "BD")
    assert len(gt) == 4
    assert (gt["Better"]).all()
    assert (gt["Gain_pct"] > 0).all()
    assert gt["N_paid"].sum() == len(pred)


# ---------------------------------------------------------------------------
# 4. pooled_analysis (chaîne de rapport)
# ---------------------------------------------------------------------------
def test_pooled_analysis_computes_pooled_point_mae():
    pred = _pred_paid()
    pred["Q50_Test"] = pred["Q50_Perfect"].copy()
    for h in (30, 60, 90):  # probabilités de paiement requises par le rapport
        pred[f"BP{h}"] = 0.5
    an = fp.pooled_analysis({"pred_df": pred, "fold_metrics": [],
                             "excluded_years": [], "years": []})
    comp = an["pooled_point"]
    assert {"Q50_Test", "Baseline_Mediane_Client"} <= set(comp.index)
    m_model = comp.loc["Q50_Test", "MAE"]
    m_base = comp.loc["Baseline_Mediane_Client", "MAE"]
    assert np.isfinite(m_model) and np.isfinite(m_base)
    assert m_model < m_base


# ---------------------------------------------------------------------------
# 5. T4 — grille Cox + rétrécissement : agrégation poolée propre
# ---------------------------------------------------------------------------
def test_shrinkage_grid_returns_pooled_prediction():
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        df = _synthetic_survival_df()
        grid_df, per_fold, pred_by_k = opt.run_shrinkage_grid(
            df, ks=(5,), max_folds=1, verbose=False)
    assert len(grid_df) == 1 and np.isfinite(grid_df["MAE_Cox_shrink"].iloc[0])
    assert grid_df["Gain_pct_vs_BD"].notna().iloc[0]
    p = pred_by_k[5]
    assert {"Fold", "Duration", "Event", "BD", "Q50_CoxShrink",
            "End_Customer", "Hist_Paid_Count"} <= set(p.columns)
    assert len(p) == int(per_fold["N_paid"].sum())
    # la MAE poolée masque d'éventuels q50 non finis (médiane au-delà de la grille)
    mae, n = fp.pooled_mae(p["Duration"].to_numpy(float),
                           pd.to_numeric(p["Q50_CoxShrink"], errors="coerce").to_numpy(float))
    assert np.isfinite(mae) and n > 0


# ---------------------------------------------------------------------------
# 6. T6 — historique client par rétrécissement
# ---------------------------------------------------------------------------
def test_history_shrinkage_returns_pooled_prediction():
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        df = _synthetic_survival_df()
        table, pred_by_lam = opt.run_history_shrinkage(
            df, lambdas=(3,), max_folds=1, verbose=False)
    assert len(table) == 1 and np.isfinite(table["MAE_shrink"].iloc[0])
    assert "Shrink_Delay" in pred_by_lam[3].columns
    assert len(pred_by_lam[3]) > 0


# ---------------------------------------------------------------------------
# 7. T7 — Cox stratifié : repli __OTHER__ sur strates inédites
# ---------------------------------------------------------------------------
def test_cox_strata_fallback_on_unseen_strata():
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        df = _synthetic_survival_df()
        f0 = fp.temporal_folds(df)[0].iloc[0]
        _, tr_f, te_f, _, _, grid = opt.prepare_fold(df, f0)
        Xtr, Xte, _, _ = opt.shrink_design(tr_f, te_f, 20)

        fixed = se.CoxStrataPredictor(strata="Revenue_Category",
                                      penalizer=0.1, min_strata_count=5)
        fixed.fit(tr_f, Xtr, grid)
        te_unseen = te_f.copy()
        te_unseen["Revenue_Category"] = "ZZ_UNSEEN"  # jamais vue au train
        te_unseen.index = te_f.index
        S, risk = fixed.predict(te_unseen, Xte, grid)
        assert S is not None and risk is not None
        assert S.shape == (len(Xte), len(grid)) and len(risk) == len(Xte)

        # comportement historique : échouait (plis 4/6 de production)
        legacy = _legacy_cox_strata(tr_f, Xtr, grid)
        Sl, riskl = legacy.predict(te_unseen, Xte, grid)
        assert Sl is None and riskl is None


# ---------------------------------------------------------------------------
# Exécution autonome (sans pytest)
# ---------------------------------------------------------------------------
def _run_all() -> int:
    tests = [
        (name, fn)
        for name, fn in sorted(globals().items())
        if name.startswith("test_") and callable(fn)
    ]
    passed, failed = 0, []
    for name, fn in tests:
        try:
            fn()
            passed += 1
            print(f"[PASS] {name}")
        except AssertionError as exc:
            failed.append((name, repr(exc)))
            print(f"[FAIL] {name} : {exc}")
        except Exception as exc:  # pragma: no cover
            failed.append((name, repr(exc)))
            print(f"[ERROR] {name} : {type(exc).__name__}: {exc}")
    print(f"\n{passed} passed, {len(failed)} failed / {len(tests)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())