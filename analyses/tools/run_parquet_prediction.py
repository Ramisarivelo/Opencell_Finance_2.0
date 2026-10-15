# -*- coding: utf-8 -*-
"""Prediction a partir de l'instantane Power BI ``Fact_Revenue.parquet``.

Source unique : ``data/raw/powerbi/Fact_Revenue.parquet`` (extraction DAX
``Fact_Revenue``), convertie en contrat canonique par
``powerbi_history.prepare_powerbi_history``.

Trois blocs :
  A. prediction a la cloture avec le moteur de production (cutoff) —
     populations, apercu des factures impayees et controle retroactif ;
  B. backtest marche en avant sur l'instantane — apercu par modele :
     MAE, MedAE, gain vs la baseline, plis gagnants, C-index, IBS,
     IC95 client, Wilcoxon, puis statut de publication (OK / FERMEE)
     via ``baseline.publication_gate`` ( criteres a-d + reserves) ;
  C. synthese : modele le plus fiable et meilleurs indicateurs.

Execution (depuis analyses/ ou la racine du depot) :
    python -X utf8 tools/run_parquet_prediction.py

Sorties (data/outputs/parquet_prediction/) :
    apercu_modeles.csv             apercu par modele + statut de publication
    publication_gate_parquet.json  decision et raisons par candidat
    predictions_cloture.csv        predictions du moteur de production
    predictions_walkforward.csv    predictions hors-temps par facture et modele
    resume_parquet_prediction.md   rapport de l'execution
"""
from __future__ import annotations

import argparse
import json
import sys
import warnings
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import baseline as bl                  # noqa: E402
from prediction import cutoff as ct                    # noqa: E402
from prediction import final_pipeline as fp            # noqa: E402
from prediction.powerbi_history import prepare_powerbi_history  # noqa: E402
from utils import paths as upaths                      # noqa: E402

SOURCE = upaths.raw_dir() / "powerbi" / "Fact_Revenue.parquet"
OUT_DIR = upaths.outputs_dir() / "parquet_prediction"

REFERENCE_COL = "BD"
REFERENCE_LABEL = "Baseline_Mediane_Client (BD)"
N_BOOT = 500
SEED = fp.SEED
MIN_GAIN_PCT = 2.0
MIN_FOLD_WIN_RATE = 0.6
MIN_CLIENTS_TEST = 6

MODELS = [
    ("Baseline_Globale", "BG", "Médiane globale du train"),
    ("Baseline_Moyenne_Client", "BM", "Moyenne client"),
    (REFERENCE_LABEL, "BD", "Hybride médiane client — PRODUCTION"),
    ("Cox Q50", "Q50_Cox", "Cox PH"),
    ("Weibull Q50", "Q50_Weibull", "Accelerated failure time"),
    ("LogNormal Q50", "Q50_LogNormal", "Accelerated failure time"),
    ("LogLogistic Q50", "Q50_LogLogistic", "Accelerated failure time"),
    ("RSF Q50", "Q50_RSF", "Random Survival Forest"),
]

# Réserves propres à ce jeu : elles s'ajoutent aux critères a-d et ne sont
# compensées par aucun autre critère (même règle que le gate officiel).
RESERVES = [
    "jeu non audité : contrôles qualité du notebook 02 non exécutés sur "
    "l'instantané Power BI",
]

REPORT: list[str] = []


def say(line: str = "") -> None:
    print(line)
    REPORT.append(line)


def table(df: pd.DataFrame) -> str:
    try:
        return df.to_markdown(index=False, floatfmt=".2f")
    except Exception:
        return df.to_string(index=False)


def section(title: str) -> None:
    say()
    say("=" * 78)
    say(title)
    say("=" * 78)


# ---------------------------------------------------------------------------
# Source
# ---------------------------------------------------------------------------
def load_source() -> tuple[pd.DataFrame, dict]:
    raw = pd.read_parquet(SOURCE)
    hist = prepare_powerbi_history(SOURCE)
    cutoff = pd.Timestamp(hist["Data_Cutoff_Date"].max()).normalize()
    paid = int((hist["Event"] == 1).sum())
    censured = int((hist["Event"] == 0).sum())
    info = {
        "chemin": upaths.relative_path(SOURCE),
        "sha256": upaths.sha256_file(SOURCE),
        "lignes_brutes": int(len(raw)),
        "factures": int(len(hist)),
        "clients": int(hist["End_Customer"].nunique()),
        "montant_total": float(pd.to_numeric(hist["Amount"], errors="coerce").sum()),
        "premiere_facture": str(hist["Invoice_Date"].min().date()),
        "derniere_facture": str(hist["Invoice_Date"].max().date()),
        "dernier_paiement": str(pd.to_datetime(hist["Date_Paid"], errors="coerce").max().date()),
        "cloture_instantane": str(cutoff.date()),
        "payees": paid,
        "censurees": censured,
    }
    alertes = []
    if censured == 0:
        alertes.append("instantané sans facture censurée (Event = 0) : la censure "
                       "n'est pas éprouvée par ce jeu")
    if pd.to_numeric(hist["Amount"], errors="coerce").isna().any():
        alertes.append("factures sans montant : montant laissé à NaN, jamais deviné")
    if hist["End_Customer"].isna().any():
        alertes.append("factures sans client : exclues de l'historique")
    info["alertes"] = alertes
    return hist, info


def show_source(info: dict) -> None:
    section("SOURCE — instantané Power BI Fact_Revenue.parquet")
    rows = [
        ("Fichier", info["chemin"]),
        ("Empreinte SHA-256", info["sha256"][:16] + "…"),
        ("Lignes brutes", f"{info['lignes_brutes']:,}".replace(",", " ")),
        ("Factures retenues", f"{info['factures']:,}".replace(",", " ")),
        ("Clients", info["clients"]),
        ("Période factures", f"{info['premiere_facture']} → {info['derniere_facture']}"),
        ("Dernier paiement observé", info["dernier_paiement"]),
        ("Clôture de l'instantané", info["cloture_instantane"]),
        ("Payées à la clôture", info["payees"]),
        ("Censurées", info["censurees"]),
        ("Montant total (HT)", f"{info['montant_total']:,.0f} €".replace(",", " ")),
    ]
    say(table(pd.DataFrame({"Mesure": [r[0] for r in rows],
                            "Valeur": [str(r[1]) for r in rows]})))
    for a in info["alertes"]:
        say(f"Alerte : {a}")


# ---------------------------------------------------------------------------
# A. Prédiction à la clôture
# ---------------------------------------------------------------------------
def _unpaid_at(hist: pd.DataFrame, cutoff: pd.Timestamp) -> int:
    issued = hist[hist["Invoice_Date"] <= cutoff]
    unpaid = issued[issued["Date_Paid"].isna() | (issued["Date_Paid"] > cutoff)]
    return int(len(unpaid))


def _closing_months(hist: pd.DataFrame) -> list[pd.Timestamp]:
    last = pd.Timestamp(hist["Data_Cutoff_Date"].max()).normalize()
    end = last + pd.offsets.MonthEnd(0)
    start = pd.Timestamp(hist["Invoice_Date"].min()).normalize() + pd.offsets.MonthEnd(0)
    return list(pd.date_range(start, end, freq="ME"))


def _score_ex_post(pred: pd.DataFrame, hist: pd.DataFrame, cutoff: pd.Timestamp) -> pd.DataFrame:
    """Contrôle rétrospectif : délai observé après la clôture (jamais disponible
    au moment de l'émission, il n'est affiché qu'en evaluation)."""
    out = pred.copy()
    obs = hist.set_index("Invoice_ID")[["Date_Paid", "Payment_Delay"]]
    out = out.merge(obs, left_on="Invoice_ID", right_index=True, how="left")
    after = pd.to_datetime(out["Date_Paid"], errors="coerce") > cutoff
    out["Delai_observe_j"] = pd.to_numeric(out["Payment_Delay"], errors="coerce").where(after)
    out["Ecart_absolu_j"] = (out["Predicted_Delay_Days"] - out["Delai_observe_j"]).abs()
    return out


def predict_at_cutoff(hist: pd.DataFrame, year: int, month: int,
                      label: str) -> tuple[dict | None, pd.DataFrame]:
    cfg = ct.CutoffPredictionConfig(year=year, month=month)
    cutoff, start, end = cfg.resolve()
    say()
    say(f"Clôture {label} : {cutoff.date()} "
        f"(fenêtre de prévision {start.date()} → {end.date()})")
    unpaid = _unpaid_at(hist, cutoff)
    say(f"Factures émises : {int((hist['Invoice_Date'] <= cutoff).sum())} — "
        f"impayées à la clôture : {unpaid}")
    if unpaid == 0:
        say("Aucune impayée à la clôture : rien à prédire pour ce mois "
            "(instantané constitué uniquement de factures payées).")
        return None, pd.DataFrame()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        res = ct.predict_for_cutoff(hist, cfg)
    pred = res["predictions"].copy()
    if pred.empty:
        say("Aucune prédiction produite.")
        return res, pred
    pred["Cloture"] = str(cutoff.date())
    pred = _score_ex_post(pred, hist, cutoff)
    show = pred[[
        "Invoice_ID", "Customer", "Invoice_Date", "Amount",
        "Predicted_Delay_Days", "Predicted_Payment_Date", "Q25_Delay", "Q75_Delay",
        "Probability_30_Days", "Probability_90_Days", "Prediction_Method",
        "Prediction_Reliability", "Delai_observe_j", "Ecart_absolu_j",
    ]].rename(columns={
        "Invoice_ID": "Facture", "Customer": "Client", "Invoice_Date": "Émise le",
        "Amount": "Montant", "Predicted_Delay_Days": "Délai prédit (j)",
        "Predicted_Payment_Date": "Paiement prévu", "Q25_Delay": "Q25 (j)",
        "Q75_Delay": "Q75 (j)", "Probability_30_Days": "P(≤30j)",
        "Probability_90_Days": "P(≤90j)", "Prediction_Method": "Méthode",
        "Prediction_Reliability": "Fiabilité",
        "Delai_observe_j": "Délai observé (j)", "Ecart_absolu_j": "Erreur (j)",
    })
    say(table(show.round(2)))
    scored = pred.dropna(subset=["Delai_observe_j"])
    if len(scored):
        say(f"Erreur moyenne rétrospective sur {len(scored)} facture(s) : "
            f"{scored['Ecart_absolu_j'].mean():.1f} j")
    rel = pred["Prediction_Reliability"].value_counts()
    say("Fiabilité des prédictions : " + ", ".join(f"{k} = {int(v)}"
                                                   for k, v in rel.items()))
    return res, pred


def section_closing(hist: pd.DataFrame) -> pd.DataFrame:
    section("A. PRÉDICTION À LA CLÔTURE (moteur de production 2.0.0)")
    months = _closing_months(hist)
    latest = months[-1]
    say(f"Dernier mois de clôture de l'instantané : {latest.year}-{latest.month:02d}")
    results = []
    _, pred_latest = predict_at_cutoff(hist, latest.year, latest.month, "dernier mois")
    results.append(pred_latest)

    with_unpaid = [m for m in months if _unpaid_at(hist, m) > 0]
    if with_unpaid:
        last = with_unpaid[-1]
        if (last.year, last.month) != (latest.year, latest.month):
            _, pred_prev = predict_at_cutoff(
                hist, last.year, last.month, "dernier mois avec impayées")
            results.append(pred_prev)
    frames = [r for r in results if isinstance(r, pd.DataFrame) and not r.empty]
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


# ---------------------------------------------------------------------------
# B. Backtest et aperçu par modèle
# ---------------------------------------------------------------------------
def _fold_wins(pred_paid: pd.DataFrame, col: str) -> tuple[int, int]:
    wins = folds = 0
    for _, g in pred_paid.groupby("Fold"):
        mf, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                              pd.to_numeric(g[col], errors="coerce").to_numpy(float))
        bf, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                              pd.to_numeric(g[REFERENCE_COL], errors="coerce").to_numpy(float))
        if np.isfinite(mf) and np.isfinite(bf):
            folds += 1
            wins += int(mf < bf)
    return wins, folds


def model_table(pooled: dict, pred_paid: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    ibs = pooled.get("ibs", {})
    dur = pd.to_numeric(pred_paid["Duration"], errors="coerce").to_numpy(float)
    mae_ref, _ = fp.pooled_mae(dur, pd.to_numeric(pred_paid[REFERENCE_COL],
                                                   errors="coerce").to_numpy(float))
    n_total = len(pred_paid)
    n_clients = int(pred_paid["End_Customer"].nunique()) \
        if "End_Customer" in pred_paid.columns else 0
    rows, gates = [], {}
    for label, col, desc in MODELS:
        x = pd.to_numeric(pred_paid[col], errors="coerce").to_numpy(float)
        mae, n = fp.pooled_mae(dur, x)
        medae = float(np.nanmedian(np.abs(x - dur))) if n else np.nan
        gain = 100.0 * (mae_ref - mae) / mae_ref if mae_ref > 0 else np.nan
        wins, folds = _fold_wins(pred_paid, col)
        model_name = col[4:] if col.startswith("Q50_") else None
        cidx = pooled.get("c_index", {}).get(model_name, np.nan) if model_name else np.nan
        ibs_val = np.nan
        if model_name and model_name in ibs:
            ibs_val = ibs[model_name]
        elif col == REFERENCE_COL and "Baseline" in ibs:
            ibs_val = ibs["Baseline"]

        crits, ci_lo, ci_hi, p_wil, reasons, statut = ("", np.nan, np.nan, np.nan, [], "")
        if col == REFERENCE_COL:
            statut = "PUBLIÉE"
            crits = "référence publiée"
            reasons = ["référence obligatoire : la règle publiée ne se remplace "
                       "que par un candidat dont le gate est ouvert"]
            gate = {"allowed": False, "published": True, "reasons": reasons,
                    "label": "reference_publiee"}
        else:
            decision = fp.decision_rule(pred_paid, col, REFERENCE_COL,
                                        min_gain_pct=MIN_GAIN_PCT,
                                        min_fold_win_rate=MIN_FOLD_WIN_RATE,
                                        n_boot=N_BOOT, seed=SEED)
            reserves = list(RESERVES)
            if n < n_total:
                reserves.append(f"couverture partielle : {int(n)}/{n_total} factures "
                                "test prédites (NaN pour les autres)")
            if n_clients < MIN_CLIENTS_TEST:
                reserves.append(f"échantillon client insuffisant : {n_clients} clients "
                                f"testés ({MIN_CLIENTS_TEST} requis pour le test "
                                "apparié) — critère d non mesurable")
            if "crit_a_gain" in decision:
                gate = bl.publication_gate(decision, extra_blocks=reserves,
                                           label=f"candidat={col}")
                crits = " ".join(
                    f"{k}:{'oui' if decision.get(v) else 'non'}"
                    for k, v in [("a", "crit_a_gain"), ("b", "crit_b_folds"),
                                 ("c", "crit_c_ci"), ("d", "crit_d_wilcoxon")])
                ci = decision.get("diff_ci") or {}
                ci_lo, ci_hi = ci.get("ci_lo", np.nan), ci.get("ci_hi", np.nan)
                wil = decision.get("wilcoxon") or {}
                p_wil = wil.get("p_value", np.nan)
                if wil is None:
                    p_wil = np.nan
            else:
                gate = {"allowed": False,
                        "reasons": [decision.get("reason", "non évaluable")],
                        "label": f"candidat={col}"}
                crits = "non évaluable"
            statut = "OK" if gate.get("allowed") else "FERMÉE"
            reasons = list(gate.get("reasons", []))
        gates[col] = {"label": label, "statut": statut, **gate}
        rows.append({
            "Modèle": label,
            "Statut publication": statut,
            "N prédit": int(n),
            "MAE (j)": round(float(mae), 2) if np.isfinite(mae) else np.nan,
            "MedAE (j)": round(float(medae), 1) if np.isfinite(medae) else np.nan,
            "Gain vs BD (%)": round(float(gain), 2) if np.isfinite(gain) else np.nan,
            "Plis gagnants": (f"{wins}/{folds}" if col != REFERENCE_COL else "—"),
            "C-index": round(float(cidx), 3) if np.isfinite(cidx) else np.nan,
            "IBS": round(float(ibs_val), 4) if np.isfinite(ibs_val) else np.nan,
            "IC95 écart (j)": (f"[{ci_lo:.1f} ; {ci_hi:.1f}]" if np.isfinite(ci_lo)
                               and np.isfinite(ci_hi) else "n/a"),
            "Wilcoxon p": (f"{p_wil:.3f}" if np.isfinite(p_wil) else "n/a"),
            "Critères a-d": crits,
            "Raisons du blocage": " ; ".join(reasons),
            "Description": desc,
        })
    return pd.DataFrame(rows), gates


def section_backtest(hist: pd.DataFrame) -> tuple[pd.DataFrame, dict, pd.DataFrame]:
    section("B. BACKTEST MARCHE EN AVANT SUR L'INSTANTANÉ — APERÇU PAR MODÈLE")
    res = fp.run_walkforward(hist, n_boot=N_BOOT, verbose=True, rsf_trees=40)
    say(f"Pipeline : version {res['version']} | seed {SEED} | bootstrap {N_BOOT}")
    folds = pd.DataFrame(res["fold_defs"])
    say(f"Plis exploitables : {len(folds)} "
        f"({', '.join(str(int(y)) for y in folds['Test_Year'])}) — "
        f"années écartées : {len(res['excluded_years'])}")
    say(table(folds))
    if len(folds) < 3:
        say(f"Réserve : {len(folds)} plis seulement — le critère b exige au moins "
            "3 plis de test, il ne peut donc pas être satisfait sur cet instantané.")

    pooled = fp.pooled_analysis(res)
    pred_paid = pooled["pred_paid"]
    say()
    say(f"Observations payées poolées : {len(pred_paid)} | "
        f"clients : {pred_paid['End_Customer'].nunique()}")
    tdf, gates = model_table(pooled, pred_paid)
    apercu = tdf.drop(columns=["Description", "Raisons du blocage"])
    say(table(apercu))
    say()
    say("Détail des blocages (publication) :")
    for _, r in tdf.iterrows():
        if r["Statut publication"] == "PUBLIÉE":
            say(f"  - {r['Modèle']} : PUBLIÉE (référence actuelle)")
            continue
        say(f"  - {r['Modèle']} : {r['Statut publication']}")
        for reason in str(r["Raisons du blocage"]).split(" ; "):
            if reason:
                say(f"      · {reason}")
    say()
    say("Aperçu complet (colonnes Description et Raisons) : apercu_modeles.csv")

    par_pli = []
    cols = {REFERENCE_COL: "PRODUCTION (j)", "Q50_RSF": "RSF (j)",
            "Q50_Cox": "Cox (j)", "Q50_Weibull": "Weibull (j)"}
    for f, g in pred_paid.groupby("Fold"):
        row = {"Pli": int(f), "N": len(g)}
        for c, name in cols.items():
            m, _ = fp.pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                                 pd.to_numeric(g[c], errors="coerce").to_numpy(float))
            row[name] = round(float(m), 1) if np.isfinite(m) else np.nan
        par_pli.append(row)
    say()
    say("MAE par pli :")
    say(table(pd.DataFrame(par_pli)))
    return tdf, gates, pooled


# ---------------------------------------------------------------------------
# C. Synthèse
# ---------------------------------------------------------------------------
def section_summary(tdf: pd.DataFrame, gates: dict, pooled: dict,
                    closing: pd.DataFrame, info: dict) -> dict:
    section("C. SYNTHÈSE — publication et modèle le plus fiable")
    evaluable = tdf[tdf["Statut publication"] != "PUBLIÉE"].copy()
    best_gain = evaluable.loc[evaluable["Gain vs BD (%)"].idxmax()]
    say(f"Meilleur gain vs production : {best_gain['Modèle']} "
        f"({best_gain['Gain vs BD (%)']:+.2f} %) — publication "
        f"{best_gain['Statut publication']}")

    classé = tdf.sort_values("MAE (j)")
    meilleur = classé.iloc[0]
    say()
    say("Classement par MAE poolée :")
    say(table(classé[["Modèle", "Statut publication", "MAE (j)", "MedAE (j)",
                      "Gain vs BD (%)", "N prédit", "C-index", "IBS"]]))

    discri = pooled.get("c_index", {})
    best_cidx = max(discri.items(), key=lambda kv: (kv[1] if kv[1] == kv[1] else -1))
    ibs = pooled.get("ibs", {})
    best_ibs = min(((k, v) for k, v in ibs.items() if v == v), key=lambda kv: kv[1])

    fiable = {
        "modele_le_plus_fiable": meilleur["Modèle"],
        "statut": meilleur["Statut publication"],
        "mae_j": float(meilleur["MAE (j)"]),
        "meilleur_gain_candidat": {
            "modele": best_gain["Modèle"], "gain_pct": float(best_gain["Gain vs BD (%)"]),
            "publication": best_gain["Statut publication"],
        },
        "meilleur_c_index": {"modele": best_cidx[0], "c_index": float(best_cidx[1])},
        "meilleur_ibs": {"modele": best_ibs[0], "ibs": float(best_ibs[1])},
    }
    say()
    say(f"Modèle le plus fiable : {fiable['modele_le_plus_fiable']} "
        f"— publication {fiable['statut']}, MAE {fiable['mae_j']:.2f} j")
    say(f"Meilleur discriminant (C-index) : {best_cidx[0]} = {best_cidx[1]:.3f} | "
        f"meilleure distribution (IBS) : {best_ibs[0]} = {best_ibs[1]:.4f}")
    if meilleur["Statut publication"] == "PUBLIÉE":
        say("Lecture : la règle publiée reste la référence ponctuelle — aucun "
            "candidat ne réunit les critères a-d sur cet instantané.")
    if best_ibs[0] != meilleur["Modèle"]:
        say(f"La distribution « {best_ibs[0]} » reste utilisable en complément "
            "(intervalles, probabilités 30/60/90 j) : elle ne produit jamais de "
            "date ponctuelle (DECISION_MODELE_PRODUCTION.md §6).")

    candidats = {c: g for c, g in gates.items() if not g.get("published")}
    ouverts = [c for c, g in candidats.items() if g.get("allowed")]
    say(f"Candidats avec publication ouverte : {len(ouverts)} sur "
        f"{len(candidats)} candidats évalués (référence publiée exclue).")
    if not closing.empty:
        say(f"Prédictions de clôture produites : {len(closing)} facture(s).")

    fiable["source"] = info["chemin"]
    fiable["sha256"] = info["sha256"]
    fiable["cloture_instantane"] = info["cloture_instantane"]
    fiable["publication_ouverte"] = ouverts
    fiable["nb_plis"] = int(len(pooled["pred_paid"]["Fold"].unique()))
    return fiable


# ---------------------------------------------------------------------------
def write_outputs(tdf: pd.DataFrame, gates: dict, closing: pd.DataFrame,
                  pooled: dict, synthese: dict) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tdf.to_csv(OUT_DIR / "apercu_modeles.csv", index=False, encoding="utf-8")
    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generator": "analyses/tools/run_parquet_prediction.py",
        "source": synthese["source"],
        "sha256": synthese["sha256"],
        "cloture_instantane": synthese["cloture_instantane"],
        "protocole": {
            "regle": ("gain>=%.0f%% AND >=%.0f%% plis AND IC95 client exclut 0 "
                      "AND Wilcoxon p<0.05" % (MIN_GAIN_PCT, 100 * MIN_FOLD_WIN_RATE)),
            "n_boot": N_BOOT, "seed": SEED,
            "reserves": list(RESERVES),
            "note": ("aucun critère ne compense un autre ; la baseline publiée "
                     "(BD) reste la référence tant que le gate est fermé"),
        },
        "nb_plis": synthese["nb_plis"],
        "gates": gates,
        "synthese": synthese,
    }
    (OUT_DIR / "publication_gate_parquet.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, default=str) + "\n",
        encoding="utf-8")

    if not closing.empty:
        closing.to_csv(OUT_DIR / "predictions_cloture.csv", index=False,
                       encoding="utf-8")

    keep = ["Invoice_ID", "End_Customer", "Invoice_Date", "Date_Paid", "Amount",
            "Event", "Duration", "Payment_Delay", "Fold", "Hist_Paid_Count",
            "BG", "BM", "BD"] + [c for _, c, _ in MODELS if c.startswith("Q50_")] + \
           [c for c in pooled["pred_df"].columns if c.startswith("Risk_")]
    keep = [c for c in keep if c in pooled["pred_df"].columns]
    pooled["pred_df"][keep].to_csv(OUT_DIR / "predictions_walkforward.csv",
                                   index=False, encoding="utf-8")

    (OUT_DIR / "resume_parquet_prediction.md").write_text(
        "\n".join(REPORT) + "\n", encoding="utf-8")
    print()
    print("Sorties écrites dans", upaths.relative_path(OUT_DIR) + "/")


def main(argv=None) -> int:
    global N_BOOT
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--n-boot", type=int, default=N_BOOT,
                        help="réplications du bootstrap client")
    args = parser.parse_args(argv)
    N_BOOT = int(args.n_boot)

    if not SOURCE.is_file():
        print(f"Instantané absent : {SOURCE}", file=sys.stderr)
        return 1

    say(f"Exécution du {datetime.now(timezone.utc).isoformat(timespec='seconds')}")
    say(f"Source : {upaths.relative_path(SOURCE)}")
    hist, info = load_source()
    show_source(info)
    closing = section_closing(hist)
    tdf, gates, pooled = section_backtest(hist)
    synthese = section_summary(tdf, gates, pooled, closing, info)
    write_outputs(tdf, gates, closing, pooled, synthese)
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
