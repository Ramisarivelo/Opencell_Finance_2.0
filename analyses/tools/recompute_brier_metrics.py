# -*- coding: utf-8 -*-
"""Recalcul des metriques Brier / IBS / calibration APRES correction de la formule IPCW.

Execution (chemins resolus par rapport a ce fichier, indifferemment de la racine) :

    python -X utf8 tools\recompute_brier_metrics.py

    # une fois run_final_audit.py relance (artefacts de production republies) :
    & "...\\python.exe" -X utf8 tools\\recompute_brier_metrics.py --before-dir data\\outputs\\audit_final_legacy_20260928

Principes
---------
- **Lecture seule** : aucun fichier existant n'est ecrase ; aucune prediction ni MAE
  n'est recalculee. Source unique : ``data/outputs/audit_final/pred_df.parquet``
  (colonnes Duration, Event, Fold et probabilites).
- ``--before-dir`` designe le dossier des artefacts **avant correction** ; les champs
  ``*_before`` et les deltas sont alors lus la, tandis que ``meta.sources`` continue de
  pointer les artefacts de production courants (sha256).
- Chaque sortie porte une **meta** : version du pipeline, date UTC, sha256 des
  entrees (courantes et avant), convention de metrique, versions des paquets.
- Comparaison ``sksurv.metrics.brier_score`` / ``integrated_brier_score``
  (meme echantillon train = test = evaluation), plus controle de coherence avec la
  production actuelle.

Sorties dans data/outputs/audit_final/ :
    fold_brier_corrected.json
    brier_corrected.json
    ibs_corrected.json
    calibration_corrected.json
"""
from __future__ import annotations

import hashlib
import json
import platform
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import prediction.final_pipeline as fp  # noqa: E402

OUT = ROOT / "data" / "outputs" / "audit_final"
HORIZONS = [30, 60, 90]


# ---------------------------------------------------------------------------
# Utilitaires
# ---------------------------------------------------------------------------
def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _load(name: str, directory: Path = OUT):
    with open(directory / name, "r", encoding="utf-8") as f:
        return json.load(f)


def _save(name: str, payload: dict) -> None:
    with open(OUT / name, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, ensure_ascii=False, allow_nan=False,
                  default=str)
    print("ecrit :", name)


def _num(v):
    """Normalise un scalaire : None si non fini (JSON strict), sinon float."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if np.isfinite(f) else None


def _meta(source_names: list[str], before_dir: Path = OUT,
          before_names: list[str] | None = None) -> dict:
    def _ver(mod: str):
        try:
            return __import__(mod).__version__
        except Exception:
            return None

    def _hashes(directory: Path, names: list[str]):
        out = {}
        for n in names:
            p = directory / n
            if p.exists():
                out[n] = {"sha256": _sha256(p), "bytes": p.stat().st_size}
        return out

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generator": "analyses/tools/recompute_brier_metrics.py",
        "pipeline_version": getattr(fp, "VERSION", None),
        "metric_convention": fp.BRIER_CONVENTION,
        "metric_formula": "BS(h)=(1/n)*SUM[ y*(1-p)^2/G(T) + I(T>h)*p^2/G(h) ]",
        "censoring_rule": "censure avant h : poids 0, conservee dans le denominateur n",
        "unobservable_horizon": "nan (h<=0, aucun cas ni controle, h>=duree max observee)",
        "g_estimation": "KM de la censure sur l'echantillon d'evaluation, g_floor=0.01",
        "python": platform.python_version(),
        "packages": {m: _ver(m) for m in ["numpy", "pandas", "lifelines", "sksurv"]},
        "horizons": HORIZONS,
        "sources": _hashes(OUT, source_names),
        "before_dir": str(before_dir),
        "before_sources": _hashes(before_dir, before_names or source_names),
        "note": "recalcul sans re-entrainement : predictions et MAE inchanges",
    }


def _structured(dur: np.ndarray, ev: np.ndarray) -> np.ndarray:
    return np.array([(bool(a), float(b)) for a, b in zip(ev, dur)],
                    dtype=[("event", "?"), ("time", "<f8")])


def _col(model: str, h: int) -> str:
    """Nom de colonne de proba d'evenement dans pred_df.parquet."""
    return f"BP{h}" if model == "Baseline" else f"P{h}_{model}"


def _fold_label(model: str) -> str:
    """Libelle employe par final_pipeline dans fold_brier.json (« Baselines »)."""
    return "Baselines" if model == "Baseline" else model


# ---------------------------------------------------------------------------
def main() -> int:
    # --before-dir DIR : dossier contenant les artefacts d'origine a comparer
    # (utile une fois que run_final_audit.py a republie les valeurs corrigees).
    before_dir = OUT
    if "--before-dir" in sys.argv:
        before_dir = Path(sys.argv[sys.argv.index("--before-dir") + 1]).resolve()
        if not before_dir.is_dir():
            print(f"dossier --before-dir introuvable : {before_dir}")
            return 2

    pred = pd.read_parquet(OUT / "pred_df.parquet")
    before_brier = _load("brier.json", before_dir)     # {m}__{h} -> float
    before_ibs = _load("ibs.json", before_dir)         # {m} -> float
    before_cal = _load("calibration.json", before_dir)  # {m}__{h} -> float
    before_fold = _load("fold_brier.json", before_dir)  # [ {Fold, Brier_{h}_{m}} ]
    before_fold_cal = _load("fold_calibration.json", before_dir)

    models = sorted({k.rsplit("__", 1)[0] for k in before_brier})
    dur = pred["Duration"].to_numpy(float)
    ev = pred["Event"].to_numpy(int)

    # --- 1. Brier poolé corrigé -------------------------------------------------
    pooled: dict[str, float] = {}
    for m in models:
        for h in HORIZONS:
            k = f"{m}__{h}"
            col = _col(m, h)
            if col in pred.columns:
                pooled[k] = fp.ipcw_brier(dur, ev, pred[col].to_numpy(float), float(h))

    # --- 2. Brier par pli corrigé (meme schema que fold_brier.json) -------------
    fold_rows = []
    for f, sub in pred.groupby("Fold"):
        row = {"Fold": int(f)}
        for m in models:
            label = _fold_label(m)
            for h in HORIZONS:
                col = _col(m, h)
                if col in sub.columns:
                    row[f"Brier_{h}_{label}"] = fp.ipcw_brier(
                        sub["Duration"].to_numpy(float),
                        sub["Event"].to_numpy(int),
                        sub[col].to_numpy(float), float(h))
        fold_rows.append(row)
    fold_rows.sort(key=lambda r: r["Fold"])

    # --- 3. IBS corrigé (trapezes des 3 horizons / 60) --------------------------
    ibs = {}
    xs = np.array([float(h) for h in HORIZONS])
    for m in models:
        ys = [pooled.get(f"{m}__{h}") for h in HORIZONS]
        if all(v is not None and np.isfinite(v) for v in ys):
            ibs[m] = float(np.trapezoid(ys, xs) / (xs[-1] - xs[0]))

    # --- 4. Calibration recalculee (formule independante de ipcw_brier) ---------
    from lifelines import KaplanMeierFitter
    km_all = KaplanMeierFitter().fit(dur, ev)
    cal = {}
    for m in models:
        for h in HORIZONS:
            col = _col(m, h)
            if col in pred.columns:
                obs = 1.0 - float(km_all.survival_function_at_times([float(h)])
                                  .to_numpy(dtype=float).ravel()[0])
                cal[f"{m}__{h}"] = float(pred[col].mean()) - obs

    # --- 5. Comparaison scikit-survival (train = test) --------------------------
    sk_brier, sk_ibs = {}, {}
    try:
        from sksurv.metrics import brier_score, integrated_brier_score
        y = _structured(dur, ev)
        for m in models:
            cols = [_col(m, h) for h in HORIZONS]
            if not all(c in pred.columns for c in cols):
                continue
            est = 1.0 - pred[cols].to_numpy(float)     # proba de survie pour sksurv
            try:
                _, sc = brier_score(y, y, est, np.array(HORIZONS, dtype=float))
                for h, v in zip(HORIZONS, sc):
                    sk_brier[f"{m}__{h}"] = float(v)
                sk_ibs[m] = float(integrated_brier_score(
                    y, y, est, np.array(HORIZONS, dtype=float)))
            except Exception as exc:
                print(f"  sksurv refuse {m} : {type(exc).__name__}: {exc}")
    except Exception as exc:
        print(f"  comparaison sksurv indisponible : {type(exc).__name__}: {exc}")

    # --- 6. Sorties --------------------------------------------------------------
    before_names = ["brier.json", "ibs.json", "calibration.json",
                    "fold_brier.json", "fold_calibration.json"]
    meta = _meta(["pred_df.parquet"] + before_names + ["pooled_point.json"],
                 before_dir=before_dir, before_names=before_names)

    keys = sorted(set(pooled) | set(before_brier))

    def _delta(new, old):
        return {k: (None if (new.get(k) is None or old.get(k) is None)
                    else _num(new[k] - old[k])) for k in keys}

    _save("brier_corrected.json", {
        "meta": meta,
        "brier_corrected": {k: _num(v) for k, v in sorted(pooled.items())},
        "brier_before": {k: before_brier.get(k) for k in keys},
        "delta_corrected_minus_before": _delta(pooled, before_brier),
        "brier_sksurv_train_eq_test": {k: _num(v) for k, v in sorted(sk_brier.items())},
        "delta_ours_minus_sksurv": _delta(pooled, sk_brier),
    })

    _save("fold_brier_corrected.json", {
        "meta": meta,
        "folds": fold_rows,
        "folds_before": before_fold,
    })

    _save("ibs_corrected.json", {
        "meta": meta,
        "ibs_corrected": {k: _num(v) for k, v in sorted(ibs.items())},
        "ibs_before": {k: before_ibs.get(k) for k in sorted(ibs)},
        "delta_corrected_minus_before": {
            k: (None if k not in before_ibs else _num(ibs[k] - before_ibs[k]))
            for k in sorted(ibs)},
        "ibs_sksurv_train_eq_test": {k: _num(v) for k, v in sorted(sk_ibs.items())},
        "delta_ours_minus_sksurv": {
            k: (None if k not in sk_ibs else _num(ibs[k] - sk_ibs[k]))
            for k in sorted(ibs) if k in sk_ibs},
    })

    _save("calibration_corrected.json", {
        "meta": meta,
        "calibration_corrected": {k: _num(v) for k, v in sorted(cal.items())},
        "calibration_before": {k: before_cal.get(k) for k in sorted(cal)},
        "delta_corrected_minus_before": _delta(cal, before_cal),
        "fold_calibration_before": before_fold_cal,
        "note": "la calibration ne depend pas de ipcw_brier : le delta attendu est nul",
    })

    # --- 7. Controles a l'ecran --------------------------------------------------
    print("\n== Brier poolé : avant -> apres | ecart sksurv ==")
    for k in keys:
        b, a, s = before_brier.get(k), pooled.get(k), sk_brier.get(k)
        if a is None or not np.isfinite(a):
            print(f"  {k:22s} avant {b if b is not None else float('nan'):8.4f}  "
                  f"apres    nan (horizon non observable)")
            continue
        print(f"  {k:22s} avant {b if b is not None else float('nan'):8.4f}  "
              f"apres {a:8.4f}  delta {a - (b if b is not None else 0):+8.4f} | "
              f"sksurv {s if s is not None else float('nan'):8.4f}  "
              f"ecart {a - s if s is not None else float('nan'):+8.4f}")

    print("\n== IBS ==")
    for m in sorted(ibs):
        b = before_ibs.get(m, float("nan"))
        s = sk_ibs.get(m, float("nan"))
        print(f"  {m:14s} avant {b:8.4f}  apres {ibs[m]:8.4f}  "
              f"delta {ibs[m] - b:+8.4f} | sksurv {s:8.4f}  ecart {ibs[m] - s:+8.4f}")

    worst = max((abs(cal[k] - before_cal[k]) for k in cal
                 if k in before_cal and before_cal[k] is not None), default=float("nan"))
    print(f"\n== Calibration : delta max |apres - avant| = {worst:.3e} (attendu 0) ==")

    # coherence avec les artefacts de production actuels (dossier OUT)
    def _close(a, b):
        try:
            return abs(float(a) - float(b)) < 1e-12
        except (TypeError, ValueError):
            return False

    prod_brier = _load("brier.json")
    coherent = (set(prod_brier) == set(pooled)
                and all(_close(prod_brier.get(k), pooled.get(k)) for k in pooled))
    prod_ibs = _load("ibs.json")
    coherent = coherent and (set(prod_ibs) == set(ibs)
                             and all(_close(prod_ibs.get(k), ibs.get(k)) for k in ibs))
    print(f"production actuelle (brier.json/ibs.json) identique au recalcul : {coherent}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
