# -*- coding: utf-8 -*-
"""Protocole 80/20 applique a l'instantane Power BI ``Fact_Revenue.parquet``.

Deux decoupes comparees sur les 271 factures de l'instantane :

  * **chronologique** (protocole du projet, notebook
    ``04_survival_model_2``) : le bloc test est le plus recent, aucun client
    ni aucune date ne franchit la frontiere ;
  * **aleatoire** (seed 2026) : controle de fuite — le modele est entraine
    sur des factures posterieures au bloc test.

Protocole, identique pour les deux decoupes :
  1. decoupe du bloc d'entrainement en train / validation interne ;
  2. selection sur validation de la configuration RSF (moteur maison) et du
     poids alpha du Blend (grille 0 -> 1) ;
  3. evaluation unique sur le bloc test : BG, BM, BD (regles publiees),
     RSF, Blend ;
  4. gate de publication (criteres a-d, ``decision_rule`` +
     ``baseline.publication_gate``), plis = trimestres du bloc test.

Les fonctions ``split_dates``, ``prepare``, ``score_truth``, ``fit_predict``
et ``point_scores`` sont extraites du notebook 04_2 (AST) : le protocole
audite n'est pas reecrit ici.

Execution (depuis analyses/ ou la racine du depot) :
    python -X utf8 tools/run_split_80_20.py [--protocol {chrono,random,both}]

Sorties (data/outputs/split_80_20_parquet/) :
    apercu_modeles.csv               apercu par protocole et par modele
    tuning.csv                       configurations et poids testes en interne
    publication_gate_split_80_20.json decision et raisons par candidat
    predictions_test.csv             predictions et verite du bloc test
    split.csv                        affectation de chaque facture
    resume_split_80_20.md            rapport de l'execution
"""
from __future__ import annotations

import argparse
import ast
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from lifelines import KaplanMeierFitter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction import baseline as bl                  # noqa: E402
from prediction import final_pipeline as fp            # noqa: E402
from prediction.powerbi_history import prepare_powerbi_history  # noqa: E402
from utils import paths as upaths                      # noqa: E402

SOURCE = upaths.raw_dir() / "powerbi" / "Fact_Revenue.parquet"
NOTEBOOK = ROOT / "notebooks" / "04_survival_model_2.ipynb"
OUT_DIR = upaths.outputs_dir() / "split_80_20_parquet"

REFERENCE_COL = "BD"
REFERENCE_LABEL = "Baseline_Mediane_Client (BD)"
N_BOOT = 500
SEED = fp.SEED
MIN_GAIN_PCT = 2.0
MIN_FOLD_WIN_RATE = 0.6
MIN_CLIENTS_TEST = 6

# Configurations evaluees : moteur maison uniquement (scikit-survival absent
# de cet environnement, le notebook 04_2 utilise donc ``engine='house'``).
CONFIGS = [
    {"id": "house_business_80", "engine": "house", "trees": 80,
     "leaf": 10, "depth": 8, "features": "business"},
    {"id": "house_business_200", "engine": "house", "trees": 200,
     "leaf": 10, "depth": 8, "features": "business"},
    {"id": "house_history_200", "engine": "house", "trees": 200,
     "leaf": 10, "depth": 8, "features": "history"},
]

MODELS = [
    ("Baseline_Globale", "BG", "Mediane globale du train"),
    ("Baseline_Moyenne_Client", "BM", "Moyenne client"),
    (REFERENCE_LABEL, "BD", "Regle publiee - reference"),
    ("RSF Q50", "RSF", "Random Survival Forest (moteur maison)"),
    ("Blend", "Blend", "alpha x BD + (1-alpha) x RSF"),
]

RESERVES = [
    "jeu non audite : controles qualite du notebook 02 non executes sur "
    "l'instantane Power BI",
    "decoupe 80/20 en un seul bloc de test : le critere b est mesure sur les "
    "trimestres de ce bloc, le critere d sur ses clients",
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
# Protocole extrait du notebook 04_2
# ---------------------------------------------------------------------------
def load_notebook_protocol(data: pd.DataFrame) -> dict:
    nb = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
    ns = {"pd": pd, "np": np, "fp": fp, "bl": bl, "SEED": SEED,
          "data": data, "KaplanMeierFitter": KaplanMeierFitter}

    src3 = "".join(nb["cells"][3]["source"])
    tree = ast.parse(src3)
    node = next(n for n in tree.body
                if isinstance(n, ast.FunctionDef) and n.name == "split_dates")
    mod = ast.Module(body=[node], type_ignores=[])
    ast.fix_missing_locations(mod)
    exec(compile(mod, str(NOTEBOOK), "exec"), ns)      # noqa: S102

    exec("".join(nb["cells"][5]["source"]), ns)        # noqa: S102
    return ns


# ---------------------------------------------------------------------------
# Decoupes
# ---------------------------------------------------------------------------
def random_split(frame: pd.DataFrame, ratio: float,
                 seed: int) -> tuple[pd.DataFrame, pd.DataFrame, pd.Timestamp]:
    idx = frame.index.to_numpy().copy()
    np.random.default_rng(seed).shuffle(idx)
    cut = int(round(ratio * len(frame)))
    train = frame.loc[idx[:cut]].sort_values(["Invoice_Date", "Invoice_ID"])
    test = frame.loc[idx[cut:]].sort_values(["Invoice_Date", "Invoice_ID"])
    boundary = pd.Timestamp(test["Invoice_Date"].min())
    return train, test, boundary


def build_data() -> tuple[pd.DataFrame, dict]:
    hist = prepare_powerbi_history(SOURCE)
    for col in ("Invoice_Date", "Date_Paid", "Data_Cutoff_Date"):
        hist[col] = pd.to_datetime(hist[col], errors="coerce").dt.normalize()
    cutoff = pd.Timestamp(hist["Data_Cutoff_Date"].max()).normalize()
    data = fp.apply_closing(hist, cutoff).sort_values(
        ["Invoice_Date", "Invoice_ID"]).reset_index(drop=True)
    assert data["Duration"].ge(0).all()
    info = {
        "source": upaths.relative_path(SOURCE),
        "sha256": upaths.sha256_file(SOURCE),
        "factures": int(len(data)),
        "clients": int(data["End_Customer"].nunique()),
        "cloture": str(cutoff.date()),
        "payees": int((data["Event"] == 1).sum()),
        "censurees": int((data["Event"] == 0).sum()),
        "periode": f"{data['Invoice_Date'].min().date()} -> {data['Invoice_Date'].max().date()}",
    }
    return data, info


# ---------------------------------------------------------------------------
# Evaluation d'un protocole
# ---------------------------------------------------------------------------
def tune(protocol: str, train_block: pd.DataFrame, val_block: pd.DataFrame,
         train_cutoff: pd.Timestamp, val_end: pd.Timestamp,
         proto: dict) -> tuple[dict, float, pd.DataFrame]:
    """Selection de la configuration RSF et du poids alpha du Blend."""
    rows = []
    for config in CONFIGS:
        t0 = time.perf_counter()
        res = proto["fit_predict"](train_block, val_block, train_cutoff, config)
        res["Duration"], res["Event"] = proto["score_truth"](val_block, val_end)
        paid = res["Event"].eq(1)
        dur = pd.to_numeric(res.loc[paid, "Duration"], errors="coerce").to_numpy(float)
        rsf = fp.metrics_rows(dur, pd.to_numeric(res.loc[paid, "RSF"], errors="coerce").to_numpy(float))
        bd = fp.metrics_rows(dur, pd.to_numeric(res.loc[paid, "BD"], errors="coerce").to_numpy(float))
        rows.append({
            "Protocole": protocol, "Configuration": config["id"],
            "Arbres": config["trees"], "Feuilles": config["leaf"],
            "Profondeur": config["depth"], "Variables": config["features"],
            "N validation": int(paid.sum()),
            "MAE RSF (j)": round(rsf["MAE"], 3),
            "MAE BD (j)": round(bd["MAE"], 3),
            "Gain RSF vs BD (%)": round(100.0 * (bd["MAE"] - rsf["MAE"]) / bd["MAE"], 3),
            "Secondes": round(time.perf_counter() - t0, 1),
        })
        res["_config"] = config["id"]
        if "oof" not in tune.__dict__:
            tune.oof = {}
        tune.oof.setdefault(protocol, {})[config["id"]] = res
    table_df = pd.DataFrame(rows).sort_values("MAE RSF (j)")
    best_id = table_df.iloc[0]["Configuration"]
    best = next(c for c in CONFIGS if c["id"] == best_id)
    oof = tune.oof[protocol][best_id]

    paid = oof["Event"].eq(1)
    dur = pd.to_numeric(oof.loc[paid, "Duration"], errors="coerce").to_numpy(float)
    bd = pd.to_numeric(oof.loc[paid, "BD"], errors="coerce").to_numpy(float)
    rsf = pd.to_numeric(oof.loc[paid, "RSF"], errors="coerce").to_numpy(float)
    alphas = np.linspace(0, 1, 21)
    scores = {float(a): float(np.mean(np.abs(dur - (a * bd + (1 - a) * rsf))))
              for a in alphas}
    alpha = min(scores, key=lambda a: (scores[a], -a))
    primary = "Blend" if scores[alpha] < scores[0.0] else "RSF"
    say(f"[{protocol}] configuration retenue : {best_id} "
        f"(MAE validation {table_df.iloc[0]['MAE RSF (j)']:.3f} j)")
    say(f"[{protocol}] poids baseline alpha = {alpha:.2f} ; candidat ponctuel = {primary}")
    tune.oof[protocol]["_alpha"] = alpha
    tune.oof[protocol]["_primary"] = primary
    tune.oof[protocol]["_scores"] = scores
    return best, float(alpha), table_df


def evaluate(protocol: str, train_block: pd.DataFrame, test_block: pd.DataFrame,
             train_cutoff: pd.Timestamp, test_end: pd.Timestamp,
             best: dict, alpha: float, proto: dict,
             split_kind: str) -> tuple[pd.DataFrame, dict]:
    say()
    say(f"[{protocol}] decoupe {split_kind} : entrainement {len(train_block)} factures "
        f"({train_block['Invoice_Date'].min().date()} -> {train_block['Invoice_Date'].max().date()}) | "
        f"test {len(test_block)} factures "
        f"({test_block['Invoice_Date'].min().date()} -> {test_block['Invoice_Date'].max().date()})")
    say(f"[{protocol}] clients test : {test_block['End_Customer'].nunique()} | "
        f"payees test : {int((test_block['Event'] == 1).sum())}")

    t0 = time.perf_counter()
    final = proto["fit_predict"](train_block, test_block, train_cutoff, best)
    final["Duration"], final["Event"] = proto["score_truth"](test_block, test_end)
    final["End_Customer"] = final["Customer"]
    say(f"[{protocol}] inférence RSF : {time.perf_counter() - t0:.1f} s")

    final["Blend"] = alpha * pd.to_numeric(final["BD"]) + (1 - alpha) * pd.to_numeric(final["RSF"])
    train_closed = fp.apply_closing(train_block, train_cutoff)
    paid = train_closed.loc[train_closed["Event"] == 1, "Duration"].astype(float)
    gmed = float(paid.median()) if len(paid) else 0.0
    gmean = float(paid.mean()) if len(paid) else 0.0
    final["BG"] = gmed
    cust_mean = (train_closed.loc[train_closed["Event"] == 1]
                 .groupby("End_Customer")["Duration"].mean().astype(float))
    final["BM"] = np.where(final["Hist_Paid_Count"] > 0,
                           pd.Series(final["End_Customer"]).map(cust_mean)
                           .fillna(gmean).to_numpy(),
                           gmean)
    final["Fold"] = pd.to_datetime(final["Invoice_Date"]).dt.to_period("Q").astype(str)
    final["Split"] = protocol
    final["Protocole"] = split_kind

    pred_paid = final[final["Event"].eq(1)].copy()
    dur = pd.to_numeric(pred_paid["Duration"], errors="coerce").to_numpy(float)
    mae_ref, _ = fp.pooled_mae(dur, pd.to_numeric(pred_paid[REFERENCE_COL],
                                                   errors="coerce").to_numpy(float))
    n_clients = int(pred_paid["End_Customer"].nunique())
    say(f"[{protocol}] observations payees testees : {len(pred_paid)} | MAE reference BD "
        f"{mae_ref:.3f} j | repli baseline sur le RSF : {int(final['Median_Fallback'].sum())}")

    rows, gates = [], {}
    for label, col, desc in MODELS:
        x = pd.to_numeric(pred_paid[col], errors="coerce").to_numpy(float)
        mae, n = fp.pooled_mae(dur, x)
        medae = float(np.nanmedian(np.abs(x - dur))) if n else np.nan
        gain = 100.0 * (mae_ref - mae) / mae_ref if mae_ref > 0 else np.nan
        if col == REFERENCE_COL:
            statut, crits = "PUBLIEE", "reference publiee"
            ci_lo = ci_hi = p_wil = np.nan
            reasons = ["reference obligatoire : la regle publiee ne se remplace "
                       "que par un candidat dont le gate est ouvert"]
            gate = {"allowed": False, "published": True, "reasons": reasons}
        else:
            decision = fp.decision_rule(
                pred_paid, col, REFERENCE_COL, min_gain_pct=MIN_GAIN_PCT,
                min_fold_win_rate=MIN_FOLD_WIN_RATE, n_boot=N_BOOT, seed=SEED)
            reserves = list(RESERVES)
            if n < len(pred_paid):
                reserves.append(f"couverture partielle : {int(n)}/{len(pred_paid)} factures test")
            if n_clients < MIN_CLIENTS_TEST:
                reserves.append(f"echantillon client insuffisant : {n_clients} clients testes "
                                f"({MIN_CLIENTS_TEST} requis) - critere d non mesurable")
            if "crit_a_gain" in decision:
                gate = bl.publication_gate(decision, extra_blocks=reserves,
                                           label=f"{protocol}/{col}")
                crits = " ".join(f"{k}:{'oui' if decision.get(v) else 'non'}"
                                 for k, v in [("a", "crit_a_gain"), ("b", "crit_b_folds"),
                                              ("c", "crit_c_ci"), ("d", "crit_d_wilcoxon")])
                ci = decision.get("diff_ci") or {}
                ci_lo, ci_hi = ci.get("ci_lo", np.nan), ci.get("ci_hi", np.nan)
                wil = decision.get("wilcoxon") or {}
                p_wil = wil.get("p_value", np.nan)
            else:
                gate = {"allowed": False,
                        "reasons": [decision.get("reason", "non evaluable")]}
                crits = "non evaluable"
                ci_lo = ci_hi = p_wil = np.nan
            statut = "OK" if gate.get("allowed") else "FERMEE"
            reasons = list(gate.get("reasons", []))
        gates[col] = {"label": label, "statut": statut, **gate}
        rows.append({
            "Protocole": protocol, "Decoupe": split_kind, "Modele": label,
            "Statut publication": statut, "N": int(n),
            "MAE (j)": round(float(mae), 3) if np.isfinite(mae) else np.nan,
            "MedAE (j)": round(float(medae), 2) if np.isfinite(medae) else np.nan,
            "Gain vs BD (%)": round(float(gain), 3) if np.isfinite(gain) else np.nan,
            "IC95 ecart (j)": (f"[{ci_lo:.2f} ; {ci_hi:.2f}]" if np.isfinite(ci_lo)
                               and np.isfinite(ci_hi) else "n/a"),
            "Wilcoxon p": (f"{p_wil:.4f}" if np.isfinite(p_wil) else "n/a"),
            "Criteres a-d": crits,
            "Clients test": n_clients,
            "Raisons du blocage": " ; ".join(reasons),
            "Description": desc,
        })
    return final, {"table": pd.DataFrame(rows), "gates": gates, "pred_paid": pred_paid}


# ---------------------------------------------------------------------------
def run_protocol(protocol: str, data: pd.DataFrame, observation_end: pd.Timestamp,
                 proto: dict, tuning_rows: list[pd.DataFrame]) -> dict:
    section(f"PROTOCOLE {protocol.upper()}")
    if protocol == "chrono":
        train_block, test_block, boundary = proto["split_dates"](data, 0.8)
        train_end = boundary - pd.Timedelta(days=1)
        val_start = proto["split_dates"](train_block, 0.75)[2]
        tune_tr, tune_val = train_block[train_block["Invoice_Date"] < val_start], \
            train_block[train_block["Invoice_Date"] >= val_start]
        tune_cut = val_start - pd.Timedelta(days=1)
        val_end = observation_end
        split_kind = "chronologique (frontiere le %s)" % boundary.date()
    else:
        train_block, test_block, boundary = random_split(data, 0.8, SEED)
        train_end = observation_end
        tune_tr, tune_val, _ = random_split(train_block, 0.75, SEED + 1)
        tune_cut = observation_end
        val_end = observation_end
        split_kind = "aleatoire (seed %d)" % SEED

    assert set(train_block["Invoice_ID"]).isdisjoint(test_block["Invoice_ID"])
    assert set(tune_tr["Invoice_ID"]).isdisjoint(tune_val["Invoice_ID"])

    best, alpha, tdf = tune(protocol, tune_tr, tune_val, tune_cut, val_end, proto)
    tuning_rows.append(tdf)
    final, res = evaluate(protocol, train_block, test_block, train_end,
                          observation_end, best, alpha, proto, split_kind)

    say()
    say(f"[{protocol}] apercu du bloc test :")
    show = res["table"].drop(columns=["Raisons du blocage", "Description", "Decoupe"])
    say(table(show))
    say()
    say(f"[{protocol}] blocages :")
    for _, r in res["table"].iterrows():
        if r["Statut publication"] == "PUBLIEE":
            continue
        say(f"  - {r['Modele']} : {r['Statut publication']}")
        for reason in str(r["Raisons du blocage"]).split(" ; "):
            if reason:
                say(f"      · {reason}")
    return {"final": final, **res, "split_kind": split_kind,
            "train": len(train_block), "test": len(test_block),
            "alpha": alpha, "best": best["id"]}


# ---------------------------------------------------------------------------
def main(argv=None) -> int:
    global N_BOOT
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--protocol", choices=("chrono", "random", "both"),
                        default="both")
    parser.add_argument("--n-boot", type=int, default=N_BOOT)
    args = parser.parse_args(argv)
    N_BOOT = int(args.n_boot)

    if not SOURCE.is_file():
        print(f"Instantane absent : {SOURCE}", file=sys.stderr)
        return 1

    say(f"Execution du {datetime.now(timezone.utc).isoformat(timespec='seconds')}")
    say(f"Source : {upaths.relative_path(SOURCE)}")
    data, info = build_data()
    section("SOURCE — instantane Power BI Fact_Revenue.parquet")
    say(table(pd.DataFrame([
        ("Fichier", info["source"]), ("Empreinte SHA-256", info["sha256"][:16] + "…"),
        ("Factures", info["factures"]), ("Clients", info["clients"]),
        ("Periode", info["periode"]), ("Cloture", info["cloture"]),
        ("Payees", info["payees"]), ("Censurees", info["censurees"]),
    ], columns=["Mesure", "Valeur"])))
    if info["censurees"] == 0:
        say("Alerte : instantane sans facture censuree — la censure n'est pas "
            "eprouvee par ce jeu.")

    proto = load_notebook_protocol(data)
    observation_end = pd.Timestamp(info["cloture"])

    protocols = ["chrono", "random"] if args.protocol == "both" else [args.protocol]
    tuning_rows: list[pd.DataFrame] = []
    results = {}
    for p in protocols:
        results[p] = run_protocol(p, data, observation_end, proto, tuning_rows)

    section("SYNTHÈSE")
    all_tables = pd.concat([r["table"] for r in results.values()], ignore_index=True)
    piv = all_tables.pivot_table(index="Modele", columns="Protocole",
                                 values=["MAE (j)", "Gain vs BD (%)"])
    piv.columns = [f"{m} · {p}" for m, p in piv.columns]
    piv = piv.reindex([m for m, _, _ in MODELS]).reset_index()
    say("Comparaison des deux decoupes (MAE et gain vs BD, en jours / %) :")
    say(table(piv))

    if "chrono" in results:
        t = results["chrono"]["table"]
        cand = t[t["Modele"] != REFERENCE_LABEL]
        best_row = cand.loc[cand["MAE (j)"].idxmin()]
        say()
        say(f"Decoupe chronologique (celle du projet) — meilleur modele : "
            f"{best_row['Modele']} (MAE {best_row['MAE (j)']:.3f} j, "
            f"gain {best_row['Gain vs BD (%)']:+.3f} %, publication "
            f"{best_row['Statut publication']}).")
        ouverts = [c for c, g in results["chrono"]["gates"].items()
                   if g.get("allowed")]
        say(f"Candidats avec gate ouvert : {len(ouverts)} sur "
            f"{len(results['chrono']['gates']) - 1} evalues.")
    if "random" in results and "chrono" in results:
        say("Lecture : les chiffres du protocole aleatoire sont a rejeter (le "
            "bloc test est melange au bloc d'entrainement) ; ils sont affichés "
            "uniquement pour mesurer l'ecart de fuite.")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    all_tables.to_csv(OUT_DIR / "apercu_modeles.csv", index=False, encoding="utf-8")
    pd.concat(tuning_rows, ignore_index=True).to_csv(OUT_DIR / "tuning.csv",
                                                     index=False, encoding="utf-8")
    finals, splits = [], []
    for p, r in results.items():
        f = r["final"]
        keep = ["Invoice_ID", "End_Customer", "Invoice_Date", "Date_Paid", "Amount",
                "Event", "Duration", "Hist_Paid_Count", "Fold", "Split",
                "BG", "BM", "BD", "RSF", "Blend", "Q25", "Q75",
                "Median_Fallback", "P30", "P60", "P90"]
        keep = [c for c in keep if c in f.columns]
        finals.append(f[keep])
        splits.append(pd.DataFrame({
            "Protocole": p, "Decoupe": r["split_kind"],
            "Invoice_ID": f["Invoice_ID"], "Invoice_Date": f["Invoice_Date"],
            "Bloc": np.where(f["Invoice_ID"].isin(
                results[p]["pred_paid"]["Invoice_ID"]), "test", "entrainement"),
        }))
    pd.concat(finals, ignore_index=True).to_csv(OUT_DIR / "predictions_test.csv",
                                                index=False, encoding="utf-8")
    pd.concat(splits, ignore_index=True).to_csv(OUT_DIR / "split.csv", index=False,
                                                encoding="utf-8")

    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generator": "analyses/tools/run_split_80_20.py",
        "source": info["source"], "sha256": info["sha256"],
        "cloture": info["cloture"], "factures": info["factures"],
        "n_boot": N_BOOT, "seed": SEED,
        "protocole": {
            "selection": "notebook 04_survival_model_2 (split_dates, prepare, fit_predict)",
            "moteur": "RandomSurvivalForest maison (scikit-survival absent)",
            "regle": ("gain>=%.0f%% AND >=%.0f%% trimestres test ET IC95 client "
                      "exclut 0 AND Wilcoxon p<0.05" % (MIN_GAIN_PCT, 100 * MIN_FOLD_WIN_RATE)),
            "reserves": list(RESERVES),
        },
        "resultats": {
            p: {"decoupe": r["split_kind"], "entrainement": r["train"],
                "test": r["test"], "alpha": r["alpha"], "configuration": r["best"],
                "gates": r["gates"]}
            for p, r in results.items()
        },
    }
    (OUT_DIR / "publication_gate_split_80_20.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, default=str) + "\n",
        encoding="utf-8")
    (OUT_DIR / "resume_split_80_20.md").write_text("\n".join(REPORT) + "\n",
                                                  encoding="utf-8")
    print()
    print("Sorties ecrites dans", upaths.relative_path(OUT_DIR) + "/")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
