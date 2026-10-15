# -*- coding: utf-8 -*-
"""Prédiction « aujourd'hui » + évaluation comparative de la performance des
modèles (tableau de synthèse).

Partie A — moteur de production ``prediction.cutoff.predict_for_cutoff`` à la
clôture la plus récente (2026-08-31) : populations et délais prédits.

Partie B — comparaison historique walkforward (8 plis 2019-2026) à partir de
``data/outputs/optimisation/T2_walkforward_pred.parquet`` : MAE poolée, MedAE,
gain vs BD, plis gagnants, C-index et IC95 bootstrap client de la différence.

Exécution (interpréteur du projet, voir ``docs/ETAT_INITIAL_DATA_SCIENCE.md``) :
    python -X utf8 notebooks\09_prediction_performance.py
"""
import sys
import pathlib

import numpy as np
import pandas as pd

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import cutoff as ct          # noqa: E402
from prediction import final_pipeline as fp   # noqa: E402

DATA = ROOT / "data" / "processed" / "survival_dataset.parquet"
WALKFORWARD = ROOT / "data" / "outputs" / "optimisation" / "T2_walkforward_pred.parquet"
SEED = 2026


def section(title):
    print("\n" + "=" * 78)
    print(title)
    print("=" * 78)


def table_html(df):
    try:
        return df.to_markdown(index=False)
    except Exception:
        return df.to_string(index=False)


# ---------------------------------------------------------------------------
# Partie A — prédiction à la clôture la plus récente
# ---------------------------------------------------------------------------
def predict_now(hist):
    cfg = ct.CutoffPredictionConfig(year=2026, month=8)
    cutoff, start, end = cfg.resolve()
    print(f"Clôture évaluée   : {cutoff.date()}  (période de prévision {start.date()} -> {end.date()})")
    res = ct.predict_for_cutoff(hist, cfg)
    cl = res["classified"]
    pred = res["predictions"]
    section("A. PRÉDICTION SUR LA CLÔTURE ACTUELLE (moteur de production 2.0.0)")

    pop = cl["Population"].value_counts()
    stat = {v: int(pop.get(v, 0)) for v in
            [ct.POPULATION_PAID, ct.POPULATION_UNPAID,
             ct.POPULATION_FUTURE, ct.POPULATION_EXCLUDED]}
    stat_labels = {ct.POPULATION_PAID: "Payées à la clôture",
                   ct.POPULATION_UNPAID: "Impayées à la clôture",
                   ct.POPULATION_FUTURE: "Factures futures (fenêtre)",
                   ct.POPULATION_EXCLUDED: "Exclues"}
    rows = [{"Population": stat_labels.get(k, k), "Factures": v}
            for k, v in stat.items() if v > 0]
    rows.append({"Population": "Total historique à la clôture", "Factures": len(cl)})
    print(table_html(pd.DataFrame(rows)))
    print()

    p = pred.copy()
    p["Predicted_Delay_Days"] = pd.to_numeric(p["Predicted_Delay_Days"], errors="coerce")
    p["Q25_Delay"] = pd.to_numeric(p["Q25_Delay"], errors="coerce")
    p["Q75_Delay"] = pd.to_numeric(p["Q75_Delay"], errors="coerce")
    p = p.merge(cl[["Invoice_ID", "Amount"]], on="Invoice_ID", how="left")
    p["Amount"] = pd.to_numeric(p["Amount"], errors="coerce")
    unpaid = p[p["Prediction_Status"] == ct.STATUS_PREDICTED_UNPAID].copy()
    s = res["summary"]
    agg = {
        "Impayées prédites (n)": len(unpaid),
        "Délai attendu — moyenne (j)": round(float(s.get("mean_predicted_delay", unpaid["Predicted_Delay_Days"].mean())), 1),
        "Délai attendu — médiane (j)": round(float(s.get("median_predicted_delay", unpaid["Predicted_Delay_Days"].median())), 1),
        "Q25 médian (j)": round(float(unpaid["Q25_Delay"].median()), 0),
        "Date de paiement médiane prévue": pd.to_datetime(unpaid["Predicted_Payment_Date"]).median().date(),
        "Encours impayé (montant)": round(float(unpaid["Amount"].sum()), 0),
    }
    print(table_html(pd.DataFrame({"Mesure": list(agg), "Valeur": list(map(str, agg.values()))})))

    top = (unpaid.sort_values("Amount", ascending=False)
           .head(8)[["Invoice_Date", "Customer", "Amount", "Predicted_Delay_Days",
                     "Predicted_Payment_Date", "Q25_Delay", "Q75_Delay"]].rename(columns={
              "Invoice_Date": "Émis le", "Customer": "Client",
              "Amount": "Montant", "Predicted_Delay_Days": "Délai prévu (j)",
              "Predicted_Payment_Date": "Paiement prévu le", "Q25_Delay": "Q25 (j)",
              "Q75_Delay": "Q75 (j)"}))
    top["Émis le"] = pd.to_datetime(top["Émis le"]).dt.date
    top["Paiement prévu le"] = pd.to_datetime(top["Paiement prévu le"]).dt.date
    print("\nImpayées à plus fort encours (exemple) :")
    print(table_html(top))
    return res


# ---------------------------------------------------------------------------
# Partie B — performance historique comparée
# ---------------------------------------------------------------------------
def perf_models(pred_paid, risk_all):
    """MAE/MedAE poolées, gain vs BD, plis gagnants, C-index, IC95 client."""
    models = [
        ("Baseline_Globale", "BG", "Médiane globale (production d'origine)"),
        ("Baseline_Moyenne_Client", "BM", "Moyenne client"),
        ("Baseline_Mediane_Client (BD)", "BD", "Hybride médiane client — PRODUCTION"),
        ("Cox Q50", "Q50_Cox", "Cox PH"),
        ("Weibull Q50", "Q50_Weibull", "Accelerated failure time"),
        ("LogNormal Q50", "Q50_LogNormal", "Accelerated failure time"),
        ("LogLogistic Q50", "Q50_LogLogistic", "Accelerated failure time"),
        ("RSF Q50", "Q50_RSF", "Random Survival Forest"),
    ]
    out = []
    dur = pd.to_numeric(pred_paid["Duration"], errors="coerce").to_numpy(float)
    bd = pd.to_numeric(pred_paid["BD"], errors="coerce").to_numpy(float)
    mae_b, _ = fp.pooled_mae(dur, bd)
    for label, col, desc in models:
        x = pd.to_numeric(pred_paid[col], errors="coerce").to_numpy(float)
        mae, n = fp.pooled_mae(dur, x)
        ae = np.abs(x - dur)
        medae = float(np.nanmedian(ae)) if n else np.nan
        gain = 100.0 * (mae_b - mae) / mae_b if mae_b > 0 else np.nan
        # plis gagnants vs BD
        wins = 0
        nfold = 0
        for _, g in pred_paid.groupby("Fold"):
            mf, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                                  pd.to_numeric(g[col], errors="coerce").to_numpy(float))
            bf, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                                  pd.to_numeric(g["BD"], errors="coerce").to_numpy(float))
            if np.isfinite(mf) and np.isfinite(bf):
                nfold += 1
                wins += int(mf < bf)
        win_rate = wins / nfold if nfold else np.nan
        # C-index (toutes lignes test, censure comprise) — score = -hazard
        # pour que plus grand = survie plus longue (convention lifelines)
        cidx = np.nan
        risk_col = "Risk_" + col[len("Q50_"):] if col.startswith("Q50_") else None
        if risk_col and risk_col in risk_all.columns:
            try:
                from lifelines.utils import concordance_index
                score = -pd.to_numeric(risk_all[risk_col], errors="coerce").to_numpy(float)
                cidx = round(float(concordance_index(
                    pd.to_numeric(risk_all["Duration"], errors="coerce").to_numpy(float),
                    score,
                    pd.to_numeric(risk_all["Event"], errors="coerce").to_numpy(int))), 3)
            except Exception:
                cidx = np.nan
        # IC95 bootstrap client de la différence (model - BD)
        ci = fp.diff_mae_ci(pred_paid, col, "BD", n_boot=200, seed=SEED)
        out.append({"Modèle": label, "N": int(n), "MAE (j)": round(mae, 2),
                    "MedAE (j)": round(medae, 1) if np.isfinite(medae) else np.nan,
                    "Gain vs BD (%)": round(gain, 2) if np.isfinite(gain) else np.nan,
                    "Plis gagnants": f"{wins}/{nfold}",
                    "C-index (>0.5)": cidx,
                    "IC95 diff (j)": (f"[{ci['ci_lo']:.1f} ; {ci['ci_hi']:.1f}]"
                                      if np.isfinite(ci["ci_lo"]) else "n/a"),
                    "Description": desc})
    return pd.DataFrame(out)


def perf_folds(pred_paid):
    cols = {"BD": "PRODUCTION (j)", "Q50_Cox": "Cox (j)",
            "Q50_RSF": "RSF (j)", "Q50_Weibull": "Weibull (j)"}
    rows = []
    for f, g in pred_paid.groupby("Fold"):
        year = int(pd.to_datetime(g["Invoice_Date"]).dt.year.max())
        row = {"Pli": f"{year}", "N": len(g)}
        for col, label in cols.items():
            mf, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                                  pd.to_numeric(g[col], errors="coerce").to_numpy(float))
            row[label] = round(mf, 1) if np.isfinite(mf) else np.nan
        bd_m, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                                pd.to_numeric(g["BD"], errors="coerce").to_numpy(float))
        rsf_m, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                                 pd.to_numeric(g["Q50_RSF"], errors="coerce").to_numpy(float))
        row["RSF vs PROD (%)"] = round(100.0 * (bd_m - rsf_m) / bd_m, 1) if np.isfinite(bd_m) else np.nan
        rows.append(row)
    return pd.DataFrame(rows)


def main():
    pd.set_option("display.width", 200)
    pd.set_option("display.max_columns", 50)
    hist = pd.read_parquet(DATA)
    res = predict_now(hist)

    section("B. PERFORMANCE HISTORIQUE — WALKFORWARD 8 PLIS (2019-2026)")
    wf = pd.read_parquet(WALKFORWARD)
    pred_paid = wf[wf["Event"].eq(1)].copy()
    print(f"Observations payées poolées : {len(pred_paid)} | plis : {pred_paid['Fold'].nunique()}")

    perf = perf_models(pred_paid, wf)
    print("\nTableau de comparaison (MAE poolée = convention du projet) :")
    print(table_html(perf))

    print("\nDétail par pli (MAE poolée par pli) :")
    print(table_html(perf_folds(pred_paid)))

    # garde-fou anti-régression
    bd = perf[perf["Modèle"].eq("Baseline_Mediane_Client (BD)")].iloc[0]
    assert float(bd["MAE (j)"]) <= 22.5, "régression de la MAE de la production détectée"
    print("\nGarde-fou OK : MAE du modèle de production =", bd["MAE (j)"], "j (<= 22,5 j).")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()