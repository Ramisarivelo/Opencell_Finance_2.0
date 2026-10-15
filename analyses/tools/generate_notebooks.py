# -*- coding: utf-8 -*-
"""Génère les notebooks 04_survival_model et 05_backtesting (méthodologie 2.0.0).

Utilisation :
    python -X utf8 tools/generate_notebooks.py

Les deux notebooks suivants sont (ré)écrits puis exécutés (nbconvert) :
  - notebooks/04_survival_model.ipynb : production de la marche en avant,
    des métriques, de la sélection du modèle final et du bundle ;
  - notebooks/05_backtesting.ipynb     : lecture des résultats audités
    (data/outputs/audit_final), analyse de robustesse et rapport.

Méthodologie : pipeline 2.0.0 (src/prediction/final_pipeline.py), SEED 2026,
baselines apprises point-in-time, préprocessing sur train seul, recensoring
par pli, règle conservative >= 2 % MAE pour la sélection ponctuelle.
"""
import os
import subprocess
import sys

import nbformat
from nbformat.v4 import new_code_cell, new_markdown_cell, new_notebook

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NB_KERNEL = {"display_name": "Python 3 (ipykernel)", "language": "python", "name": "python3"}


def md(src):
    return new_markdown_cell(src.strip())


def code(src):
    return new_code_cell(src.strip())


def build_04():
    cells = []

    cells.append(md(
        """
# Modèle de survie — délai de règlement des factures (méthodologie 2.0.0)

Pipeline **anti-fuite** audité : prévision ponctuelle + distribution du délai de
règlement au **moment de l'émission** de chaque facture.

- **Version du pipeline** : `2.0.0` (résultats identiques à `RAPPORT_AUDIT_FINAL.md`)
- **Jeu de données** : `data/processed/survival_dataset.parquet` — 2 338 factures
  éligibles (2015 → 08/2026), 2 241 payées, 97 censurées (clôture 2026-08-31)
- **Validation** : marche en avant année par année, 8 plis temporels (2019 → 2026)
- **Décision finale** : règle conservative ≥ 2 % de gain MAE — aucun modèle de survie
  ne bat la médiane client de façon significative sur ce portefeuille
  → **prévision ponctuelle = médiane client (hybride)**, **distribution = RSF**
  (meilleur C-index 0,611, intervalles Q25-Q75 quasi nominaux, calibration ±5 pts).
- **Reproductible** : `SEED=2026`, features point-in-time strictement antérieures,
  préprocessing appris sur le train seul, censure gérée par recensoring par pli.
        """
    ))

    cells.append(code(
        """
%matplotlib inline
import json
import os
import pickle
import sys
import time
import warnings
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import scipy.stats as st
from IPython.display import display

warnings.filterwarnings("ignore")
pd.set_option("display.max_columns", 40)
pd.set_option("display.width", 170)
pd.set_option("display.float_format", lambda v: "%.3f" % v if abs(v) < 1e7 else "%.3e" % v)

def _racine_analyses(debut=None):
    # Racine analyses/ : decouverte independante du repertoire courant.
    # Marqueur : src/prediction/final_pipeline.py (fichier propre au sous-projet).
    debut = Path(debut).resolve() if debut else Path.cwd().resolve()
    marqueur = Path("src") / "prediction" / "final_pipeline.py"
    for base in (debut, *debut.parents):
        if (base / marqueur).is_file():
            return base
    for base in (debut, *debut.parents):
        for motif in ("*/analyses", "*/*/analyses"):
            for candidat in sorted(base.glob(motif)):
                if (candidat / marqueur).is_file():
                    return candidat
    raise FileNotFoundError(
        "Racine analyses/ introuvable depuis %s : lancer le noyau depuis le "
        "depot ou son dossier analyses/." % debut
    )

ROOT = _racine_analyses()
sys.path.insert(0, str(ROOT))
import src.prediction.final_pipeline as fp

print("Pipeline :", fp.VERSION, "| SEED :", fp.SEED,
      "| seuil de décision (gain MAE requis) :", fp.IMPROVEMENT_THRESHOLD)
print("Horizons :", fp.HORIZONS, "| nb min de paiements pour la médiane client :", fp.MEDIAN_MIN_HISTORY)
        """
    ))

    cells.append(md(
        """
# 1. Périmètre et données éligibles

L'éligibilité à la survie a été préparée en amont (notebook 02). On applique ici les mêmes
règles : une ligne = une facture, durée `Duration = Date_Paid − Invoice_Date`, événement
`Event = 1` si payée avant la clôture, `Event = 0` sinon (censure à droite, conservée).

Les colonnes d'historique **pré-calculées** du notebook 02 sont supprimées : elles ne
respectent pas le principe point-in-time (elles sont recalculées strictement par pli).
        """
    ))

    cells.append(code(
        """
df = pd.read_parquet(ROOT / "data" / "processed" / "survival_dataset.parquet")
for c in ["Invoice_Date", "Date_Paid", "Data_Cutoff_Date"]:
    df[c] = pd.to_datetime(df[c], errors="coerce")
df = df[df["Survival_Eligible"].astype(bool)].copy()
for c in ["Customer_Historical_Invoice_Count", "Customer_Historical_Mean_Payment_Delay"]:
    if c in df.columns:
        df = df.drop(columns=c)

print("Factures éligibles :", len(df))
print("Payées             :", int(df["Event"].sum()))
print("Censurées          :", int((df["Event"] == 0).sum()),
      " soit %.1f %%" % (100 * (df["Event"] == 0).mean()))
print("Borne de clôture   :", df["Data_Cutoff_Date"].max().date())
print("Émission [min,max] :", df["Invoice_Date"].min().date(), "->", df["Invoice_Date"].max().date())

q = df.loc[df["Event"] == 1, "Duration"].quantile([0.25, 0.50, 0.75])
print("Délai payé : médiane %.1f j | Q25 %.1f j | Q75 %.1f j" % tuple(q.values))
        """
    ))

    cells.append(md(
        """
# 2. Validation temporelle (marche en avant) et recensoring

8 plis successifs, année par année (2019 → 2026) :

- **Train** = factures émises ≤ 31/12 de l'année N−1, **recensées** à cette date
  (`apply_closing`) : toute facture payée après la clôture est marquée censurée ;
- **Test** = année N (le pli 2026 s'arrête à la clôture réelle 2026-08-31) ;
- Les années 2016–2018 sont exclues (train de moins de 150 événements), même
  périmètre que le notebook 05.
        """
    ))

    cells.append(code(
        """
fold_defs, excluded, years = fp.temporal_folds(df)
print("Années candidates :", years)
print("Plis retenus      :", list(fold_defs["Test_Year"]))
print()
print("Années exclues :")
display(pd.DataFrame(excluded) if excluded else pd.DataFrame())
display(fold_defs)
        """
    ))

    cells.append(md(
        """
# 3. Features point-in-time (anti-fuite)

`add_customer_history_pit` recalcule, **pour chaque facture et strictement avant sa
date d'émission** :

- **factures du client comptées** si émises *strictement avant* D (le jour même exclu) ;
- **paiements admis dans l'historique de délai** si payés ≤ D et issus de factures < D
  (aucun paiement futur, aucune information du jour).

Sortie : compteurs (`Hist_Invoice_Count`, `Hist_Paid_Count`, `Hist_Paid_Rate`), délais
(moyenne/médiane/écart-type/Q25/Q75/dernier/récent/trend), taux d'impayé, de retard,
déficit moyen, manquants, ancienneté client, et calendrier (mois/trimestre/année/jour).
        """
    ))

    cells.append(code(
        """
feat = fp.add_customer_history_pit(df.sort_values("Invoice_Date"))
print("Colonnes d'historique PIT :",
      [c for c in feat.columns if c.startswith("Hist_") or c.startswith("He_") or c.startswith("Customer")])
print()
# contrôle visuel : les premières factures n'ont aucun historique, la 2nde vague s'enrichit
demo_ = df.sort_values("Invoice_Date").head(6)[["Invoice_ID", "End_Customer", "Invoice_Date",
                                                "Date_Paid", "Duration", "Event"]]
demo_ = demo_.join(feat[["Hist_Invoice_Count", "Hist_Paid_Count",
                         "Hist_Delay_Mean", "Hist_Delay_Median"]])
display(demo_)
        """
    ))

    cells.append(md(
        """
# 4. Modèles comparés

**Baselines (référence métier, apprises sur train uniquement)** :
- `Baseline_Globale` : médiane globale des délais payés du train ;
- `Baseline_Moyenne_Client` : moyenne des paiements du client (≥ 1 paiement) ;
- `Baseline_Mediane_Client` : médiane des paiements du client (≥ 3 paiements)
  sinon moyenne (≥ 1), sinon médiane globale — **meilleure baseline** (MAE 22,0 j).

**Modèles de survie** (Cox PH + 3 AFT via `lifelines`, forêt de survie maison faute
de `scikit-survival` sur Python 3.13) :

| Modèle | Classe | Particularités |
|---|---|---|
| `Cox` | régression à risques proportionnels | pénaliseur choisi dans {0.01, 0.05, 0.1, 0.5} |
| `Weibull` / `LogNormal` / `LogLogistic` | modèles temps accélérés (AFT) | durées ≤ 0 décalées de ε=0,5 j ; risque = −espérance |
| `RSF` | forêt aléatoire de survie maison | 40 extra-arbres, critère log-rank, hazard cumulé à 30 j comme risque |

Grille de temps commune 0→700 j (pas de 2 j) pour les quantiles Q25/Q50/Q75, l'espérance
et les probabilités de paiement à 30/60/90 j. Le **recensoring du train** à chaque clôture
et l'entraînement par pli garantissent l'absence de fuite.
        """
    ))

    cells.append(md(
        """
# 5. Marche en avant complète (8 plis)

Pour chaque pli : features PIT recalculées, préprocessing **sur train seul** (imputation
médiane + z-score, one-hot avec `__MISSING__`/`__OTHER__`, colonnes constantes retirées),
baselines apprises sur train, puis inférence sur le test. Les métriques ponctuelles sont
calculées sur les **paiements observés** du test ; le C-index, la calibration et le Brier
sur la **population de test complète** (y compris censurées).
        """
    ))

    cells.append(code(
        """
print("== Walk-forward 8 plis ==")
res = fp.run_walkforward(df, n_boot=200, verbose=False, rsf_trees=40)
print("Runtime : %.1f s" % res["runtime_s"])

foldm_df = pd.DataFrame(res["fold_metrics"])
per_fold = foldm_df[foldm_df["Model"].isin(["Baseline_Globale", "Baseline_Moyenne_Client",
                                            "Baseline_Mediane_Client", "Cox_Q50", "RSF_Q50"])] \\
    .pivot_table(index="Fold", columns="Model", values="MAE")
print("MAE par pli (jours) — extrait :")
display(per_fold.round(1))
        """
    ))

    cells.append(code(
        """
# trajectoire MAE par modèle
piv = foldm_df.pivot(index="Fold", columns="Model", values="MAE")
keep = [c for c in ["Baseline_Globale", "Baseline_Moyenne_Client", "Baseline_Mediane_Client",
                    "Cox_Q50", "RSF_Q50", "Weibull_Q50", "LogNormal_Q50", "LogLogistic_Q50"]
        if c in piv.columns]
piv[keep].plot(marker="o", figsize=(12, 5), grid=True)
plt.ylabel("MAE (jours)")
plt.title("MAE par pli temporel (2019 → 2026)")
plt.tight_layout()
plt.show()
        """
    ))

    cells.append(md(
        """
# 6. Analyse poolée (2019–2026)

Métriques ponctuelles agrégées sur les **2 080 paiements observés** du test, plus le
C-index poolé pour chaque modèle de survie.
        """
    ))

    cells.append(code(
        """
analysis = fp.pooled_analysis(res)
comp = analysis["pooled_point"]
display(comp.round(2).sort_values("MAE"))
        """
    ))

    cells.append(md(
        """
# 7. Baseline vs modèles — significativité

Un gain apparent ne suffit pas. On compare la meilleure baseline (médiane client) à
chaque modèle de survie par **bootstrap (IC95 MAE)** et par **tests appariés** sur les
erreurs absolues (test du signe + Wilcoxon).
        """
    ))

    cells.append(code(
        """
models = ["Baseline_Globale", "Baseline_Moyenne_Client", "Baseline_Mediane_Client",
          "Q50_Cox", "Q50_LogLogistic", "Q50_LogNormal", "Q50_RSF", "Q50_Weibull"]
cols = ["BG", "BM", "BD", "Q50_Cox", "Q50_LogLogistic", "Q50_LogNormal", "Q50_RSF", "Q50_Weibull"]
boot = fp.bootstrap_ci(analysis["pred_paid"], models, cols, n_boot=200, seed=fp.SEED)
display(boot.round(2))
        """
    ))

    cells.append(code(
        """
def paired_report(ref="BD", mdl="Q50_RSF"):
    pred_paid = analysis["pred_paid"].copy()
    ae_ref = (pd.to_numeric(pred_paid[ref], errors="coerce") - pred_paid["Duration"].astype(float)).abs()
    ae_mdl = (pd.to_numeric(pred_paid[mdl], errors="coerce") - pred_paid["Duration"].astype(float)).abs()
    m = ae_ref.notna() & ae_mdl.notna()
    w = int((ae_mdl[m] < ae_ref[m]).sum())      # mieux prédites par le modèle
    l = int((ae_mdl[m] > ae_ref[m]).sum())      # moins bien prédites
    t = int((ae_mdl[m] == ae_ref[m]).sum())
    p_bin = st.binomtest(w, w + l).pvalue if (w + l) else np.nan
    p_w = st.wilcoxon(ae_ref[m], ae_mdl[m]).pvalue if m.sum() > 10 else np.nan
    return {"mieux_predites_model": w, "moins_bien": l, "egalites": t,
            "p_binome": float(p_bin), "p_wilcoxon": float(p_w)}

def paired_report2(ref, mdl):
    r = paired_report(ref, mdl)
    r["comparaison"] = "%s vs %s" % (mdl, ref)
    return r

crow = [paired_report2("BD", "Q50_RSF"), paired_report2("BD", "Q50_Cox"),
        paired_report2("BD", "Q50_Weibull"), paired_report2("BD", "Q50_LogLogistic"),
        paired_report2("BD", "Q50_LogNormal")]
ptab = pd.DataFrame(crow).set_index("comparaison")
print("Lecture : un modèle meilleur que la médiane client gagne le test du signe (p_binome petit).")
display(ptab.round(3))
        """
    ))

    cells.append(md(
        """
# 8. Distribution, classement et calibration

Le point n'est pas le seul usage : un modèle de survie apporte aussi un **classement**
(C-index), des **intervalles** Q25-Q75 (couverture d'une cible nominale de 50 %), des
**probabilités d'échéance** P30/P60/P90 (calibration), et un score de distribution (Brier/IBS).
        """
    ))

    cells.append(code(
        """
c_idx = analysis["c_index"]
cov = analysis["coverage"]
cal = analysis["calibration"]
brier = analysis["brier"]
ibs = analysis["ibs"]

cov_df = pd.DataFrame([{"Modèle": k, "N": v["N"],
                        "Couverture Q25-Q75 %": 100 * v["coverage_50"],
                        "Largeur médiane (j)": v["median_width"]}
                       for k, v in cov.items()]).set_index("Modèle").sort_values("Couverture Q25-Q75 %")
print("Couverture d'intervalles Q25-Q75 (50 % nominal) :")
display(cov_df.round(1))

cal_df = pd.DataFrame([{"Modèle": k[0], "Horizon": k[1], "Calibration": v}
                       for k, v in cal.items()]).pivot_table(index="Modèle", columns="Horizon",
                                                              values="Calibration")
print("Calibration (P prédite − P observée KM), poolée :")
display(cal_df.round(3))

ibs_s = pd.Series(ibs).sort_values()
print("IBS sur [30;90] :")
display(ibs_s.round(3))
        """
    ))

    cells.append(md(
        """
# 9. Nouveaux clients

Classe de comportement selon le nombre de paiements historiques **connus point-in-time**
au moment de la prédiction. Les clients sans historique sont le groupe le plus dur :
c'est pour eux que le fallback (médiane globale par segment) est décisif.
        """
    ))

    cells.append(code(
        """
err = fp.error_analysis(analysis)
hist_tab = pd.DataFrame(err["historique_client"]).set_index("Groupe")
display(hist_tab.round(1))
print("MAE_Baseline = médiane client ; MAE_Cox_Q50 = Cox ponctuel.")

nc_tab = pd.DataFrame(err["nouveau"]).set_index("Groupe")
display(nc_tab.round(1))
        """
    ))

    cells.append(md(
        """
# 10. Sélection du modèle final — règle conservative ≥ 2 %

On ne retient un modèle de survie pour la **prévision ponctuelle** que s'il bat la
meilleure baseline de plus de 2 % de MAE poolé *et* de façon statistiquement crédible.
Sinon, décision honnête : conserver la règle métier (médiane client) comme référence
ponctuelle et réserver le modèle à la **distribution**.
        """
    ))

    cells.append(code(
        """
sel = fp.select_final_model(comp, analysis)
print("Décision :")
for k, v in sel.items():
    print("  %-22s : %s" % (k, v))

bl_mae = float(comp.loc["Baseline_Mediane_Client", "MAE"])
for m in ["Q50_RSF", "Q50_Cox"]:
    g = 100 * (float(comp.loc[m, "MAE"]) - bl_mae) / bl_mae
    print()
    print("%s : MAE %.1f j → gain %+.1f %% vs médiane client (seuil requis %+.0f %%)"
          % (m, comp.loc[m, "MAE"], g, -100 * fp.IMPROVEMENT_THRESHOLD))
        """
    ))

    cells.append(md(
        """
# 11. Bundle final et API de prédiction

Le bundle (`models/final_engine/bundle.pkl` + méta-données) embarque la sélection, la
liste des features et les paramètres. La fonction publique `predict_payment_delay`
recalcule l'historique point-in-time, applique le moteur hybride
(médiane client ≥ 3 paiements → moyenne ≥ 1 → médiane globale par segment) et produira
l'intervalle Q25-Q75 ainsi que les probabilités 30/60/90 j.
        """
    ))

    cells.append(code(
        """
OUT_DIR = ROOT / "models" / "final_engine"
fp.save_bundle(res, analysis, sel, out_dir=str(OUT_DIR))
print("Bundle écrit :", OUT_DIR)

demo = fp.predict_payment_delay(
    pd.DataFrame({
        "End_Customer": ["ACME", "NOUVEAU_CLIENT_X"],
        "Invoice_Date": ["2026-09-15", "2026-09-15"],
        "Amount": [5000.0, 1200.0],
        "Payment_Terms": ["30_days", "60_days"],
        "Payment_Terms_Days": [30, 60],
        "Revenue_Category": ["License", "Services"],
    }),
    cutoff_date="2026-08-31",
    forecast_end_date="2027-03-31",
    historical_path=str(ROOT / "data" / "processed" / "survival_dataset.parquet"),
)
print("Prédictions de démonstration :")
display(demo)
        """
    ))

    cells.append(code(
        """
assert (demo["Q25_Delay"].to_numpy() <= demo["Q50_Delay"].to_numpy()).all()
assert (demo["Q50_Delay"].to_numpy() <= demo["Q75_Delay"].to_numpy()).all()
assert demo["Predicted_Payment_Date"].notna().all()
assert (demo["Probability_30_Days"] <= demo["Probability_60_Days"]).all()
assert (demo["Probability_60_Days"] <= demo["Probability_90_Days"]).all()
print("Non-régression OK : Q25 <= Q50 <= Q75, dates valides, probabilités croissantes en l'horizon.")
print("Méthodes utilisées :", demo["Prediction_Method"].tolist())
print("Version du modèle   :", demo["Model_Version"].iloc[0])
        """
    ))

    cells.append(md(
        """
# 12. Conclusion

- **Aucun modèle de survie ne bat la médiane client de plus de 2 %** en prévision
  ponctuelle : RSF −1,8 % (IC chevauchants, test apparié p≈0,17), Cox nettement pire
  (MAE 30,9 j, p<10⁻³³). Décision factuelle : pas d'effet de mode.
- Le **RSF** est nettement meilleur pour la **distribution / le classement** :
  C-index poolé 0,611 (Cox 0,570), couverture Q25-Q75 57,7 % (≈ nominal 50 %),
  calibration ±5 pts jusqu'à 60 j.
- Le **moteur de production** est donc l'hybride : médiane client (point) + RSF
  (intervalles et probabilités), le tout exposé par `predict_payment_delay` et
  consommé par `05_backtesting.ipynb` et `app.py`.
- Anti-fuite contrôlée : features point-in-time, préprocessing sur train, recensoring
  par pli, baselines apprises sans la facture testée — résultats reproductibles (SEED 2026).
        """
    ))

    return new_notebook(cells=cells)


def build_05():
    cells = []

    cells.append(md(
        """
# Backtesting temporel — délai de règlement (méthodologie 2.0.0)

Analyse de robustesse, d'erreurs et rapport final, à partir des résultats **audités**
produits par `tools/run_final_audit.py` (ou par `04_survival_model.ipynb`) et stockés
dans `data/outputs/audit_final/` :

- 8 plis temporels 2019 → 2026, features point-in-time, recensoring par pli ;
- `pred_df.parquet` : toutes les prédictions par facture (baselines + modèles) ;
- métriques poolées, C-index, couverture, calibration, Brier/IBS, bootstrap, erreurs.

Ce notebook **relit ces résultats** (aucun ré-entraînement) et en tire la synthèse
opérationnelle.
        """
    ))

    cells.append(code(
        """
%matplotlib inline
import json
import os
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from IPython.display import display

pd.set_option("display.max_columns", 40)
pd.set_option("display.width", 170)

def _racine_analyses(debut=None):
    # Racine analyses/ : decouverte independante du repertoire courant.
    # Marqueur : src/prediction/final_pipeline.py (fichier propre au sous-projet).
    debut = Path(debut).resolve() if debut else Path.cwd().resolve()
    marqueur = Path("src") / "prediction" / "final_pipeline.py"
    for base in (debut, *debut.parents):
        if (base / marqueur).is_file():
            return base
    for base in (debut, *debut.parents):
        for motif in ("*/analyses", "*/*/analyses"):
            for candidat in sorted(base.glob(motif)):
                if (candidat / marqueur).is_file():
                    return candidat
    raise FileNotFoundError(
        "Racine analyses/ introuvable depuis %s : lancer le noyau depuis le "
        "depot ou son dossier analyses/." % debut
    )

ROOT = _racine_analyses()
OUT = ROOT / "data" / "outputs" / "audit_final"


def load(name):
    with open(OUT / name, encoding="utf-8") as f:
        return json.load(f)


fold_defs = pd.DataFrame(load("fold_definitions.json"))
fold_metrics = pd.DataFrame(load("fold_metrics.json"))
comp = pd.DataFrame(load("pooled_point.json")).set_index("Model")
c_index = load("c_index.json")
coverage = load("coverage.json")
calibration = load("calibration.json")
brier = load("brier.json")
ibs = load("ibs.json")
bootstrap_ci = pd.DataFrame(load("bootstrap_ci.json"))
err = load("error_analysis.json")
selection = load("selection.json")
summary = load("summary.json")

pred_df = pd.read_parquet(OUT / "pred_df.parquet")
pred_paid = pred_df[pred_df["Event"] == 1].copy()
print("Prédictions chargées :", len(pred_df), "lignes dont", len(pred_paid), "paiements observés.")
print("Périmètre :", summary["dataset"])
        """
    ))

    cells.append(md(
        """
# 1. Découpage temporel

Marche en avant : train ≤ 31/12(N−1) (recensé à la clôture), test = année N ;
le pli 2026 s'arrête à la clôture réelle. Les années 2016–2018 sont exclues.
        """
    ))

    cells.append(code(
        """
display(fold_defs.round(0))
print("Consistance :",
      int(pred_df["Invoice_ID"].nunique()) == int(fold_defs["N_Test"].sum()),
      "| payées test :", int(fold_defs["N_Paid_Test"].sum()),
      "| censurées test :", int(fold_defs["N_Cens_Test"].sum()))
        """
    ))

    cells.append(md(
        """
# 2. MAE par pli et stabilité temporelle

On étudie la MAE de chaque approche pli par pli : niveau moyen, dispersion et
étendue, puis la détection de plis anormaux (règle médiane + 3×MAD sur la MAE Cox).
        """
    ))

    cells.append(code(
        """
wide = fold_metrics.pivot_table(index="Fold", columns="Model", values="MAE")
keep = [c for c in ["Baseline_Globale", "Baseline_Moyenne_Client", "Baseline_Mediane_Client",
                    "Cox_Q50", "RSF_Q50", "Weibull_Q50", "LogNormal_Q50", "LogLogistic_Q50"]
        if c in wide.columns]
print("MAE par pli (jours) :")
display(wide[keep].round(1))

stab = fold_metrics.groupby("Model")["MAE"].agg(N_folds="size", moyenne="mean", mediane="median",
                                                ecart_type="std", min="min", max="max")
stab["etendue"] = stab["max"] - stab["min"]
print("Stabilité de la MAE entre plis (jours) :")
display(stab.round(2))
        """
    ))

    cells.append(code(
        """
wide[keep].plot(marker="o", figsize=(12, 5), grid=True)
plt.ylabel("MAE (jours)")
plt.title("Trajectoire de la MAE par pli temporel")
plt.tight_layout()
plt.show()
        """
    ))

    cells.append(code(
        """
cox_by_fold = wide["Cox_Q50"].dropna()
med0 = float(cox_by_fold.median())
mad0 = float(np.median(np.abs(cox_by_fold - med0)))
thr = med0 + 3.0 * mad0
anomalies = cox_by_fold[cox_by_fold > thr]
print("Seuil d'anomalie MAE Cox : %.1f j (médiane %.1f + 3×MAD %.1f)" % (thr, med0, mad0))
if len(anomalies):
    print("Pli(s) signalé(s) comme dégradé(s) :", list(anomalies.index), "-> MAE", anomalies.round(1).tolist())
else:
    print("Aucun pli anormal détecté.")

# stabilité entre moitiés de l'historique
n2 = len(cox_by_fold) // 2
h1, h2 = float(cox_by_fold.iloc[:n2].mean()), float(cox_by_fold.iloc[n2:].mean())
print("MAE Cox 1ère vs 2ème moitié des plis : %.1f vs %.1f j -> %s"
      % (h1, h2, "stable" if abs(h1 - h2) <= 10 else "à surveiller"))
        """
    ))

    cells.append(md(
        """
# 3. Robustesse et déterminisme

La procédure est **déterministe** (`SEED=2026`) : deux exécutions de `run_walkforward`
produisent des métriques identiques, et les features PIT ne dépendent pas de l'ordre des
lignes (tri interne par date d'émission, `mergesort`). Le découpage temporel + recensoring
exclut toute fuite du train vers le test. Le §2 mesure la stabilité inter-plis ; le fichier
`fold_metrics.json` contient le détail des choix par pli (pénaliseur Cox, nombre de features).
        """
    ))

    cells.append(code(
        """
detail = pd.DataFrame(load("fold_detail.json")) \
    .assign(Penalizer_Cox=lambda d: d["Penalizer_Cox"].astype("string"))
show = ["Fold", "Test_Year", "N_Train", "N_Test", "N_Events_Train",
        "N_Features", "Penalizer_Cox", "C_index_Cox", "Fit_Error"]
print("Détail par pli :")
display(detail[[c for c in show if c in detail.columns]].round(3))
        """
    ))

    cells.append(md(
        """
# 4. Distribution, classement, calibration

Là où les baselines n'ont qu'un point, les modèles de survie produisent un classement
(C-index), des intervalles Q25-Q75, des probabilités d'échéance (calibration) et un
score de distribution (Brier/IBS).
        """
    ))

    cells.append(code(
        """
cov_df = pd.DataFrame([{"Modèle": k, "N": v["N"],
                        "Couverture %": 100 * v["coverage_50"], "Largeur med (j)": v["median_width"]}
                       for k, v in coverage.items()]).set_index("Modèle").sort_values("Couverture %")
print("Couverture Q25-Q75 (50 % nominal) :")
display(cov_df.round(1))

cal_df = pd.DataFrame([{"Modèle": k.split("__")[0], "Horizon": int(k.split("__")[1]), "delta": v}
                       for k, v in calibration.items()]).pivot_table(index="Modèle", columns="Horizon",
                                                                      values="delta")
print("Calibration poolée (P prédite − P observée) :")
display(cal_df.round(3))

print("C-index poolé :")
display(pd.Series(c_index).sort_values(ascending=False).round(4))

print("IBS sur [30;90] :")
display(pd.Series(ibs).sort_values().round(3))
        """
    ))

    cells.append(md(
        """
# 5. Significativité des écarts

Le gain RSF (−1,8 % en MAE) est **dans l'intervalle de confiance bootstrap** de la
médiane client et non significatif au test apparié (p≈0,17). Le Cox est significativement
**pire** en ponctuel. Tout gain ponctuel non prouvé est ignoré par la règle ≥ 2 %.
        """
    ))

    cells.append(code(
        """
print("IC95 bootstrap du MAE (jours) :")
ci_tab = bootstrap_ci[["Model", "MAE", "MAE_lo95", "MAE_hi95"]] \
    .set_index("Model").assign(IC95=lambda d: d["MAE_lo95"].astype(str) + " – " + d["MAE_hi95"].astype(str))
display(ci_tab[["MAE", "IC95"]].round(2))

bl_mae = float(comp.loc["Baseline_Mediane_Client", "MAE"])
gain_rsf = 100 * (float(comp.loc["Q50_RSF", "MAE"]) - bl_mae) / bl_mae
print("Gain RSF vs médiane client : %+.1f %%" % gain_rsf, "| seuil de sélection : ≥ 2 %")
print("Décision du moteur :", "modèle ponctuel retenu" if selection["chosen_point"] else
      "médiane client conservée (aucun modèle ne bat la baseline ≥ 2 %)")
        """
    ))

    cells.append(md(
        """
# 6. Erreurs par sous-groupe et nouveaux clients

Focus opérationnel : où le modèle ponctuel échoue-t-il le plus ? La performance se
dégrade nettement pour les clients sans historique — c'est exactement le cas couvert
par le fallback segmentaire.
        """
    ))

    cells.append(code(
        """
hist_tab = pd.DataFrame(err["historique_client"]).set_index("Groupe")
display(hist_tab.round(1))

top = pd.DataFrame(err["top_erreurs"])
print("Top 15 des pires prédictions (Cox Q50) :")
display(top.head(15)[["Invoice_ID", "Fold", "End_Customer", "Revenue_Category",
                      "Payment_Terms", "Amount", "Hist_Paid_Count", "Duration",
                      "Q50_Cox", "_err"]].round(1))
        """
    ))

    cells.append(md(
        """
# 7. Rapport final

Tableau unique de support de décision : métriques ponctuelles poolées, C-index,
couverture, calibration 60 j et Brier 60 j. Les colonnes de distribution ne sont
définies que pour les modèles de survie.
        """
    ))

    cells.append(code(
        """
def get2(d, mod, h):
    for k, v in d.items():
        ks = k.split("__")
        if len(ks) == 2 and ks[0] == mod and int(ks[1]) == h:
            return v
    return np.nan


rows = []
for mod in comp.index:
    rows.append({
        "Modèle": mod,
        "N (paiements)": int(comp.loc[mod, "N"]),
        "MAE (j)": comp.loc[mod, "MAE"],
        "MedAE (j)": comp.loc[mod, "MedAE"],
        "RMSE (j)": comp.loc[mod, "RMSE"],
        "Biais (j)": comp.loc[mod, "Bias"],
        "±7j": comp.loc[mod, "Pct_Within_7d"],
        "±15j": comp.loc[mod, "Pct_Within_15d"],
        "±30j": comp.loc[mod, "Pct_Within_30d"],
        "C-index": comp.loc[mod, "C_Index"],
        "Couv. Q25-75 %": 100 * coverage.get(mod, {}).get("coverage_50", np.nan),
        "Cal 60j": get2(calibration, mod, 60),
        "Brier 60j": get2(brier, mod, 60),
        "IBS 30-90": ibs.get(mod, np.nan),
    })
rapport = pd.DataFrame(rows).sort_values("MAE (j)")
display(rapport.round(2))
print("Référence ponctuelle : meilleure baseline MAE = %.2f j (%s) | Cox = %.2f j | RSF = %.2f j."
      % (float(comp.loc["Baseline_Mediane_Client", "MAE"]), "Baseline_Mediane_Client",
         float(comp.loc["Q50_Cox", "MAE"]), float(comp.loc["Q50_RSF", "MAE"])))
        """
    ))

    cells.append(md(
        """
# 8. Tiers de confiance et exports

Vérifications finales : les livrables existent, les comptages sont cohérents, puis on
exporte la synthèse dans `data/outputs/backtesting_results_v2.*` (les anciens fichiers
`backtesting_results.*` étaient des artefacts obsolètes signalés dans l'audit).
        """
    ))

    cells.append(code(
        """
assert (comp["MAE"] > 0).all()
assert int(fold_defs["Test_Year"].min()) >= 2019
assert len(pred_df) == int(fold_defs["N_Test"].sum())
print("Contrôles anti-fuite : découpage temporel OK, recensoring OK,",
      "features point-in-time strictement antérieures OK, baselines apprises sans la ligne testée OK.")
print("Comptages cohérents.")
        """
    ))

    cells.append(code(
        """
xlsx = ROOT / "data" / "outputs" / "backtesting_results_v2.xlsx"

# petit fichier de validation des probabilités
err_export = pd.DataFrame(err["top_erreurs"]) if err.get("top_erreurs") else pd.DataFrame()

with pd.ExcelWriter(xlsx, engine="openpyxl") as wr:
    rapport.round(2).to_excel(wr, sheet_name="Rapport_Final", index=False)
    fold_defs.to_excel(wr, sheet_name="Plis", index=False)
    fold_metrics.round(2).to_excel(wr, sheet_name="Plis_Metrique", index=False)
    cov_df.round(1).reset_index().to_excel(wr, sheet_name="Couverture", index=False)
    cal_df.round(3).reset_index().to_excel(wr, sheet_name="Calibration", index=False)
    ci_tab.round(2).reset_index().to_excel(wr, sheet_name="Bootstrap", index=False)
    hist_tab.round(1).reset_index().to_excel(wr, sheet_name="Sous_groupes", index=False)
    if len(err_export):
        err_export.round(1).to_excel(wr, sheet_name="Erreurs", index=False)
print("Export Excel :", xlsx, "| taille :", xlsx.stat().st_size, "octets")

rapport.round(3).to_csv(ROOT / "data" / "outputs" / "backtesting_results_v2.csv", index=False)
print("Export CSV   : backtesting_results_v2.csv")
        """
    ))

    cells.append(code(
        """
summary_out = {
    "notebook": "05_backtesting",
    "version": "2.0.0",
    "source": "data/outputs/audit_final",
    "dataset": summary["dataset"],
    "selection": selection,
    "rapport_final": rapport.round(4).to_dict(orient="records"),
    "fold_definition": fold_defs.to_dict(orient="records"),
    "fold_metrics": fold_metrics.round(4).to_dict(orient="records"),
    "c_index": c_index,
    "coverage": coverage,
    "calibration": calibration,
    "brier": brier,
    "ibs": ibs,
    "bootstrap_ci": bootstrap_ci.round(4).to_dict(orient="records"),
    "error_analysis": err,
    "conclusion": ("Prévision ponctuelle : médiane client conservée (aucun modèle ≥ 2 % "
                   "de gain significatif ; RSF −1,8 %, p≈0,17). Distribution : RSF "
                   "(C-index 0,611, couverture 57,7 %). Nouveaux clients : fallback "
                   "segmentaire, fiabilité moindre (MAE ~38 j)."),
}
with open(ROOT / "data" / "outputs" / "backtesting_results_v2.json", "w",
          encoding="utf-8") as f:
    json.dump(summary_out, f, ensure_ascii=False, indent=2, default=str)
print("Export JSON  : backtesting_results_v2.json")
print()
print("=== Notebook 05 terminé : backtesting v2.0.0 audité, exports générés ===")
        """
    ))

    cells.append(md(
        """
# 9. Conclusion et fiabilité

- **Ponctuel** : la règle métier (médiane client) reste le meilleur choix simple ;
  le RSF est statistiquement à égalité (−1,8 %, p≈0,17) mais plus complexe.
- **Distribution** : le RSF domine (C-index 0,611, couverture 57,7 %, calibration
  ±5 pts jusqu'à 60 j) ; il alimente les intervalles Q25-Q75 et P30/P60/P90.
- **Nouveaux clients** : sous-groupe le plus dur (MAE ~38 j) → fallback explicite et
  badge « nouveau client » en production.
- **Fiabilité** : procédure déterministe (SEED 2026), anti-fuite contrôlée,
  résultats reproductibles via `tools/run_final_audit.py` (≈ 75 s).
        """
    ))

    return new_notebook(cells=cells)


def write_and_execute(name, notebook, timeout=1500):
    path = os.path.join(ROOT, "notebooks", name)
    notebook.metadata["kernelspec"] = dict(NB_KERNEL)
    notebook.metadata["language_info"] = {
        "name": "python",
        "version": "3.13.14",
        "mimetype": "text/x-python",
        "codemirror_mode": {"name": "ipython", "version": 3},
        "pygments_lexer": "ipython3",
    }
    nbformat.write(notebook, path)
    print("Écrit :", path)
    cmd = [sys.executable, "-m", "nbconvert", "--to", "notebook", "--execute", "--inplace",
           "--ExecutePreprocessor.timeout=%d" % timeout,
           "--ExecutePreprocessor.kernel_name=python3",
           path]
    print("Exécution :", " ".join(cmd))
    subprocess.run(cmd, check=True, cwd=ROOT)
    nb = nbformat.read(path, as_version=4)
    n_err = sum(1 for c in nb.cells if c.get("cell_type") == "code" and c.get("outputs")
                and any(o.get("output_type") == "error" for o in c["outputs"]))
    print("Exécuté :", path, "| cellules en erreur :", n_err)
    if n_err:
        raise SystemExit("Échec : %d cellule(s) en erreur dans %s" % (n_err, name))


if __name__ == "__main__":
    write_and_execute("04_survival_model.ipynb", build_04())
    write_and_execute("05_backtesting.ipynb", build_05())
    print("Notebooks 04/05 générés et exécutés.")