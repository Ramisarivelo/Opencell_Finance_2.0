# -*- coding: utf-8 -*-
"""Backtesting des définitions de montant sur la validation walk-forward.

Le montant intervient comme prédicteur (``Amount`` et ``Amount_log``) dans le
pipeline ``prediction.final_pipeline``. Ce script rejoue la validation
temporelle complète (8 plis 2019-2026) avec chacune des définitions de montant
produites par la préparation, puis mesure l'impact sur les erreurs de délai de
paiement. Les pondérations « par montant » utilisent la règle retenue
(``Amount`` du jeu de données) pour que les définitions soient comparables.

Artefacts (dans ``data/outputs/amount_audit``) :
- ``backtest_<definition>_pred.parquet``        prédictions poolées
- ``backtest_<definition>_fold_metrics.csv``    métriques par pli
- ``amount_backtest_pooled.csv``                tous poolés, en sortie standard
- ``amount_backtest_summary.json``              synthèse + état « avant »

Avec ``--refresh-cache``, la définition retenue réécrit aussi les artefacts de
``data/outputs/optimisation`` lus par ``notebooks/09_prediction_performance.py``.

Exécution (racine ``analyses`` ou dépôt) :
    python -X utf8 analyses/tools/compare_amount_definitions.py
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import final_pipeline as fp          # noqa: E402

DATASET = ROOT / "data" / "processed" / "survival_dataset.parquet"
AUDIT_DIR = ROOT / "data" / "outputs" / "amount_audit"
BACKUP_DIR = ROOT / "data" / "outputs" / "amount_audit_before" / "optimisation"
OPTIM_DIR = ROOT / "data" / "outputs" / "optimisation"

RETENUE = "invoice_unique"

DEFINITIONS = {
    "raw_sum": ("Amount_raw_sum",
                "Somme du panneau (ancien Amount, ~31x trop élevée)"),
    "invoice_unique": ("Amount",
                       "Règle retenue : lignes de facture distinctes"),
    "max_line": ("Amount_max_line", "Plus grand poste de facture"),
    "median_line": ("Amount_median_line", "Médiane des postes de facture"),
}

MODELS = [
    ("BD", "Baseline_Mediane_Client (production)"),
    ("BG", "Baseline_Globale"),
    ("BM", "Baseline_Moyenne_Client"),
    ("Q50_Cox", "Cox PH"),
    ("Q50_Weibull", "Weibull AFT"),
    ("Q50_LogNormal", "LogNormal AFT"),
    ("Q50_LogLogistic", "LogLogistic AFT"),
    ("Q50_RSF", "Random Survival Forest"),
]


def load_dataset() -> pd.DataFrame:
    df = pd.read_parquet(DATASET)
    for c in ["Invoice_Date", "Date_Paid", "Data_Cutoff_Date"]:
        if c in df.columns:
            df[c] = pd.to_datetime(df[c], errors="coerce")
    return df


def pooled_metrics(pred_df: pd.DataFrame, weights: pd.Series | None) -> pd.DataFrame:
    """MAE / MedAE / RMSE / biais / MAE pondérée par montant, poolés sur plis."""
    paid = pred_df[pred_df["Event"] == 1].copy()
    dur = pd.to_numeric(paid["Duration"], errors="coerce")
    # ``weights`` est indexé par Invoice_ID : les plis ne conservent pas l'index source.
    w = None
    if weights is not None:
        w = (pd.to_numeric(weights.reindex(paid["Invoice_ID"].to_numpy()), errors="coerce")
             .fillna(0.0).clip(lower=0.0).to_numpy(float))
    rows = []
    for col, label in MODELS:
        if col not in paid.columns:
            continue
        yhat = pd.to_numeric(paid[col], errors="coerce")
        ok = yhat.notna() & dur.notna()
        if not ok.any():
            continue
        err = (yhat[ok] - dur[ok]).to_numpy(float)
        abs_err = np.abs(err)
        ww = w[ok.to_numpy()] if w is not None else np.ones_like(err)
        wsum = float(ww.sum())
        rows.append({
            "Model": col, "Libelle": label, "n": int(ok.sum()),
            "MAE": float(abs_err.mean()),
            "MedAE": float(np.median(abs_err)),
            "RMSE": float(np.sqrt((err ** 2).mean())),
            "Bias": float(err.mean()),
            "MAE_ponderee_montant": (float((abs_err * ww).sum() / wsum)
                                     if wsum > 0 else np.nan),
            "Pct_Within_15d": float((abs_err <= 15).mean()),
        })
    return pd.DataFrame(rows)


def run_definition(df: pd.DataFrame, name: str, weights: pd.Series) -> dict:
    col, label = DEFINITIONS[name]
    if col not in df.columns:
        raise KeyError(f"colonne absente du jeu de données : {col}")
    t0 = time.time()
    df_v = df.copy()
    df_v["Amount"] = pd.to_numeric(df_v[col], errors="coerce")
    res = fp.run_walkforward(df_v, verbose=False)
    elapsed = time.time() - t0
    pred = res["pred_df"]
    pooled = pooled_metrics(pred, weights)
    fold_metrics = pd.DataFrame(res["fold_metrics"])
    print(f"[{name}] {elapsed:.1f} s | poolés : "
          f"{', '.join(f'{r.Model}={r.MAE:.2f}' for r in pooled.itertuples())}",
          flush=True)
    return {"name": name, "label": label, "colonne": col, "temps_s": round(elapsed, 1),
            "pred": pred, "pooled": pooled, "fold_metrics": fold_metrics}


def avant_metrics(weights: pd.Series) -> pd.DataFrame:
    """Métriques de l'état d'avant-correction (prédictions sauvegardées).

    Les pondérations sont celles de la règle retenue, pour que l'avant et l'après
    soient comparables ; sans cela la pondération elle-même masquerait l'effet.
    """
    path = BACKUP_DIR / "T2_walkforward_pred.parquet"
    if not path.exists():
        return pd.DataFrame()
    pred = pd.read_parquet(path)
    return pooled_metrics(pred, weights)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--definitions", nargs="*", default=list(DEFINITIONS))
    ap.add_argument("--refresh-cache", action="store_true",
                    help="réécrit les artefacts data/outputs/optimisation pour la "
                         "définition retenue (requis par notebooks/09_*.py)")
    args = ap.parse_args()

    AUDIT_DIR.mkdir(parents=True, exist_ok=True)
    df = load_dataset()
    # Pondération fixe : la règle retenue, indexée par identifiant de facture.
    weights = pd.to_numeric(df["Amount"], errors="coerce")
    weights.index = df["Invoice_ID"]
    print(f"Jeu de données : {df.shape[0]} lignes | "
          f"Amount (règle retenue) = {weights.sum():,.0f} | "
          f"définitions : {', '.join(args.definitions)}", flush=True)

    results = []
    for name in args.definitions:
        results.append(run_definition(df, name, weights))

    pooled_rows, fold_frames = [], []
    for r in results:
        p = r["pooled"].copy()
        p.insert(0, "Definition", r["name"])
        p.insert(1, "Libelle_definition", r["label"])
        pooled_rows.append(p)
        f = r["fold_metrics"].copy()
        f.insert(0, "Definition", r["name"])
        fold_frames.append(f)
        r["pred"].to_parquet(AUDIT_DIR / f"backtest_{r['name']}_pred.parquet", index=False)
        f.to_csv(AUDIT_DIR / f"backtest_{r['name']}_fold_metrics.csv", index=False)

    pooled_all = pd.concat(pooled_rows, ignore_index=True)
    pooled_all.to_csv(AUDIT_DIR / "amount_backtest_pooled.csv", index=False)

    piv = pooled_all.pivot_table(index="Model", columns="Definition",
                                 values=["MAE", "MAE_ponderee_montant", "Bias"])
    print("\n=== MAE poolée (jours) par définition de montant ===")
    print(piv["MAE"].round(3).to_string())
    print("\n=== MAE pondérée par montant (jours) ===")
    print(piv["MAE_ponderee_montant"].round(3).to_string())
    print("\n=== Biais (jours, prédit - observé) ===")
    print(piv["Bias"].round(3).to_string())

    avant = avant_metrics(weights)
    if not avant.empty:
        print("\n=== État d'avant-correction (Amount = somme du panneau) ===")
        print(avant.set_index("Model")[["n", "MAE", "MAE_ponderee_montant", "Bias"]]
              .round(3).to_string())

    # Contrôle : la définition « raw_sum » doit reproduire l'état d'avant.
    controle = None
    if not avant.empty:
        cur = pooled_all[pooled_all["Definition"] == "raw_sum"].set_index("Model")
        common = [m for m in cur.index if m in set(avant["Model"])]
        if common:
            delta = (cur.loc[common, "MAE"] - avant.set_index("Model").loc[common, "MAE"]).abs()
            controle = {"modeles": common,
                        "ecart_mae_max_jours": float(delta.max()),
                        "identique_au_tolerant_1e-6": bool(delta.max() < 1e-6)}
            print(f"\nContrôle raw_sum vs avant : écart MAE max = {delta.max():.6f} j "
                  f"(identique = {controle['identique_au_tolerant_1e-6']})")

    if args.refresh_cache:
        keep = next(r for r in results if r["name"] == RETENUE)
        OPTIM_DIR.mkdir(parents=True, exist_ok=True)
        keep["pred"].to_parquet(OPTIM_DIR / "T2_walkforward_pred.parquet", index=False)
        keep["fold_metrics"].to_csv(OPTIM_DIR / "T2_walkforward_fold_metrics.csv", index=False)
        fmd = keep["fold_metrics"]
        bd = fmd[fmd["Model"] == "Baseline_Mediane_Client"]
        pooled_bd = float(keep["pooled"].set_index("Model").loc["BD", "MAE"])
        naive = float(bd["MAE"].mean()) if len(bd) else float("nan")
        pm = {"pooled_mae_bd": pooled_bd, "mean_of_fold_mae_bd": naive,
              "delta": pooled_bd - naive}
        (OPTIM_DIR / "T2_pooled.json").write_text(
            json.dumps(pm, ensure_ascii=False, indent=2), encoding="utf8")
        print(f"\nCache optimisation rafraîchi ({RETENUE}) : {pm}")

    summary = {
        "regle_retenue": RETENUE,
        "definitions": {k: {"colonne": v[0], "libelle": v[1]}
                        for k, v in DEFINITIONS.items()},
        "ponderation": "Amount du jeu de données (règle retenue), identique pour "
                       "toutes les définitions",
        "n_lignes": int(len(df)),
        "n_evenements_pooles": int((results[0]["pred"]["Event"] == 1).sum()),
        "par_definition": {
            r["name"]: {"temps_s": r["temps_s"],
                        "mae": {row.Model: round(row.MAE, 4) for row in r["pooled"].itertuples()},
                        "mae_ponderee": {row.Model: round(row.MAE_ponderee_montant, 4)
                                         for row in r["pooled"].itertuples()},
                        "biais": {row.Model: round(row.Bias, 4)
                                  for row in r["pooled"].itertuples()}}
            for r in results},
        "avant_correction": (None if avant.empty else
                             {row.Model: {"mae": round(row.MAE, 4),
                                          "mae_ponderee": round(row.MAE_ponderee_montant, 4),
                                          "biais": round(row.Bias, 4)}
                              for row in avant.itertuples()}),
        "controle_raw_sum_vs_avant": controle,
        "cache_optimisation_rafraichi": bool(args.refresh_cache),
    }
    (AUDIT_DIR / "amount_backtest_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2, default=str), encoding="utf8")
    print(f"\nArtefacts écrits dans {AUDIT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
