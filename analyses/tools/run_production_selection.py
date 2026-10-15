# -*- coding: utf-8 -*-
"""Sélection du modèle de production du délai de règlement.

Exécution (depuis la racine analyses/ ou la racine du dépôt) :
    .\\.venv\\Scripts\\python.exe -X utf8 tools\\run_production_selection.py

Protocole (identique en esprit à ``rsf_tuning.run_rsf_tuning``) :
  1. RECHERCHE  : plis de marche en avant dont l'année de test est < 2025,
     critères a (gain >= 2 %) et b (>= 60 % de plis gagnants) ;
  2. CONFIRMATION : années 2025-2026, règle complète a-d de
     ``final_pipeline.decision_rule`` (gain, plis, IC95 bootstrap par client,
     Wilcoxon apparié par client) ;
  3. Rien n'est retenu sans les quatre critères : la baseline médiane client
     (``BD``) reste la référence obligatoire et le modèle retenu par défaut.

Candidats évalués (deux boutons indépendants) :
  - ``fallback`` : cible du repli à 0 paiement et du lissage —
    ``glob0`` = médiane globale (règle publiée), ``seg0`` = médiane de segment
    (variante ``v1_repli_segment`` demandée par l'audit) ;
  - ``shrink_lambda`` et ``scope`` : rétrécissement de la règle client
    (``ladder`` = branche 1-2 seule, ``all`` = toutes les branches).

La référence obligatoire est ``BD`` (``Baseline_Mediane_Client``), identique à
la baseline publiée (médiane client >= 3, moyenne 1-2, médiane globale 0).

Sorties :
  - data/outputs/model_selection_report.json  (rapport de sélection complet)
  - data/outputs/publication_gate.json        (règle de blocage de publication)
  - data/outputs/production_candidates.csv    (métriques par candidat et pli)
  - data/outputs/subgroup_performance.csv     (performances par sous-groupe)
  - models/production/production_bundle.json  (modèle de production versionné)
  - models/production/production_bundle.pkl
"""
import hashlib
import json
import os
import pickle
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import src.prediction.baseline as bl                # noqa: E402
import src.prediction.final_pipeline as fp          # noqa: E402
import src.prediction.optimisation as opt           # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "outputs"
BUNDLE_DIR = ROOT / "models" / "production"

BUNDLE_VERSION = "production-1.0.0"
HOLDOUT_YEARS = (2025, 2026)
MIN_GAIN_PCT = 2.0
MIN_FOLD_WIN_RATE = 0.6
MAX_REGRESSION_PCT = 1.0   # §9 audit : « forte régression » sous-groupe
N_BOOT = 500
SEED = fp.SEED
REFERENCE_COL = "BD"
REFERENCE_NAME = "Baseline_Mediane_Client"

CANDIDATES = (
    # variante « repli segment à 0 paiement » (λ = 0) : n'isole que le bouton fallback
    [("v1_repli_segment", "ladder", 0.0, "segment")]
    + [("%s_l%d_%s" % (scope, lam, "seg0" if fb == "segment" else "glob0"),
        scope, float(lam), fb)
       for scope in ("ladder", "all")
       for lam in bl.SHRINK_LAMBDAS
       for fb in bl.FALLBACKS]
)


# --------------------------------------------------------------------------
# utilitaires
# --------------------------------------------------------------------------
def to_jsonable(obj):
    """JSON strict : types Python natifs, ``NaN``/``Inf`` -> ``None``."""
    if isinstance(obj, dict):
        return {str(k): to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, np.ndarray)):
        return [to_jsonable(v) for v in list(obj)]
    if isinstance(obj, (np.bool_, bool)):
        return bool(obj)
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating, float)):
        v = float(obj)
        return v if np.isfinite(v) else None
    if isinstance(obj, (np.str_,)):
        return str(obj)
    if isinstance(obj, (pd.Timestamp, datetime)):
        return str(obj)
    if obj is pd.NaT:
        return None
    if isinstance(obj, Path):
        return str(obj)
    return obj


def dump_json(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        json.dump(to_jsonable(payload), fh, ensure_ascii=False, indent=2,
                  allow_nan=False)
    print("écrit :", path.relative_to(ROOT))


def sha256_file(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fold_mae_table(paid, cand_col, base_col=REFERENCE_COL):
    """MAE par pli (candidate vs référence) sur un pool de paiements testés."""
    rows = []
    for fold, g in paid.groupby("Fold"):
        m_m, _ = fp.pooled_mae(g["Duration"].to_numpy(float), g[cand_col].to_numpy(float))
        m_b, _ = fp.pooled_mae(g["Duration"].to_numpy(float), g[base_col].to_numpy(float))
        gain = 100.0 * (m_b - m_m) / m_b if m_b > 0 else np.nan
        rows.append({"Fold": int(fold), "Test_Year": int(g["Test_Year"].iloc[0]),
                     "N_paid": int(len(g)), "MAE_model": float(m_m),
                     "MAE_baseline": float(m_b), "Gain_pct": float(gain),
                     "Better": bool(m_m < m_b)})
    return pd.DataFrame(rows)


def search_metrics(paid, cand_col, base_col=REFERENCE_COL):
    """Critères a et b évalués sur les plis de recherche uniquement."""
    if paid.empty:
        return {"mae_model": np.nan, "mae_baseline": np.nan, "gain_pct": np.nan,
                "n_folds": 0, "n_folds_better": 0, "fold_win_rate": np.nan,
                "crit_a_gain": False, "crit_b_folds": False}
    m_m, n_m = fp.pooled_mae(paid["Duration"].to_numpy(float), paid[cand_col].to_numpy(float))
    m_b, _ = fp.pooled_mae(paid["Duration"].to_numpy(float), paid[base_col].to_numpy(float))
    gain = 100.0 * (m_b - m_m) / m_b if m_b > 0 else np.nan
    ftab = fold_mae_table(paid, cand_col, base_col)
    n_folds = int(len(ftab))
    n_better = int(ftab["Better"].sum()) if n_folds else 0
    win_rate = n_better / n_folds if n_folds else np.nan
    return {"mae_model": float(m_m), "mae_baseline": float(m_b), "n_paid": int(n_m),
            "gain_pct": float(gain), "n_folds": n_folds, "n_folds_better": n_better,
            "fold_win_rate": float(win_rate) if np.isfinite(win_rate) else np.nan,
            "crit_a_gain": bool(np.isfinite(gain) and gain >= MIN_GAIN_PCT),
            "crit_b_folds": bool(n_folds >= 3 and np.isfinite(win_rate)
                                 and win_rate >= MIN_FOLD_WIN_RATE)}


def _age_bucket(days):
    if days < 30:
        return "0-29j"
    if days < 90:
        return "30-89j"
    if days < 180:
        return "90-179j"
    return "180j+"


def subgroup_table(paid, columns):
    """MAE par sous-groupe pour chaque colonne de prédiction fournie.

    Sous-groupes imposés par l'audit : historique client, nouveau client,
    année, régime de termes (connus/absents), catégorie, âge à la clôture,
    tiers de montant, source.
    """
    frame = paid.copy()
    frame["Reliabilite"] = bl.reliability_levels(frame["Hist_Paid_Count"])
    frame["Nouveau_client"] = np.where(frame["Hist_Paid_Count"].fillna(0) <= 0,
                                       "0 paiement", ">0 paiement")
    frame["Regime_termes"] = frame["Payment_Terms_Parse_Status"].astype("string").fillna("missing")
    frame["Age_cloture"] = frame["Age_At_Cutoff"].map(_age_bucket)
    amt = pd.to_numeric(frame["Amount"], errors="coerce")
    t1, t2 = amt.quantile([1 / 3, 2 / 3])
    frame["Tiers_montant"] = pd.cut(amt, [-np.inf, t1, t2, np.inf],
                                    labels=["T1_faible", "T2_moyen", "T3_eleve"]).astype("string")

    dims = {
        "historique_client": "Reliabilite",
        "nouveau_client": "Nouveau_client",
        "annee": "Test_Year",
        "regime_termes": "Regime_termes",
        "source": "Source",
        "categorie": "Revenue_Category",
        "age_cloture": "Age_cloture",
        "tiers_montant": "Tiers_montant",
    }
    rows = []
    y = frame["Duration"].to_numpy(float)
    for dim, col in dims.items():
        keys = frame[col].astype("string").fillna("__MISSING__")
        for val in sorted(keys.dropna().unique()):
            m = (keys == val).to_numpy()
            if not m.any():
                continue
            row = {"dimension": dim, "valeur": str(val), "N": int(m.sum())}
            for name, pc in columns.items():
                mae, _ = fp.pooled_mae(y[m], pd.to_numeric(frame.loc[m, pc], errors="coerce").to_numpy(float))
                row["MAE_" + name] = float(mae) if np.isfinite(mae) else None
            base = row.get("MAE_" + REFERENCE_NAME)
            for name in columns:
                if name == REFERENCE_NAME:
                    continue
                val_mae = row.get("MAE_" + name)
                if base and val_mae is not None and np.isfinite(base) and np.isfinite(val_mae):
                    row["Gain_pct_" + name] = float(100.0 * (base - val_mae) / base)
                else:
                    row["Gain_pct_" + name] = None
            rows.append(row)
    return rows


def regression_blocks(sub_rows, label, max_regression_pct=MAX_REGRESSION_PCT):
    """§9 de l'audit : publication refusée en cas de forte régression sur les
    nouveaux clients ou sur les régimes de termes historiques.

    « Forte régression » = perte de MAE supérieure à ``max_regression_pct``
    (1 %) par rapport à la baseline, quel que soit le niveau du sous-groupe.
    """
    blocks = []
    if label is None:
        return blocks
    key = "MAE_" + label
    dims = {"nouveau_client": None, "regime_termes": None}
    for row in sub_rows:
        dim = row.get("dimension")
        if dim not in dims:
            continue
        base = row.get("MAE_" + REFERENCE_NAME)
        val = row.get(key)
        if base is None or val is None or not np.isfinite(float(base)) or not np.isfinite(float(val)):
            continue
        gain = 100.0 * (float(base) - float(val)) / float(base)
        if gain < -max_regression_pct:
            blocks.append("régression de %.2f%% sur %s = %s (seuil %.0f%%)"
                          % (-gain, dim, row.get("valeur"), max_regression_pct))
    return blocks


# --------------------------------------------------------------------------
# étape 1 : préparation des plis et prédictions de tous les candidats
# --------------------------------------------------------------------------
def build_pooled_predictions(df, folds, verbose=True):
    """Prépare chaque pli une fois et évalue tous les candidats dessus.

    ``BD`` (référence obligatoire) vient de ``optimisation.prepare_fold`` :
    médiane client >= 3 paiements, moyenne client 1-2, médiane **globale** à
    0 paiement. Les candidats ne diffèrent que par la branche qu'ils modifient.
    """
    frames = []
    for fd in folds.itertuples():
        fy, tr_f, te_f, gmed, gmean, _grid = opt.prepare_fold(df, fd)
        seg = bl.segment_reference(tr_f)  # appris sur le train du pli seul
        test_end = pd.Timestamp(str(fd.Test_End))
        paid = te_f[te_f["Event"] == 1].copy()
        if paid.empty:
            continue
        out = pd.DataFrame({
            "Fold": fy,
            "Test_Year": int(fd.Test_Year),
            "Duration": paid["Duration"].astype(float).to_numpy(),
            "Event": 1,
            "End_Customer": paid["End_Customer"].astype("string").to_numpy(),
            "Hist_Paid_Count": pd.to_numeric(paid["Hist_Paid_Count"], errors="coerce").fillna(0).astype(int).to_numpy(),
            "Revenue_Category": paid["Revenue_Category"].astype("string").to_numpy(),
            "Payment_Terms": paid["Payment_Terms"].astype("string").to_numpy(),
            "Payment_Terms_Parse_Status": paid["Payment_Terms_Parse_Status"].astype("string").to_numpy(),
            "Source": paid["Source"].astype("string").to_numpy(),
            "Amount": pd.to_numeric(paid["Amount"], errors="coerce").to_numpy(float),
            "Invoice_Date": pd.to_datetime(paid["Invoice_Date"]),
            "Age_At_Cutoff": (test_end - pd.to_datetime(paid["Invoice_Date"])).dt.days.astype(float).to_numpy(),
            REFERENCE_COL: paid[REFERENCE_COL].astype(float).to_numpy(),
        })
        for name, scope, lam, fb in CANDIDATES:
            est = bl.point_estimate(paid, gmed, segment=seg, shrink_lambda=lam,
                                    scope=scope, fallback=fb,
                                    min_history=fp.MEDIAN_MIN_HISTORY)
            out["C_" + name] = est["Predicted_Delay_Days"].astype(float).to_numpy()
        frames.append(out)
        if verbose:
            print("pli %d (test %d) : %d paiements testés, %d segments de référence"
                  % (fy, int(fd.Test_Year), len(out), max(len(seg) - 1, 0)))
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


# --------------------------------------------------------------------------
# étape 2 : lecture des distributions (Brier corrigé, IBS, calibration)
# --------------------------------------------------------------------------
def read_distribution_metrics():
    """Métriques de distribution de l'audit final (convention corrigée)."""
    src = OUT / "audit_final"
    out = {}
    for name in ("brier", "ibs", "calibration"):
        p = src / ("%s.json" % name)
        if p.exists():
            with p.open(encoding="utf-8") as fh:
                out[name] = json.load(fh)
    meta = src / "run_meta.json"
    if meta.exists():
        with meta.open(encoding="utf-8") as fh:
            m = json.load(fh)
        out["convention"] = m.get("metric_convention")
        out["generated_at"] = m.get("generated_at")
        out["note"] = ("Brier/IBS recalculés avec la convention p = P(T <= h) "
                       "(cf. docs/AUDIT_METRIQUES_SURVIE.md) ; lecture seule "
                       "ici : le comparatif de distribution est indépendant du "
                       "choix de la règle ponctuelle.")
    return out


# --------------------------------------------------------------------------
# étape 3 : bundle de production versionné
# --------------------------------------------------------------------------
def write_production_bundle(df, selected, decision, gate, dataset_path, code_files):
    """Modèle de production = règle (baseline) + référence de segment au cutoff."""
    cutoff = pd.to_datetime(df["Data_Cutoff_Date"]).max()
    closed = fp.apply_closing(df, cutoff)
    seg = bl.segment_reference(closed)
    paid_closed = closed[closed["Event"] == 1]
    bundle = {
        "bundle_version": BUNDLE_VERSION,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "pipeline_version": fp.VERSION,
        "seed": SEED,
        "generator": "analyses/tools/run_production_selection.py",
        "dataset": {
            "path": os.path.relpath(str(dataset_path), str(ROOT)).replace("\\", "/"),
            "sha256": sha256_file(dataset_path),
            "rows_eligible": int(len(df)),
            "paid": int((df["Event"] == 1).sum()),
            "cutoff": str(pd.Timestamp(cutoff).date()),
        },
        "rule": bl.describe_rule(),
        "selected_model": selected,
        "decision": decision,
        "publication_gate": gate,
        "segment_reference": {k: float(v) for k, v in seg.items()},
        "segment_reference_meta": {
            "fit_cutoff": str(pd.Timestamp(cutoff).date()),
            "fit_rows": int(len(closed)),
            "fit_paid": int(len(paid_closed)),
            "n_segments": int(max(len(seg) - 1, 0)),
            "min_count": bl.MIN_SEGMENT_COUNT,
            "keys": list(bl.SEGMENT_KEYS),
            "note": ("médiane des délais payés par segment, apprise sur les "
                     "factures closes à la date de clôture uniquement"),
        },
        "code_sha256": {name: sha256_file(path) for name, path in code_files.items()},
        "reproduction": {
            "commande": "python -X utf8 tools/run_production_selection.py",
            "racine": "analyses/",
            "rapport": "data/outputs/model_selection_report.json",
            "documentation": "docs/DECISION_MODELE_PRODUCTION.md",
        },
    }
    BUNDLE_DIR.mkdir(parents=True, exist_ok=True)
    dump_json(BUNDLE_DIR / "production_bundle.json", bundle)
    with (BUNDLE_DIR / "production_bundle.pkl").open("wb") as fh:
        pickle.dump({"bundle": bundle, "segment_reference": seg}, fh)
    print("écrit : models/production/production_bundle.pkl")
    return bundle


# --------------------------------------------------------------------------
# principal
# --------------------------------------------------------------------------
def main():
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    dataset_path = ROOT / "data" / "processed" / "survival_dataset.parquet"
    df = pd.read_parquet(dataset_path)
    raw_rows = len(df)
    for c in ("Invoice_Date", "Date_Paid", "Data_Cutoff_Date"):
        df[c] = pd.to_datetime(df[c], errors="coerce")
    df = df[df["Survival_Eligible"].astype(bool)].copy()
    for c in ("Customer_Historical_Invoice_Count", "Customer_Historical_Mean_Payment_Delay"):
        if c in df.columns:
            df = df.drop(columns=c)

    folds, excluded, _years = fp.temporal_folds(df)
    print("== %d plis temporels (années de test %s) =="
          % (len(folds), ", ".join(str(int(y)) for y in folds["Test_Year"])))

    print("\n== Préparation des plis et évaluation des candidats ==")
    pool = build_pooled_predictions(df, folds)
    if pool.empty:
        raise SystemExit("aucun pli exploitable")
    # garde-fou : une prédiction manquante serait silencieusement retirée du MAE
    nan_counts = {c: int(pool[c].isna().sum())
                  for c in [REFERENCE_COL] + ["C_" + n for n, _, _, _ in CANDIDATES]}
    bad = {k: v for k, v in nan_counts.items() if v}
    if bad:
        raise SystemExit("prédictions manquantes (à corriger avant comparaison) : %s" % bad)
    holdout = set(int(y) for y in HOLDOUT_YEARS)
    search = pool[~pool["Test_Year"].isin(holdout)].copy()
    confirm = pool[pool["Test_Year"].isin(holdout)].copy()
    print("recherche : %d paiements (%d plis) | confirmation : %d paiements (%d plis)"
          % (len(search), search["Fold"].nunique(), len(confirm), confirm["Fold"].nunique()))

    # --- phase 1 : critères a et b sur la recherche -------------------------
    cand_rows = []
    for name, scope, lam, fb in CANDIDATES:
        col = "C_" + name
        m = search_metrics(search, col)
        cand_rows.append({
            "Candidat": name, "Scope": scope, "Shrink_Lambda": lam,
            "Fallback_0_paiement": fb,
            "Phase": "recherche", "N_paid": m["n_paid"],
            "MAE_model": m["mae_model"], "MAE_baseline": m["mae_baseline"],
            "Gain_pct": m["gain_pct"], "Folds": m["n_folds"],
            "Folds_mieux": m["n_folds_better"], "Fold_win_rate": m["fold_win_rate"],
            "Critere_a": m["crit_a_gain"], "Critere_b": m["crit_b_folds"],
            "Eligible": bool(m["crit_a_gain"] and m["crit_b_folds"]),
        })
    search_table = pd.DataFrame(cand_rows)
    eligible = search_table[search_table["Eligible"]]
    chosen = None
    if not eligible.empty:
        chosen = str(eligible.sort_values("MAE_model").iloc[0]["Candidat"])
    print("\n== Phase de recherche (test < 2025) ==")
    print(search_table[["Candidat", "Gain_pct", "Fold_win_rate", "Critere_a",
                        "Critere_b", "Eligible"]].round(3).to_string(index=False))

    # --- phase 2 : confirmation 2025-2026, règle complète a-d ---------------
    decisions = {}
    for name, _scope, _lam, _fb in CANDIDATES:
        col = "C_" + name
        decisions[name] = fp.decision_rule(
            confirm, col, REFERENCE_COL, min_gain_pct=MIN_GAIN_PCT,
            min_fold_win_rate=MIN_FOLD_WIN_RATE, n_boot=N_BOOT, seed=SEED,
            cluster_col="End_Customer")

    # --- performances par sous-groupe (calculées AVANT le gate : le §9 de
    #     l'audit impose « absence de forte régression sur les nouveaux
    #     clients et régimes historiques ») -----------------------------------
    sub_cols = {REFERENCE_NAME: REFERENCE_COL, "repli_segment": "C_v1_repli_segment"}
    sub_label = {"v1_repli_segment": "repli_segment"}
    if chosen and chosen not in sub_label:
        sub_cols["candidat_retenu"] = "C_" + chosen
        sub_label[chosen] = "candidat_retenu"
    sub_rows = subgroup_table(pool, sub_cols)
    sub_df = pd.DataFrame(sub_rows)
    sub_df.to_csv(OUT / "subgroup_performance.csv", index=False, encoding="utf-8")
    print("écrit : data/outputs/subgroup_performance.csv (%d lignes)" % len(sub_df))

    # --- distribution (Brier corrigé) + critères de publication du §9 --------
    dist = read_distribution_metrics()
    if chosen is None:
        chosen_decision = {"decision": False,
                           "reason": "aucun candidat éligible en phase de recherche "
                                     "(gain >= %.0f%% et >= %.0f%% de plis gagnants)"
                                     % (MIN_GAIN_PCT, 100 * MIN_FOLD_WIN_RATE),
                           "crit_a_gain": False, "crit_b_folds": False,
                           "crit_c_ci": False, "crit_d_wilcoxon": False,
                           "gain_pct": np.nan, "fold_win_rate": np.nan}
        extra_blocks = ["aucun candidat éligible en phase de recherche"]
    else:
        chosen_decision = decisions[chosen]
        extra_blocks = regression_blocks(sub_rows, sub_label.get(chosen))
    if dist.get("convention") != "event_probability":
        extra_blocks.append("métriques Brier/IBS non recalculées avec la convention "
                            "corrigée event_probability")
    if not (OUT / "audit_final" / "brier.json").exists():
        extra_blocks.append("artefacts de distribution absents "
                            "(data/outputs/audit_final/brier.json)")
    if not (fp.VERSION and SEED):
        extra_blocks.append("version ou seed du pipeline absente : reproduction impossible")
    dataset_sha = sha256_file(dataset_path)

    gate = bl.publication_gate(chosen_decision, extra_blocks=extra_blocks,
                               label="candidat=%s" % (chosen or "aucun"))
    retained = chosen if chosen_decision.get("decision") else REFERENCE_NAME
    print("\n== Phase de confirmation (%s) ==" % ", ".join(str(y) for y in HOLDOUT_YEARS))
    print("candidat retenu :", chosen or "aucun",
          "| décision règle a-d :", bool(chosen_decision.get("decision")),
          "| publication :", "AUTORISÉE" if gate["allowed"] else "BLOQUÉE")

    # --- référence obligatoire, sur les deux fenêtres ------------------------
    ref_search = search_metrics(search, REFERENCE_COL, REFERENCE_COL)
    ref_confirm = search_metrics(confirm, REFERENCE_COL, REFERENCE_COL)
    ref_all = search_metrics(pool, REFERENCE_COL, REFERENCE_COL)

    # --- gains par pli du candidat de confirmation ---------------------------
    plis_gagnants = []
    if chosen is not None:
        ftab = fold_mae_table(confirm, "C_" + chosen)
        plis_gagnants = ftab.to_dict("records")

    # --- candidats : recherche + confirmation --------------------------------
    cand_out = []
    for row in cand_rows:
        d = decisions[row["Candidat"]]
        cand_out.append({**row,
                         "Confirmation_gain_pct": to_jsonable(d.get("gain_pct")),
                         "Confirmation_fold_win_rate": to_jsonable(d.get("fold_win_rate")),
                         "Confirmation_mae_model": to_jsonable(d.get("mae_model")),
                         "Confirmation_mae_baseline": to_jsonable(d.get("mae_baseline")),
                         "Confirmation_decision": bool(d.get("decision", False)),
                         "Critere_c_ci": bool(d.get("crit_c_ci", False)),
                         "Critere_d_wilcoxon": bool(d.get("crit_d_wilcoxon", False))})
    cand_df = pd.DataFrame(cand_out)
    cand_df.to_csv(OUT / "production_candidates.csv", index=False, encoding="utf-8")
    print("écrit : data/outputs/production_candidates.csv (%d lignes)" % len(cand_df))

    # --- décision de sélection ---------------------------------------------
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    # la règle publiée dans le code doit être exactement celle issue du vote
    published = {"fallback": "global" if retained == REFERENCE_NAME
                 else next(c[3] for c in CANDIDATES if c[0] == retained),
                 "shrink_lambda": 0.0 if retained == REFERENCE_NAME
                 else next(c[2] for c in CANDIDATES if c[0] == retained),
                 "scope": "ladder" if retained == REFERENCE_NAME
                 else next(c[1] for c in CANDIDATES if c[0] == retained),
                 "min_history": bl.MIN_HISTORY_MEDIAN}
    code_rule = bl.published_rule()
    if published != code_rule:
        raise SystemExit(
            "incohérence entre la règle publiée par la sélection (%s) et la règle "
            "codée dans baseline.published_rule() (%s) : régénérer le rapport ou "
            "mettre à jour baseline.PUBLISHED_*" % (published, code_rule))
    selected = {
        "nom": retained,
        "scope": published["scope"],
        "shrink_lambda": published["shrink_lambda"],
        "fallback": published["fallback"],
        "type": "baseline" if retained == REFERENCE_NAME else "candidat_selectionne",
    }
    report = {
        "generated_at": now,
        "generator": "analyses/tools/run_production_selection.py",
        "pipeline_version": fp.VERSION,
        "bundle_version": BUNDLE_VERSION,
        "protocole": {
            "type": "validation temporelle imbriquée",
            "recherche": "plis de test < %d" % min(HOLDOUT_YEARS),
            "confirmation": [int(y) for y in HOLDOUT_YEARS],
            "criteres": {
                "a": "gain MAE pooled >= %.0f%%" % MIN_GAIN_PCT,
                "b": ">= %.0f%% des plis de recherche gagnants" % (100 * MIN_FOLD_WIN_RATE),
                "c": "IC95 bootstrap par client de la différence d'erreur exclut 0",
                "d": "Wilcoxon apparié par client p < 0,05 en faveur du candidat",
                "e": "pas de forte régression (> %.0f%% de MAE) sur les nouveaux "
                     "clients ni sur les régimes de termes" % MAX_REGRESSION_PCT,
                "f": "Brier/IBS recalculés avec la convention event_probability",
                "g": "reproduction assurée : seed, version, hash des données et du code",
            },
            "regle": "aucun critère ne compense un autre ; défaut = baseline",
            "n_boot": N_BOOT,
            "seed": SEED,
        },
        "published_rule": published,
        "data": {
            "path": os.path.relpath(str(dataset_path), str(ROOT)).replace("\\", "/"),
            "sha256": sha256_file(dataset_path),
            "rows_raw": int(raw_rows),
            "rows_eligible": int(len(df)),
            "paid": int((df["Event"] == 1).sum()),
            "censored": int((df["Event"] == 0).sum()),
            "cutoff": str(pd.to_datetime(df["Data_Cutoff_Date"]).max().date()),
            "folds": json.loads(folds.to_json(orient="records", date_format="iso")),
            "excluded_years": excluded,
        },
        "baseline_reference": {
            "nom": REFERENCE_NAME,
            "colonne": REFERENCE_COL,
            "regle": bl.fallback_rules()[0]["condition"] + " -> médiane client ; "
                     "1-2 -> moyenne client ; 0 -> médiane globale",
            "mae_tous_plis": ref_all["mae_model"],
            "mae_recherche": ref_search["mae_model"],
            "mae_confirmation": ref_confirm["mae_model"],
            "statut": "référence obligatoire : conservée si aucun candidat n'est prouvé",
        },
        "candidats": cand_out,
        "selection": {
            "phase_recherche": {
                "annees": sorted(int(y) for y in search["Test_Year"].unique()),
                "candidats_eligibles": eligible["Candidat"].tolist() if not eligible.empty else [],
                "candidat_retenu": chosen,
                "criteres_a_b": {r["Candidat"]: {"a": r["Critere_a"], "b": r["Critere_b"]}
                                 for r in cand_rows},
            },
            "phase_confirmation": {
                "annees": [int(y) for y in HOLDOUT_YEARS],
                "decision": decisions.get(chosen) if chosen else chosen_decision,
                "plis_gagnants": plis_gagnants,
                "ic95": (decisions.get(chosen) or {}).get("diff_ci") if chosen else None,
                "wilcoxon": (decisions.get(chosen) or {}).get("wilcoxon") if chosen else None,
            },
            "modele_retenu": retained,
            "date_decision": now,
        },
        "distributions": dist,
        "sous_groupes": sub_rows,
        "publication_gate": gate,
        "limites": [
            "Les résultats poolés T6 (tous plis confondus, %s) ont été consultés avant "
            "la conception de ce protocole : la fenêtre 2025-2026 n'est donc pas vierge "
            "de toute consultation préalable, même si la sélection est ici imbriquée."
            % ("analyses/data/outputs/optimisation/T6_history_shrinkage.csv"),
            "Le rapport de distribution (Brier/IBS) est lu depuis l'audit final : il "
            "compare des distributions, pas la règle ponctuelle sélectionnée ici.",
            "Le régime de termes est dérivé de Payment_Terms_Parse_Status "
            "(parsed / missing / custom_or_unparsed) : les colonnes Terms_Available et "
            "Is_Pennylane n'existent pas encore dans le dataset (P1 de l'audit).",
        ],
        "artefacts": {
            "candidates": "data/outputs/production_candidates.csv",
            "subgroups": "data/outputs/subgroup_performance.csv",
            "gate": "data/outputs/publication_gate.json",
            "bundle": "models/production/production_bundle.json",
            "documentation": "docs/DECISION_MODELE_PRODUCTION.md",
        },
        "runtime_s": round(time.time() - t0, 1),
    }
    dump_json(OUT / "model_selection_report.json", report)
    dump_json(OUT / "publication_gate.json", gate)

    code_files = {
        "src/prediction/baseline.py": ROOT / "src" / "prediction" / "baseline.py",
        "src/prediction/final_pipeline.py": ROOT / "src" / "prediction" / "final_pipeline.py",
        "tools/run_production_selection.py": Path(__file__).resolve(),
    }
    write_production_bundle(df, selected, to_jsonable(chosen_decision), gate,
                            dataset_path, code_files)

    print("\nModèle retenu : %s" % retained)
    print("Publication : %s" % ("autorisée" if gate["allowed"] else "bloquée"))
    if gate["reasons"]:
        for r in gate["reasons"]:
            print("  -", r)
    print("Terminé en %.1f s" % (time.time() - t0))
    return report


if __name__ == "__main__":
    main()
