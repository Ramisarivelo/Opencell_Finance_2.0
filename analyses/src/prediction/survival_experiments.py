"""Expériences parallèles de survie : scikit-survival (RSF + Gradient Boost),
audit Cox (hypothèse de risques proportionnels) et traitement des nouveaux clients.

Ce module N'ÉCRASE NI ne modifie le pipeline de production : il réutilise les
préparation/plis/métriques de `final_pipeline` afin que toutes les métriques soient
calculées de façon identique (walk-forward temporel, features point-in-time strictes,
préprocessing appris sur train seul, recensoring du train à sa clôture).

Si `scikit-survival` n'est pas installé, les cellules qui dépendent de sksurv
affichent un message documenté et renvoient des objets vides : le notebook
s'exécute sans erreur.
"""
from __future__ import annotations

import json
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

from . import final_pipeline as fp
from . import baseline as bl

try:
    from sksurv.util import Surv
    from sksurv.ensemble import RandomSurvivalForest, GradientBoostingSurvivalAnalysis
    from sksurv.metrics import concordance_index_ipcw
    SKSURV_AVAILABLE = True
    SK_VERSION = None
except Exception as _e:  # pragma: no cover - dépendance optionnelle
    Surv = None
    RandomSurvivalForest = None
    GradientBoostingSurvivalAnalysis = None
    concordance_index_ipcw = None
    SKSURV_AVAILABLE = False
    SK_VERSION = str(_e)


HISTORY_GROUPS = [
    ("nouveau (0 paiement)", 0, 0),
    ("faible (1-3 paiements)", 1, 3),
    ("moyen (4-10 paiements)", 4, 10),
    ("suffisant (11+ paiements)", 11, None),
]


# --------------------------------------------------------------------------
# 1. Préparation de pli identique au pipeline de production
# --------------------------------------------------------------------------
def prepare_fold(df, fd):
    """Même découpage / features que fp.run_walkforward (test non recensé)."""
    fy = int(fd.Fold)
    tr_end = pd.Timestamp(str(fd.Train_End))
    te_end = pd.Timestamp(str(fd.Test_End))
    tr = fp.apply_closing(df[df.Invoice_Date <= tr_end], tr_end)
    te = df[(df.Invoice_Date > tr_end) & (df.Invoice_Date <= te_end)].copy()
    comb = pd.concat([tr, te])
    feat = fp.add_customer_history_pit(comb)
    tr_f = tr.copy(); tr_f[feat.columns] = feat.loc[tr.index]
    te_f = te.copy(); te_f[feat.columns] = feat.loc[te.index]
    tr_f = fp.enrich_features(tr_f); te_f = fp.enrich_features(te_f)
    return fy, tr_f, te_f


def benchmark_matrix(tr_f, te_f):
    """Préprocessing appris sur train seul + grille + reference baselines."""
    pre = fp.build_preprocessor(tr_f)
    Xtr = fp.apply_preprocessor(tr_f, pre)
    const = [c for c in Xtr if Xtr[c].nunique() <= 1]
    Xtr = Xtr.drop(columns=const)
    Xte = fp.apply_preprocessor(te_f, pre).reindex(columns=Xtr.columns, fill_value=0.)
    grid = fp.survival_grid(tr_f, te_f)
    return pre, Xtr, Xte, grid


# --------------------------------------------------------------------------
# 2. Modèles (builders partageant la même interface)
# --------------------------------------------------------------------------
class BasePredictor:
    name = "base"

    def fit(self, tr_f, Xtr, grid):
        raise NotImplementedError

    def predict(self, te_f, Xte, grid):
        raise NotImplementedError

    def importance(self, Xtr, tr_f, grid, global_names=None):
        return {}


class HomeRsfPredictor(BasePredictor):
    """RSF maison (extra-arbres, log-rank, Nelson-Aalen) avec config paramétrable."""

    name = "RSF"

    def __init__(self, cfg, per_fold_seed=False):
        super().__init__()
        self.cfg = cfg
        self.per_fold_seed = per_fold_seed

    def fit(self, tr_f, Xtr, grid):
        cfg = dict(self.cfg)
        seed = fp.SEED + getattr(self, "fold", 0) if self.per_fold_seed else fp.SEED
        self.model = fp.RandomSurvivalForest(seed=seed, **cfg)
        self.model.fit(Xtr.to_numpy(float), tr_f["Duration"].to_numpy(float),
                       tr_f["Event"].to_numpy(int), grid)
        self.err = "ok"
        return self

    def predict(self, te_f, Xte, grid):
        S = self.model.predict_survival(Xte.to_numpy(float), grid)
        chf = -np.log(np.clip(S, 1e-12, None))
        idx30 = int(np.searchsorted(grid, 30.0, side="right") - 1)
        return S, chf[:, idx30]


class CoxPredictor(BasePredictor):
    name = "Cox"

    def __init__(self, cfg=None):
        super().__init__()
        self.cfg = cfg or {}

    def fit(self, tr_f, Xtr, grid):
        self.model, self.err, self.pen = fp.fit_cox(Xtr, tr_f)
        return self

    def predict(self, te_f, Xte, grid):
        if self.model is None:
            return None, None
        S = fp.cox_survival_matrix(self.model, Xte, grid)
        risk = self.model.predict_partial_hazard(Xte).to_numpy(float).ravel()
        return S, risk


class CoxStrataPredictor(BasePredictor):
    """Cox stratifié (variante d'audit PH) — strata sur une colonne brute.

    TÂCHE 7 — réparation des `predict_ko` sur les plis 4 et 6 : les modalités
    de strate présentes dans le test mais absentes (ou quasi absentes) du
    train faisaient échouer la prédiction lifelines. Correction : (1) au fit,
    les strates rares du train (< `min_strata_count`) sont regroupées en une
    strate de repli `__OTHER__` ; (2) à la prédiction, toute strate non vue au
    train est mappée sur `__OTHER__`. La strate `__OTHER__` est donc garantie
    présente dans chaque entraînement.
    """

    name = "Cox_Strat"

    def __init__(self, strata="Revenue_Category", penalizer=0.1,
                 min_strata_count=15):
        super().__init__()
        self.strata = strata
        self.penalizer = penalizer
        self.min_strata_count = int(min_strata_count)
        self.cfg = {"strata": strata, "penalizer": penalizer,
                    "min_strata_count": min_strata_count}

    def _strata_series(self, frame, level_map=None):
        s = frame[self.strata].astype("string").fillna("__MISSING__")
        if level_map is not None:
            s = s.map(lambda v: level_map.get(str(v), "__OTHER__"))
        return s

    def fit(self, tr_f, Xtr, grid):
        from lifelines import CoxPHFitter
        s = self._strata_series(tr_f)
        vc = s.value_counts()
        # strates rares -> __OTHER__ (garantit une strate de repli au train)
        rare = {str(v) for v in vc.index if vc[v] < self.min_strata_count and v != "__OTHER__"}
        self.level_map = {str(v): (str(v) if str(v) not in rare else "__OTHER__")
                          for v in vc.index}
        s_map = self._strata_series(tr_f, self.level_map)
        # s'assure qu'il reste au moins 2 strates (sinon stratification inutile)
        if s_map.nunique() < 2:
            s_map = pd.Series("__OTHER__", index=tr_f.index)
        train = pd.concat([Xtr.reset_index(drop=True), s_map.reset_index(drop=True),
                           tr_f[["Duration", "Event"]].reset_index(drop=True)], axis=1)
        train.columns = list(Xtr.columns) + [self.strata, "Duration", "Event"]
        model, err, pen = None, "fit_attempted", None
        for p in ([self.penalizer] if self.penalizer else fp.MODEL_PENALIZERS):
            try:
                with warnings.catch_warnings():
                    warnings.filterwarnings("error", category=__import__("lifelines").exceptions.ConvergenceWarning)
                    model = CoxPHFitter(strata=[self.strata], penalizer=p).fit(
                        train, duration_col="Duration", event_col="Event")
                err, pen = "ok", p
                break
            except Exception as exc:
                err = type(exc).__name__ + ": " + str(exc).splitlines()[0]
        self.model, self.err, self.pen = model, err, pen
        return self

    def predict(self, te_f, Xte, grid):
        if self.model is None:
            return None, None
        s_map = self._strata_series(te_f, getattr(self, "level_map", None))
        Xp = pd.concat([Xte.reset_index(drop=True), s_map.reset_index(drop=True)], axis=1)
        Xp.columns = list(Xte.columns) + [self.strata]
        try:
            S = self.model.predict_survival_function(Xp, times=list(grid)).to_numpy().T
            risk = self.model.predict_partial_hazard(Xp).to_numpy(float).ravel()
            return S, risk
        except Exception:
            return None, None


class CoxVariantPredictor(CoxPredictor):
    """Variantes d'audit du Cox : suppression justifiée de colonnes ou
    transformation (ex. log) d'une variable — mêmes plis/baselines."""

    def __init__(self, name="Cox_Variant", drop_cols=(), transform=None):
        super().__init__()
        self.name = name
        self.drop_cols = list(drop_cols)
        self.transform = dict(transform or {})
        self.cfg = {"drop": self.drop_cols, "transform": self.transform}

    def _apply(self, X):
        X = X.copy()
        for c in self.drop_cols:
            if c in X.columns:
                X = X.drop(columns=c)
        for c, kind in self.transform.items():
            if c in X.columns:
                v = X[c].to_numpy(float)
                X[c] = np.log(np.clip(v + 1e-12, 1e-12, None)) if kind == "log" else v
        return X

    def fit(self, tr_f, Xtr, grid):
        X = self._apply(Xtr).reindex(columns=Xtr.columns.drop(self.drop_cols, errors="ignore"), fill_value=0.)
        self.Xcols = list(X.columns)
        self.model, self.err, self.pen = fp.fit_cox(X, tr_f)
        return self

    def predict(self, te_f, Xte, grid):
        if self.model is None:
            return None, None
        X = self._apply(Xte).reindex(columns=self.Xcols, fill_value=0.)
        S = fp.cox_survival_matrix(self.model, X, grid)
        risk = self.model.predict_partial_hazard(X).to_numpy(float).ravel()
        return S, risk


class SksurvPredictor(BasePredictor):
    """Enveloppe commune pour les modèles scikit-survival."""

    def __init__(self, name, cls, cfg):
        super().__init__()
        self.name = name
        self.cls = cls
        self.cfg = cfg

    def fit(self, tr_f, Xtr, grid):
        if not SKSURV_AVAILABLE:
            self.err = "scikit-survival non installé"
            return self
        y = Surv.from_arrays(event=tr_f["Event"].astype(int).to_numpy().astype(bool),
                             time=tr_f["Duration"].to_numpy(float))
        self.model = self.cls(random_state=fp.SEED, **self.cfg).fit(Xtr.to_numpy(float), y)
        self.unique_times = np.asarray(self.model.unique_times_, dtype=float)
        self.err = "ok"
        return self

    def predict(self, te_f, Xte, grid):
        if not SKSURV_AVAILABLE or getattr(self, "model", None) is None:
            return None, None
        sf = self.model.predict_survival_function(Xte.to_numpy(float), return_array=True)
        S = sf_to_grid(sf, self.unique_times, grid)
        risk = self.model.predict(Xte.to_numpy(float))
        return S, risk

    def importance(self, Xtr, tr_f, grid, global_names=None):
        if not SKSURV_AVAILABLE or getattr(self, "model", None) is None:
            return {}
        try:
            return dict(zip(Xtr.columns, self.model.feature_importances_))
        except Exception as _e:
            return {}


def make_sksurv_rsf(name, cfg):
    if not SKSURV_AVAILABLE:
        return SksurvPredictor("SKSURV_" + name, None, cfg)
    return SksurvPredictor("SKSURV_" + name, RandomSurvivalForest,
                           {"max_features": "sqrt", "n_jobs": 2, **cfg})


def make_gb(name, cfg):
    if not SKSURV_AVAILABLE:
        return SksurvPredictor("GB_" + name, None, cfg)
    return SksurvPredictor("GB_" + name, GradientBoostingSurvivalAnalysis, cfg)


def sf_to_grid(sf, unique_times, grid):
    """Interpole les courbes de survie sksurv (évaluées aux temps d'événement
    du train) sur la grille commune du pipeline."""
    if sf is None or len(unique_times) == 0:
        return None
    idx = np.clip(np.searchsorted(unique_times, grid, side="right") - 1, 0, len(unique_times) - 1)
    S = np.atleast_2d(sf)[:, idx]
    S = np.asarray(S, dtype=float)
    S[:, grid < unique_times[0]] = 1.0
    return S


def permutation_importance(predictor, Xte, te_f, n_perm=5, seed=fp.SEED):
    """Importance par permutation sur les risques du test d'un pli.

    scikit-survival n'expose pas `feature_importances_` pour le RSF
    (NotImplementedError) : on mesure ici la perte moyenne de C-index lorsque la
    variable est mélangée au hasard (plus la perte est forte, plus la variable
    est déterminante pour le classement du risque).
    """
    if getattr(predictor, "model", None) is None or not SKSURV_AVAILABLE:
        return pd.DataFrame()
    X = Xte.to_numpy(float)
    T = te_f["Duration"].to_numpy(float)
    E = te_f["Event"].to_numpy(int)
    base = fp.safe_cindex(T, E, predictor.model.predict(X))
    if base is None or not np.isfinite(base):
        return pd.DataFrame()
    rng = np.random.default_rng(seed)
    rows = []
    for j, name in enumerate(Xte.columns):
        losses = []
        for _ in range(n_perm):
            Xp = X.copy()
            Xp[:, j] = rng.permutation(Xp[:, j])
            r = predictor.model.predict(Xp)
            c = fp.safe_cindex(T, E, r)
            if c is not None and np.isfinite(c):
                losses.append(max(0.0, base - c))
        rows.append({"Variable": name,
                     "Perte_Cindex_moy": float(np.mean(losses)) if losses else 0.0,
                     "Perte_Cindex_max": float(np.max(losses)) if losses else 0.0})
    imp = pd.DataFrame(rows).sort_values("Perte_Cindex_moy", ascending=False)
    imp["Importance_relative_%"] = 100 * imp["Perte_Cindex_moy"] / (imp["Perte_Cindex_moy"].sum() or 1.0)
    return imp.reset_index(drop=True)


# --------------------------------------------------------------------------
# 3. Benchmark unifié (validation temporelle identique pour tous les modèles)
# --------------------------------------------------------------------------
def run_benchmark(df, predictors, max_folds=None, verbose=True):
    """Exécute la marche en avant complète pour une liste de prédicteurs.

    Retourne un dict dont `pred_df` contient, par pli et par modèle, les colonnes
    Q25/Q50/Q75/E/P30/P60/P90/Risk ainsi que les baselines BG/BM/BD et les quantiles
    de référence BQ*/BP* — exactement le format attendu par `fp.pooled_analysis`.
    """
    t0 = time.time()
    fold_defs, excluded, years = fp.temporal_folds(df)
    if max_folds is not None and len(fold_defs) > max_folds:
        fold_defs = fold_defs.iloc[:max_folds].copy()
    pred_pool = []
    log = []
    gmed_all = float(df.loc[df["Event"] == 1, "Duration"].median())

    for fd in fold_defs.itertuples():
        fy, tr_f, te_f = prepare_fold(df, fd)
        if len(tr_f) < 100 or len(te_f) < 10 or int(tr_f["Event"].sum()) < 30:
            continue

        train_paid = tr_f.loc[tr_f["Event"] == 1, "Duration"].astype(float)
        gmean = float(train_paid.mean()) if len(train_paid) else 0.0
        gmed = float(train_paid.median()) if len(train_paid) else 0.0
        te_f["BG"] = gmed
        te_f["BM"] = np.where(te_f["Hist_Paid_Count"] > 0, te_f["Hist_Delay_Mean"], gmean)
        te_f["BD"] = np.where(te_f["Hist_Paid_Count"] >= fp.MEDIAN_MIN_HISTORY,
                              te_f["Hist_Delay_Median"],
                              np.where(te_f["Hist_Paid_Count"] >= 1, te_f["Hist_Delay_Mean"], gmed))

        grid = fp.survival_grid(tr_f, te_f)
        refs = fp.build_reference_dists(tr_f, grid)
        refs["_grid"] = grid
        emp_by_cust = {c: pd.to_numeric(g["Duration"], errors="coerce").dropna().sort_values().to_numpy()
                       for c, g in tr_f[tr_f["Event"] == 1].groupby(
                           tr_f.loc[tr_f["Event"] == 1, "End_Customer"].astype("string"))} \
            if "End_Customer" in tr_f else {}
        bq = []
        for idx, row in te_f.iterrows():
            emp = emp_by_cust.get(str(row.get("End_Customer")))
            q25, q50, q75, p30, p60, p90, ref = fp.reference_dist_for_row(
                row.get("Revenue_Category"), row.get("Payment_Terms"), refs, emp)
            bq.append((q25, q50, q75, p30, p60, p90, ref))
        bq = pd.DataFrame(bq, columns=["q25", "q50", "q75", "p30", "p60", "p90", "ref"], index=te_f.index)
        te_f["BQ25"], te_f["BQ50"], te_f["BQ75"] = bq["q25"], bq["q50"], bq["q75"]
        te_f["BP30"], te_f["BP60"], te_f["BP90"] = bq["p30"], bq["p60"], bq["p90"]

        pre, Xtr, Xte, _ = benchmark_matrix(tr_f, te_f)
        Xnn = Xtr.to_numpy(float)

        for pred in predictors:
            pred.fold = int(fy)
            pname = pred.name
            try:
                pred.fit(tr_f, Xtr, grid)
            except Exception as exc:
                pred.err = type(exc).__name__ + ": " + str(exc)[:200]
            err = getattr(pred, "err", "ok")
            ok = err is None or err == "ok"
            if not ok:
                log.append({"Fold": int(fy), "Model": pname, "fit": err})
                continue
            S, risk = pred.predict(te_f, Xte, grid)
            if S is None or risk is None:
                log.append({"Fold": int(fy), "Model": pname, "fit": "predict_ko"})
                continue
            dout, probs = fp.dist_to_outputs(np.asarray(S), grid)
            for k, colname in [("q25", "Q25_%s" % pname), ("q50", "Q50_%s" % pname),
                               ("q75", "Q75_%s" % pname), ("expect", "E_%s" % pname)]:
                te_f[colname] = dout[k]
            for h, col in probs.items():
                te_f["P%d_%s" % (h, pname)] = probs[h]
            te_f["Risk_%s" % pname] = risk

        te_f["Fold"] = int(fy)
        pred_pool.append(te_f)

    pred_df = pd.concat(pred_pool, ignore_index=True) if pred_pool else pd.DataFrame()
    runtime = time.time() - t0
    if verbose:
        print("Runtime benchmark (%.1f s) - %d plis / %d lignes poolées"
              % (runtime, len(fold_defs), len(pred_df)))
    return {
        "pred_df": pred_df,
        "fold_defs": fold_defs.to_dict("records"),
        "excluded_years": excluded,
        "years": [int(y) for y in years],
        "runtime_s": runtime,
        "log": log,
    }


# --------------------------------------------------------------------------
# 4. Tableau de comparaison unique (règles demandées pour GB)
# --------------------------------------------------------------------------
def comparison_table(analysis, horizons=(30, 60, 90)):
    """Colonnes : Modèle | MAE | MedAE | RMSE | Biais | ±7 | ±15 | ±30 | C-index |
    IBS | Calibration (max abs sur horizons) | Couverture Q25-Q75."""
    comp = analysis["pooled_point"].copy()
    if comp.empty:
        return pd.DataFrame()
    tab = comp[["MAE", "MedAE", "RMSE", "Bias",
                "Pct_Within_7d", "Pct_Within_15d", "Pct_Within_30d", "C_Index"]].rename(columns={
                    "Bias": "Biais", "Pct_Within_7d": "±7", "Pct_Within_15d": "±15",
                    "Pct_Within_30d": "±30", "C_Index": "C-index"})
    ibs = analysis["ibs"]
    cal = analysis["calibration"]
    cov = analysis["coverage"]

    def _key(m):
        if m.startswith("Q50_"):
            return m.replace("Q50_", ""), m
        return ("Baseline", m)

    def _ibs(m):
        k, _ = _key(m)
        return ibs.get(k, np.nan)

    def _cal(m):
        k, _ = _key(m)
        vals = [cal.get((k, h), np.nan) for h in horizons]
        vals = [v for v in vals if np.isfinite(v)]
        return max((abs(v) for v in vals), default=np.nan)

    def _cov(m):
        k, _ = _key(m)
        c = cov.get(k)
        return 100 * c["coverage_50"] if c else np.nan

    def _width(m):
        k, _ = _key(m)
        c = cov.get(k)
        return c["median_width"] if c else np.nan

    tab["IBS"] = tab.index.map(_ibs)
    tab["Calibration_abs"] = tab.index.map(_cal)
    tab["Couverture_Q25_Q75_%"] = tab.index.map(_cov)
    tab["Largeur_mediane_j"] = tab.index.map(_width)
    return tab


# --------------------------------------------------------------------------
# 5. Audit Cox : hypothèse de risques proportionnels
# --------------------------------------------------------------------------
def build_full_cox(df):
    """Cox ré-entrainé sur TOUT le périmètre éligible recensé à la clôture
    (diagnostic d'hypothèse PH — identique à la logique de production)."""
    cutoff = pd.to_datetime(df["Data_Cutoff_Date"]).max()
    closed = fp.apply_closing(df, cutoff)
    feat = fp.add_customer_history_pit(closed)
    cf = closed.copy(); cf[feat.columns] = feat.loc[closed.index]
    cf = fp.enrich_features(cf)
    pre = fp.build_preprocessor(cf)
    X = fp.apply_preprocessor(cf, pre)
    const = [c for c in X if X[c].nunique() <= 1]
    X = X.drop(columns=const)
    cph, err, pen = fp.fit_cox(X, cf)
    return {"cph": cph, "err": err, "pen": pen, "X": X, "frame": cf,
            "cutoff": cutoff, "columns": list(X.columns)}


def schoenfeld_tests(cph, fit_frame, p_threshold=0.05):
    """Résidus de Schoenfeld à l'échelle (scaled) : test de pente vs log(temps).
    Renvoie un DataFrame par covariable : pente, p-value, violation PH."""
    if cph is None:
        return pd.DataFrame()
    import scipy.stats as st
    resid = cph.compute_residuals(fit_frame, "scaled_schoenfeld")
    lt = np.log(np.clip(pd.to_numeric(resid.index, errors="coerce").to_numpy(float), 1e-9, None))
    kept = np.isfinite(lt)
    rows = []
    for var in cph.params_.keys():
        y = pd.to_numeric(resid[var], errors="coerce").to_numpy(float)
        m = kept & np.isfinite(y)
        if m.sum() < 8:
            continue
        x, yy = lt[m], y[m]
        n = len(yy)
        Xd = np.column_stack([np.ones(n), x])
        beta, *_ = np.linalg.lstsq(Xd, yy, rcond=None)
        r_ = yy - Xd.dot(beta)
        sigma2 = float(r_.dot(r_) / (n - 2)) if n > 2 else np.nan
        se_slope = np.nan
        pval = np.nan
        if np.isfinite(sigma2) and sigma2 > 0:
            M = np.linalg.inv(Xd.T.dot(Xd))
            se_slope = float(np.sqrt(sigma2 * M[1, 1]))
            tstat = beta[1] / se_slope if se_slope > 0 else np.nan
            pval = float(st.t.sf(abs(tstat), n - 2) * 2) if np.isfinite(tstat) else np.nan
        rows.append({"Variable": var, "Pente_betat_log_t": float(beta[1]),
                     "P_value_PH": pval, "Violation_PH": bool(pval < p_threshold),
                     "N_evenements": int(n)})
    return pd.DataFrame(rows).sort_values("P_value_PH", na_position="last")


def ph_audit(df, p_threshold=0.05):
    """Audit complet : fit plein périmètre, tests PH (check_assumptions lifelines)
    et résidus de Schoenfeld (test de Grambsch-Therneau).

    Note lifelines 0.30.3 : `check_assumptions` n'expose ses résultats que via un
    rapport HTML imprimé dans la cellule (liste de retour vide). Le tableau machine
    formel est donc celui des résidus de Schoenfeld à l'échelle (`schoenfeld`),
    exactement le test que lifelines utilise sous le capot.
    """
    full = build_full_cox(df)
    cph = full["cph"]
    check_rows = []
    check_error = None
    fit = None
    if cph is not None:
        fit = pd.concat([full["X"].reset_index(drop=True),
                         full["frame"][["Duration", "Event"]].reset_index(drop=True)], axis=1)
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                res = cph.check_assumptions(fit, p_value_threshold=p_threshold,
                                            show_plots=False, advice=False)
            # lifelines 0.30.3 : la liste renvoyée est vide (rapport imprimé en HTML).
            for r in res:
                var = getattr(r, "variable", None) or getattr(r, "name", None) or "?"
                tr = getattr(r, "test_results", None)
                pv = np.nan
                if isinstance(tr, dict):
                    pv = min((v["p"] for v in tr.values() if "p" in v), default=np.nan)
                check_rows.append({"Variable": var, "P_check_assumptions": pv,
                                   "Violation_PH": bool(pv < p_threshold)})
        except Exception as exc:
            check_error = type(exc).__name__ + ": " + str(exc)[:250]
    sdf = schoenfeld_tests(cph, fit, p_threshold) if fit is not None else pd.DataFrame()
    return {"full": full, "check_assumptions": pd.DataFrame(check_rows),
            "check_note": ("lifelines 0.30.3 propose le test de Grambsch-Therneau via un "
                           "rapport HTML affiché dans la cellule ; le tableau numérique "
                           "formel est fourni par `schoenfeld` (même test, résidus de "
                           "Schoenfeld à l'échelle)"),
            "check_error": check_error, "schoenfeld": sdf, "p_threshold": p_threshold,
            "fit_df": fit}


# --------------------------------------------------------------------------
# 6. Nouveaux clients : historique strict, groupes, stratégies, fiabilité
# --------------------------------------------------------------------------
def history_group(delay):
    """Groupe d'ancienneté selon le nombre de paiements connus point-in-time."""
    n = int(0 if delay is None or not np.isfinite(float(delay)) else delay)
    for name, lo, hi in HISTORY_GROUPS:
        if n >= lo and (hi is None or n <= hi):
            return name
    return "suffisant (11+ paiements)"


def add_customer_history_columns(df):
    """Copie PIT → colonnes nommées explicitement pour la traçabilité requise."""
    out = df.copy()
    out["Customer_Historical_Invoice_Count"] = out["Hist_Invoice_Count"].fillna(0)
    out["Customer_Historical_Payment_Count"] = out["Hist_Paid_Count"].fillna(0)
    out["Customer_Historical_Median_Payment_Delay"] = out["Hist_Delay_Median"]
    out["Customer_Historical_Mean_Payment_Delay"] = out["Hist_Delay_Mean"]
    return out


RELIABILITY_LEVELS = list(bl.RELIABILITY_LEVELS)


def prediction_reliability(pred_df):
    """Niveau de fiabilité mesurable de la prévision ponctuelle, basé sur
    l'épaisseur d'historique paiements du client, connue strictement avant
    l'émission. Critère documenté (pas une probabilité subjective) :
      - Élevée   : >= 10 paiements antérieurs (médiane client fiable)
      - Moyenne  : 3-9 paiements (médiane disponible, intervalle plus large)
      - Faible   : 1-2 paiements (médiane indisponible, on retombe sur moyenne)
      - Très faible : 0 paiement (aucun historique -> fallback global/segment)

    Délégation à ``baseline.reliability_levels`` : la définition canonique est
    unique (production = expériences), cf. ``docs/DECISION_MODELE_PRODUCTION.md``.
    """
    return bl.reliability_levels(pred_df["Hist_Paid_Count"] if "Hist_Paid_Count" in pred_df.columns else 0)


def new_client_analysis(pred_df, models=(("BG", "Baseline_Globale"), ("BM", "Baseline_Moyenne_Client"),
                                          ("BD", "Baseline_Mediane_Client"), ("BQ50", "Segment_KM_Mediane"))):
    """MAE par groupe d'ancienneté + stratégies, taux de repli, fiabilité."""
    pred_paid = pred_df[pred_df["Event"] == 1].copy() if "Event" in pred_df else pred_df.copy()
    pred_paid["HistoryGroup"] = pred_paid["Hist_Paid_Count"].apply(history_group)
    pred_paid["Prediction_Reliability"] = prediction_reliability(pred_paid)
    dist = pred_paid["HistoryGroup"].value_counts().rename_axis("Groupe").to_frame("N_factures")
    dist["%"] = 100 * dist["N_factures"] / len(pred_paid)

    rows = []
    for g, sub in pred_paid.groupby("HistoryGroup", sort=False):
        d = sub["Duration"].astype(float).to_numpy()
        row = {"Groupe": g, "N_factures": int(len(sub))}
        for col, label in models:
            if col in pred_paid.columns:
                r = fp.metrics_rows(d, pd.to_numeric(sub[col], errors="coerce").to_numpy())
                row["MAE_" + label] = r["MAE"] if r else np.nan
            else:
                row["MAE_" + label] = np.nan
        c = sub["Hist_Paid_Count"].fillna(0).astype(int).to_numpy()
        row["Taux_repli_median_client_%"] = 100 * float((c < fp.MEDIAN_MIN_HISTORY).mean())
        rows.append(row)
    group_df = pd.DataFrame(rows).set_index("Groupe")

    rel_rows = []
    for rlevel in RELIABILITY_LEVELS:
        sub = pred_paid[pred_paid["Prediction_Reliability"] == rlevel]
        if len(sub) == 0:
            continue
        d = sub["Duration"].astype(float).to_numpy()
        r = fp.metrics_rows(d, pd.to_numeric(sub["BD"], errors="coerce").to_numpy())
        rel_rows.append({"Prediction_Reliability": rlevel, "N": int(len(sub)),
                         "MAE_mediane_client": r["MAE"] if r else np.nan,
                         "Couverture_50": np.nan})
    rel_df = pd.DataFrame(rel_rows)
    return {"groups": group_df, "distribution": dist, "reliability": rel_df,
            "pred_with_reliability": pred_paid}


# --------------------------------------------------------------------------
# 7. Persistance des résultats d'expériences
# --------------------------------------------------------------------------
def save_experiments(results, out_dir, extra=None):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    results["pred_df"].to_parquet(out / "pred_df.parquet", index=False)
    if extra:
        for k, v in extra.items():
            if isinstance(v, pd.DataFrame) and not v.empty:
                v.to_csv(out / ("%s.csv" % k), index=False, encoding="utf-8-sig")
            elif isinstance(v, dict):
                (out / ("%s.json" % k)).write_text(json.dumps(v, ensure_ascii=False, indent=2, default=str),
                                                   encoding="utf-8")
    return str(out)