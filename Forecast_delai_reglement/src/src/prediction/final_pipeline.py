"""Pipeline final audite pour la prediction du delai de reglement.

Chaîne complète, validée temporellement (walk-forward annuel), anti-fuite
strictement point-in-time :

- features historique client (aucune donnee future admise) ;
- features temporelles et metier connues à l'emission ;
- modèle Zoo : Baselines (globale / moyenne client / médiane client),
  Cox PH, AFT (Weibull, Log-Normal, Log-Logistic), RSF (implémentation
  Random Survival Forest maison de la famille extra-arbres, complétée par
  scikit-survival 0.28 : RSF indépendant et Gradient Boosting) ;
- métriques ponctuelles + survie + calibration + couverture ;
- moteur hybride : historique client suffisant -> règle/modele client,
  sinon fallback documenté ;
- fonction predict_payment_delay(data, cutoff_date, forecast_end_date).

Reproductibilité : SEED fixe, preprocessing appris sur train, sauvegarde
d'un bundle complet (modele, preprocessing, features, paramètres, metriques,
version, date d'entrainement).
"""

from __future__ import annotations

import json
import os
import pickle
import time
import warnings
from bisect import insort
from collections import deque
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.integrate import trapezoid
from scipy import stats as sp_stats

from lifelines import CoxPHFitter, KaplanMeierFitter
from lifelines import WeibullAFTFitter, LogNormalAFTFitter, LogLogisticAFTFitter
from lifelines.utils import concordance_index
from lifelines.exceptions import ConvergenceWarning, ConvergenceError

from . import baseline

warnings.filterwarnings("ignore")

VERSION = "2.0.0"
SEED = 2026
MEDIAN_MIN_HISTORY = 3        # nb min de paiements pour baser la médiane client
EMPIR_MIN_HISTORY = 30        # nb min de paiements pour quantiles empiriques client
HORIZONS = [30, 60, 90]
BRIER_GRID = [15, 30, 45, 60, 90, 120]
MIN_TRAIN_EVENTS = 150
MIN_PAID_TEST = 30
RARE_CATEGORY_MIN_COUNT = 30
VIF_THRESHOLD = 10.0
MODEL_PENALIZERS = [1e-2, 0.05, 0.1, 0.5]
IMPROVEMENT_THRESHOLD = 0.02  # amélioration > 2% requise pour préférer un modele
GRID_STEP = 2                 # pas de la grille de survie (jours)


def _paths():
    """Resolution centrale des chemins (import paresseux, sans dependance).

    Le module ``utils.paths`` est accessible sous deux graphes d'import selon
    le lanceur : ``utils.paths`` (tests et outils, ``src/`` en tete de
    ``sys.path``) ou ``src.utils.paths`` (notebooks, racine du sous-projet en
    tete de ``sys.path``).
    """
    try:
        from utils import paths as paths_module  # type: ignore
    except ImportError:  # pragma: no cover - graphe src.*
        from src.utils import paths as paths_module  # type: ignore
    return paths_module


# --------------------------------------------------------------------------
# 1. Colonnes interdites (anti-fuite)
# --------------------------------------------------------------------------
def leakage_columns(df: pd.DataFrame) -> list:
    """Colonnes jamais utilisées comme prédicteurs."""
    LK = {
        "Event", "Duration", "Date_Paid", "Date_Paid_Recorded", "Date_Paid_Values",
        "Date_Paid_Raw_Values", "Date_Paid_Invalid_Count", "Date_Paid_Missing_Count",
        "Payment_Delay", "Delay_vs_Due_Date", "Paid_Status_Without_Date",
        "Payment_After_Cutoff", "Invalid_Payment_Date", "is_extreme_delay", "is_outlier_iqr",
        "Snapshot_Date", "Data_Cutoff_Date", "Is_Recent",
        "Invoice_Date_Values", "Invoice_Date_Raw_Values", "Invoice_Date_Invalid_Count",
        "Invoice_Date_Missing_Count", "Due_Date", "Due_Date_Values", "Due_Date_Raw_Values",
        "Has_Multiple_Due_Dates", "Due_Date_Invalid_Count", "Due_Date_Missing_Count",
        "Has_Multiple_Paid_Dates", "Has_Multiple_Invoice_Dates",
        "Payment_Status", "Payment_Status_Values", "Has_Multiple_Payment_Statuses",
        "Customer_Historical_Invoice_Count", "Customer_Historical_Mean_Payment_Delay",
    }
    LK |= {c for c in df.columns if c.endswith("_Values") or c.endswith("_Raw_Values")}
    return [c for c in LK if c in df.columns]


# --------------------------------------------------------------------------
# 2. Clôture comptable
# --------------------------------------------------------------------------
def apply_closing(frame, cutoff):
    """Censure à droite au cutoff : les paiements non encore reçus au cutoff
    sont censurés (Event=0), Duration = cutoff - emission."""
    f = frame.copy()
    cutoff = pd.Timestamp(cutoff).normalize()
    f["Invoice_Date"] = pd.to_datetime(f["Invoice_Date"]).dt.normalize()
    f["Date_Paid"] = pd.to_datetime(f["Date_Paid"]).dt.normalize()
    keep = f["Invoice_Date"] <= cutoff
    f = f.loc[keep].copy()
    paid = f["Date_Paid"].notna() & (f["Date_Paid"] <= cutoff)
    f["Event"] = paid.astype(int)
    d_paid = (f["Date_Paid"] - f["Invoice_Date"]).dt.days
    d_cut = (cutoff - f["Invoice_Date"]).dt.days
    f["Payment_Delay"] = np.where(paid, d_paid, np.nan)
    f["Duration"] = np.where(paid, d_paid, d_cut).astype(float)
    # Les dates cibles futures ne doivent pas alimenter les features d'une
    # facture prevue apres la cloture. Les verites de scoring restent chez l'appelant.
    f.loc[~paid, "Date_Paid"] = pd.NaT
    return f


# --------------------------------------------------------------------------
# 3. Scan historique client point-in-time (étendu)
# --------------------------------------------------------------------------
def _med_sorted(dl):
    m = len(dl)
    if m == 0:
        return np.nan
    h = m // 2
    return dl[h] if m % 2 else (dl[h - 1] + dl[h]) / 2.0


def _quantile_sorted(dl, q):
    m = len(dl)
    if m == 0:
        return np.nan
    pos = q * (m - 1)
    lo = int(np.floor(pos))
    hi = int(np.ceil(pos))
    if lo == hi:
        return dl[lo]
    return dl[lo] + (dl[hi] - dl[lo]) * (pos - lo)


def add_customer_history_pit(frame):
    """Features client strictement antérieures à chaque date d'émission.

    Règles d'admission :
    - une facture du client est comptée si émise strictement avant D ;
    - un paiement entre dans l'historique de délai si payé (strictement <= D)
      et issu de factures émises strictement avant D.
    Aucune information future n'est admise.
    """
    f = frame.sort_values(["Invoice_Date", "Invoice_ID"], kind="mergesort").copy()
    inv_d = pd.to_datetime(f["Invoice_Date"]).values.astype("datetime64[D]")
    paid_d = pd.to_datetime(f["Date_Paid"]).values.astype("datetime64[D]")
    if "Payment_Terms_Days" in f.columns:
        term_d = pd.to_numeric(f["Payment_Terms_Days"], errors="coerce").to_numpy()
    else:
        term_d = np.full(len(f), np.nan, dtype=float)
    custs = f["End_Customer"].astype("string").fillna("__NA__").astype(str).to_numpy()
    has_paid = ~pd.isna(pd.to_datetime(f["Date_Paid"])).to_numpy()
    n = len(f)

    out_cols = [
        "Hist_Invoice_Count", "Hist_Paid_Count", "Hist_Paid_Rate",
        "Hist_Delay_Mean", "Hist_Delay_Median", "Hist_Delay_Std",
        "Hist_Delay_Q25", "Hist_Delay_Q75", "Hist_Delay_Last",
        "Hist_Delay_Recent_Mean", "Hist_Delay_Trend", "Hist_Deficit_Mean",
        "Hist_OnTime_Rate", "Hist_Missing",
        "He_q25", "He_q50", "He_q75", "He_p30", "He_p60", "He_p90",
    ]
    out = {c: np.full(n, np.nan) for c in out_cols}
    out["Hist_Invoice_Count"][:] = 0.0
    out["Hist_Paid_Count"][:] = 0.0
    out["Hist_Missing"][:] = 1.0

    st = {}  # client -> état [{cnt}, paid, sum, sumsq, dl(liste), ontime, deficit, recent(deque), last]

    # première date de facture par client (pour l'âge client)
    first_df = (f.assign(_c=custs).groupby("_c")["Invoice_Date"].min())
    first_map = first_df.to_dict()

    paid_sorted = np.argsort(paid_d, kind="mergesort")
    pay_ptr = 0
    issued_ptr = 0

    for D in np.unique(inv_d):
        # 1) admettre les paiements arrivés (payés) avant D, issus de factures < D
        while pay_ptr < n:
            idx = int(paid_sorted[pay_ptr])
            if not has_paid[idx] or paid_d[idx] >= D:
                break
            if inv_d[idx] < D:
                c = custs[idx]
                h = st.setdefault(c, {
                    "paid": 0, "sum": 0.0, "sumsq": 0.0, "dl": [],
                    "ontime": 0, "deficit": 0.0, "recent": deque(maxlen=3),
                    "last": np.nan,
                })
                dlv = float((paid_d[idx] - inv_d[idx]) / np.timedelta64(1, "D"))
                h["paid"] += 1
                h["sum"] += dlv
                h["sumsq"] += dlv * dlv
                insort(h["dl"], dlv)
                h["recent"].append(dlv)
                h["last"] = dlv
                tg = term_d[idx]
                if np.isfinite(tg) and tg >= 0:
                    h["ontime"] += 1 if dlv <= tg else 0
                    h["deficit"] += dlv - tg
                else:
                    h["ontime"] += 1 if dlv <= 30 else 0
            pay_ptr += 1

        # 2) compter les factures émises strictement avant D
        while issued_ptr < n and inv_d[issued_ptr] < D:
            c = custs[issued_ptr]
            if c not in st:
                st[c] = {"paid": 0, "sum": 0.0, "sumsq": 0.0, "dl": [],
                         "ontime": 0, "deficit": 0.0, "recent": deque(maxlen=3),
                         "last": np.nan}
            st[c]["cnt"] = st[c].get("cnt", 0) + 1
            issued_ptr += 1

        # 3) assigner aux factures émises ce jour D
        rows = np.where(inv_d == D)[0]
        for pos in rows:
            c = custs[pos]
            h = st.get(c)
            c0 = h.get("cnt", 0) if h else 0
            paid_n = h["paid"] if h else 0
            out["Hist_Invoice_Count"][pos] = c0
            out["Hist_Paid_Count"][pos] = paid_n
            out["Hist_Missing"][pos] = 1.0 if paid_n == 0 else 0.0
            if c0 > 0:
                out["Hist_Paid_Rate"][pos] = paid_n / c0
            if paid_n > 0 and h is not None:
                mn = h["sum"] / paid_n
                out["Hist_Delay_Mean"][pos] = mn
                out["Hist_Delay_Median"][pos] = _med_sorted(h["dl"])
                out["Hist_Delay_Std"][pos] = float(np.sqrt(max(0.0, h["sumsq"] / paid_n - mn * mn)))
                out["Hist_Delay_Q25"][pos] = _quantile_sorted(h["dl"], 0.25)
                out["Hist_Delay_Q75"][pos] = _quantile_sorted(h["dl"], 0.75)
                out["Hist_Delay_Last"][pos] = h["last"]
                rc = list(h["recent"])
                out["Hist_Delay_Recent_Mean"][pos] = float(np.mean(rc)) if rc else np.nan
                out["Hist_Delay_Trend"][pos] = (float(np.mean(rc)) - mn) if rc else np.nan
                out["Hist_Deficit_Mean"][pos] = h["deficit"] / paid_n
                out["Hist_OnTime_Rate"][pos] = h["ontime"] / paid_n
                dl = h["dl"]
                out["He_q25"][pos] = _quantile_sorted(dl, 0.25)
                out["He_q50"][pos] = _med_sorted(dl)
                out["He_q75"][pos] = _quantile_sorted(dl, 0.75)
                for horizon, col in [(30, "He_p30"), (60, "He_p60"), (90, "He_p90")]:
                    out[col][pos] = np.mean([1.0 if dv <= horizon else 0.0 for dv in dl])

    res = pd.DataFrame(out, index=f.index)
    res["Invoice_Month"] = f["Invoice_Date"].dt.month.astype(int)
    res["Invoice_Quarter"] = f["Invoice_Date"].dt.quarter.astype(int)
    res["Invoice_Year"] = f["Invoice_Date"].dt.year.astype(int)
    res["Invoice_DayOfWeek"] = f["Invoice_Date"].dt.dayofweek.astype(int)

    firstn = f["End_Customer"].astype("string").fillna("__NA__").astype(str).map(first_map)
    age = (pd.to_datetime(f["Invoice_Date"]) - pd.to_datetime(firstn)).dt.days
    res["Customer_Age_Days"] = age.astype(float)
    return res


def enrich_features(frame):
    """Features additionnelles dérivées des attributs de facture (connues à l'émission)."""
    f = frame.copy()
    amt = pd.to_numeric(f["Amount"], errors="coerce")
    f["Amount_log"] = np.log1p(amt.clip(lower=0.0))
    terms = pd.to_numeric(f.get("Payment_Terms_Days"), errors="coerce")
    inv = pd.to_datetime(f["Invoice_Date"], errors="coerce")
    if "Due_Date" in f.columns:
        due = pd.to_datetime(f["Due_Date"], errors="coerce")
        days_due = (due - inv).dt.days.astype(float)
    else:
        days_due = pd.Series(np.nan, index=f.index)
    days_due = days_due.where(days_due.notna(), terms)
    f["Days_To_Due"] = days_due
    prev = pd.to_numeric(f.get("Hist_Paid_Count", np.nan), errors="coerce")
    f["Client_Type"] = np.where(prev.fillna(0) <= 0, "Nouveau",
                                np.where(prev.fillna(0) < MEDIAN_MIN_HISTORY, "Debutant", "Historique"))
    return f


# --------------------------------------------------------------------------
# 4. Préprocessing appris sur train
# --------------------------------------------------------------------------
NUMERIC_FEATURES = [
    "Amount", "Amount_log", "Payment_Terms_Days", "Days_To_Due",
    "Hist_Invoice_Count", "Hist_Paid_Count", "Hist_Paid_Rate",
    "Hist_Delay_Mean", "Hist_Delay_Median", "Hist_Delay_Std",
    "Hist_Delay_Q25", "Hist_Delay_Q75", "Hist_Delay_Last",
    "Hist_Delay_Recent_Mean", "Hist_Delay_Trend", "Hist_Deficit_Mean",
    "Hist_OnTime_Rate", "Hist_Missing", "Customer_Age_Days",
    "Invoice_DayOfWeek", "Invoice_Year",
]
CATEGORICAL_FEATURES = [
    "Payment_Terms", "Revenue_Category", "Revenue_Subcategory", "Source",
    "Project", "Sales_Status", "Deal_Status", "Billable_Customer",
    "Invoice_Month", "Invoice_Quarter", "Client_Type",
]


def build_preprocessor(tr, numeric=None, categorical=None):
    pre = {"numeric": {}, "cat_levels": {}, "drop_const": []}
    numeric = list(NUMERIC_FEATURES) if numeric is None else list(numeric)
    categorical = list(CATEGORICAL_FEATURES) if categorical is None else list(categorical)
    pre["numeric_features"] = numeric
    pre["categorical_features"] = categorical
    num_fill, num_mean, num_std = {}, {}, {}
    for c in numeric:
        x = pd.to_numeric(tr[c], errors="coerce")
        med = float(x.median()) if np.isfinite(x.median()) else 0.0
        num_fill[c] = med
        xx = x.fillna(med)
        num_mean[c] = float(xx.mean())
        num_std[c] = float(xx.std()) or 1.0
    pre["numeric"] = {"fill": num_fill, "mean": num_mean, "std": num_std}
    cat_levels = {}
    for c in categorical:
        s = tr[c].astype("string").fillna("__MISSING__")
        vc = s.value_counts()
        levels = [v for v in vc.index if vc[v] >= RARE_CATEGORY_MIN_COUNT and v != "__OTHER__"]
        cat_levels[c] = sorted(set(levels) | {"__MISSING__", "__OTHER__"})
    pre["cat_levels"] = cat_levels
    return pre


def apply_preprocessor(frame, pre):
    out = pd.DataFrame(index=frame.index)
    for c in pre["numeric_features"]:
        fill = pre["numeric"]["fill"].get(c, 0.0)
        mn = pre["numeric"]["mean"].get(c, 0.0)
        sd = pre["numeric"]["std"].get(c, 1.0) or 1.0
        x = pd.to_numeric(frame[c], errors="coerce").fillna(fill).astype(float)
        out[c] = (x - mn) / sd
    for c in pre["categorical_features"]:
        levels = pre["cat_levels"].get(c, ["__MISSING__", "__OTHER__"])
        s = frame[c].astype("string").fillna("__MISSING__")
        s = s.where(s.isin(levels), "__OTHER__")
        d = pd.get_dummies(s, prefix=c, dtype=float)
        for lv in levels:
            col = f"{c}_{lv}"
            out[col] = d[col] if col in d.columns else 0.0
    out = out.replace([np.inf, -np.inf], np.nan).fillna(0.0)
    return out


def compute_vif(X, features, threshold=VIF_THRESHOLD):
    Xn = X[features].values.astype(float)
    res = []
    for i, c in enumerate(features):
        y = Xn[:, i]
        Xo = np.delete(Xn, i, axis=1)
        Xd = np.column_stack([np.ones(len(y)), Xo])
        beta, *_ = np.linalg.lstsq(Xd, y, rcond=None)
        resid = y - Xd.dot(beta)
        ss_res = float(np.sum(resid ** 2))
        ss_tot = float(np.sum((y - y.mean()) ** 2))
        r2 = 1.0 - (ss_res / ss_tot) if ss_tot > 0 else 1.0
        v = float(np.nan if r2 >= 1.0 else 1.0 / (1.0 - r2))
        res.append({"variable": c, "VIF": v})
    d = pd.DataFrame(res)
    return d, [c for c, v in zip(d["variable"], d["VIF"]) if v >= threshold]


# --------------------------------------------------------------------------
# 5. Modèles de survie
# --------------------------------------------------------------------------
def fit_cox(Xtr, tr):
    """Cox PH avec pénalisation adaptative jusqu'à convergence propre."""
    train = pd.concat([Xtr.reset_index(drop=True),
                       tr[["Duration", "Event"]].reset_index(drop=True)], axis=1)
    assert not train.isna().any().any(), "NaNs dans la matrice d'entrainement."
    last_err = None
    for pen in MODEL_PENALIZERS:
        try:
            with warnings.catch_warnings():
                warnings.filterwarnings("error", category=ConvergenceWarning)
                cph = CoxPHFitter(penalizer=pen).fit(train, duration_col="Duration", event_col="Event")
            return cph, None, pen
        except (ConvergenceError, ConvergenceWarning) as exc:
            last_err = type(exc).__name__ + ": " + str(exc).splitlines()[0]
        except Exception as exc:
            last_err = type(exc).__name__ + ": " + str(exc)
    return None, last_err, None


AFT_MODELS = {
    "Weibull": WeibullAFTFitter,
    "LogNormal": LogNormalAFTFitter,
    "LogLogistic": LogLogisticAFTFitter,
}


def fit_aft(model_cls, Xtr, tr, eps=0.5):
    try:
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore")
            train = pd.concat([Xtr.reset_index(drop=True),
                               tr[["Duration", "Event"]].reset_index(drop=True)], axis=1)
            # Durations <= 0 non supportées : petit décalage constant (le résultat
            # ponctuel est ensuite ramené; l'effet est négligeable ~ eps).
            train["Duration"] = np.clip(train["Duration"], eps, None)
            m = model_cls().fit(train, duration_col="Duration", event_col="Event")
        return m, None
    except Exception as e:
        return None, str(e)[:300]


# ---- Random Survival Forest (implémentation maison, famille extra-arbres) ----
def _node_logrank_score(times, events, left):
    """Score log-rank normalisé pour une partition (gauche = left)."""
    n = len(times)
    if n < 6 or int(left.sum()) < 3 or int((~left).sum()) < 3:
        return -np.inf
    o = np.argsort(times, kind="mergesort")
    ts = times[o]
    ls = left[o]
    es = events[o]
    ut = np.unique(ts)
    starts = np.searchsorted(ts, ut, side="left")
    ends = np.searchsorted(ts, ut, side="right")
    n_t = len(ut)
    d = np.zeros(n_t)
    dl = np.zeros(n_t)
    cum_l = np.cumsum(ls)
    for k in range(n_t):
        seg = slice(starts[k], ends[k])
        d[k] = es[seg].sum()
        dl[k] = (es[seg] * ls[seg]).sum()
    y = np.array([n - s for s in starts], dtype=float)
    yl = np.empty(n_t)
    for k in range(n_t):
        yl[k] = float(cum_l[-1] - (cum_l[starts[k] - 1] if starts[k] > 0 else 0.0))
    yr = y - yl
    L = 0.0
    V = 0.0
    valid = (y > 1) & (d > 0) & (yr > 0) & (yl > 0)
    for k in np.where(valid)[0]:
        term = dl[k] - yl[k] * d[k] / y[k]
        L += term
        V += yl[k] * yr[k] * d[k] * (y[k] - d[k]) / (y[k] ** 2 * (y[k] - 1))
    if not np.isfinite(V) or V <= 0:
        return -np.inf
    return abs(L) / np.sqrt(V)


class SurvivalExtraTree:
    """Arbre de survie avec splits log-rank et hazard de Nelson-Aalen par feuille."""

    def __init__(self, rng, min_samples_leaf=10, max_features=None, k_candidates=4, max_depth=14, min_samples_split=None, max_samples=None):
        self.rng = rng
        self.min_samples_leaf = min_samples_leaf
        self.max_features = max_features
        self.k_candidates = k_candidates
        self.max_depth = max_depth
        self.min_samples_split = int(min_samples_split or (2 * min_samples_leaf))
        self.max_samples = float(max_samples) if max_samples is not None else None
        self.nodes = {}

    def fit(self, X, T, E):
        n = len(X)
        # bootstrap : taille n par défaut, ou n*max_samples si précisé (0 < max_samples <= 1)
        bs = n if self.max_samples is None else int(np.ceil(n * self.max_samples))
        bs = max(1, min(bs, n))
        idx = self.rng.integers(0, n, size=bs)  # bootstrap
        Xb = X[idx]
        Tb = T[idx]
        Eb = E[idx]
        p = X.shape[1]
        if self.max_features is None:
            self.max_features = max(1, int(np.sqrt(p)))
        elif isinstance(self.max_features, float) and self.max_features <= 1:
            self.max_features = max(1, int(np.ceil(p * self.max_features)))
        else:
            self.max_features = max(1, min(p, int(self.max_features)))
        self._build(0, np.arange(bs), Xb, Tb, Eb, 0)
        return self

    def _build(self, nid, rows, X, T, E, depth):
        if (len(rows) < self.min_samples_split) or (depth >= self.max_depth) \
                or (E[rows].sum() < 3) or (len(np.unique(T[rows])) < 2):
            self.nodes[nid] = ("leaf", self._na(rows, T, E))
            return
        feats = self.rng.choice(X.shape[1], size=self.max_features, replace=False)
        best = None
        for f in feats:
            xv = X[rows, f]
            lo, hi = float(xv.min()), float(xv.max())
            if hi - lo < 1e-9:
                continue
            for _ in range(self.k_candidates):
                thr = float(self.rng.uniform(lo, hi))
                left = xv <= thr
                if int(left.sum()) < self.min_samples_leaf or int((~left).sum()) < self.min_samples_leaf:
                    continue
                sc = _node_logrank_score(T[rows], E[rows], left)
                if (best is None and np.isfinite(sc)) or (best is not None and sc > best[0]):
                    best = (sc, f, thr)
        if best is None:
            self.nodes[nid] = ("leaf", self._na(rows, T, E))
            return
        sc, f, thr = best
        left_mask = X[rows, f] <= thr
        lr, rr = rows[left_mask], rows[~left_mask]
        self.nodes[nid] = ("split", int(f), float(thr), 2 * nid + 1, 2 * nid + 2)
        self._build(2 * nid + 1, lr, X, T, E, depth + 1)
        self._build(2 * nid + 2, rr, X, T, E, depth + 1)

    def _na(self, rows, T, E):
        t = np.asarray(T[rows], dtype=float)
        e = np.asarray(E[rows], dtype=float)
        o = np.argsort(t, kind="mergesort")
        t, e = t[o], e[o]
        ut = np.unique(t)
        out_t, out_h = [], []
        H = 0.0
        for u in ut:
            at_risk = int((t >= u).sum())
            ev = int(((t == u) & (e >= 0.5)).sum())
            if ev > 0 and at_risk > 0:
                H += ev / at_risk
                out_t.append(float(u))
                out_h.append(float(H))
        if not out_t:
            out_t = [float(t.max()) if len(t) else 1.0]
            out_h = [0.0]
        return (np.asarray(out_t), np.asarray(out_h))

    def predict_chf(self, X):
        hs = np.zeros((len(X), len(self._grid)))
        g = self._grid
        for i in range(len(X)):
            nid = 0
            while True:
                node = self.nodes[nid]
                if node[0] == "leaf":
                    ts, hsarr = node[1]
                    j = np.searchsorted(ts, g, side="right") - 1
                    j = np.clip(j, 0, len(ts) - 1)
                    val = np.where(g < ts[0], 0.0, hsarr[j])
                    hs[i] = val
                    break
                _, f, thr, lc, rc = node
                nid = lc if X[i, f] <= thr else rc
        return hs

    def set_grid(self, grid):
        self._grid = np.asarray(grid, dtype=float)


class RandomSurvivalForest:
    """Forêt de survie (extra-arbres bootstrap + log-rank split,
    hazard moyen de Nelson-Aalen). Implémentation maison documentée ;
    une version indépendante (scikit-survival) est testée dans le
    notebook 04, sections 15-19."""

    def __init__(self, n_estimators=40, min_samples_leaf=10, max_features=None,
                 k_candidates=4, max_depth=14, min_samples_split=None, seed=SEED, max_samples=None):
        self.n_estimators = n_estimators
        self.min_samples_leaf = min_samples_leaf
        self.max_features = max_features
        self.k_candidates = k_candidates
        self.max_depth = max_depth
        self.min_samples_split = int(min_samples_split or (2 * min_samples_leaf))
        self.seed = seed
        self.max_samples = float(max_samples) if max_samples is not None else None
        self.trees = []

    def fit(self, X, T, E, grid):
        self.trees = []
        rng = np.random.default_rng(self.seed)
        for i in range(self.n_estimators):
            tr = SurvivalExtraTree(rng, self.min_samples_leaf, self.max_features,
                                   self.k_candidates, self.max_depth, self.min_samples_split,
                                   max_samples=self.max_samples)
            tr.fit(X, T, E)
            tr.set_grid(grid)
            self.trees.append(tr)
        return self

    def predict_chf(self, X):
        if len(self.trees) == 0:
            return np.full((len(X), 0), np.nan)
        acc = np.zeros((len(X), len(self._grid)))
        for tr in self.trees:
            acc += tr.predict_chf(X)
        return acc / len(self.trees)

    def set_grid(self, grid):
        self._grid = np.asarray(grid, dtype=float)
        for tr in self.trees:
            tr.set_grid(grid)

    def predict_survival(self, X, grid):
        self.set_grid(grid)
        H = self.predict_chf(X)
        return np.exp(-H)


# --------------------------------------------------------------------------
# 6. Inférence uniforme sur grille pour tous les modèles de survie
# --------------------------------------------------------------------------
def survival_grid(tr, te, step=GRID_STEP):
    """Grille commune : du pas step jusqu'au max(train durée, valeurs utiles)."""
    cap = int(np.nanmax(np.concatenate([tr["Duration"].to_numpy(float),
                                        te["Duration"].to_numpy(float)])))
    cap = max(cap + 30, 120)
    return np.arange(0.0, cap + step, step, dtype=float)


def cox_survival_matrix(cph, X, grid):
    s = cph.predict_survival_function(X, times=list(grid))
    return s.to_numpy().T  # (n, grid)


def aft_survival_matrix(m, X, grid):
    s = m.predict_survival_function(X, times=list(grid))
    return s.to_numpy().T


def dist_to_outputs(Smat, grid, horizons=HORIZONS):
    """Quantiles Q25/Q50/Q75, espérance et probabilités de paiement <= h."""
    out = {"q25": np.full(Smat.shape[0], np.nan),
           "q50": np.full(Smat.shape[0], np.nan),
           "q75": np.full(Smat.shape[0], np.nan),
           "expect": np.full(Smat.shape[0], np.nan)}
    probs = {h: np.full(Smat.shape[0], np.nan) for h in horizons}
    g = grid
    for i in range(Smat.shape[0]):
        s = Smat[i]
        valid = np.isfinite(s)
        if not valid.any():
            continue
        # S est décroissante : dernier point valide = "queue"
        # quantiles
        for target, key in [(0.75, "q25"), (0.50, "q50"), (0.25, "q75")]:
            idx = np.where(valid & (s <= target))[0]
            out[key][i] = g[idx[0]] if len(idx) else np.nan
        ss = np.where(valid, s, 0.0)
        out["expect"][i] = float(np.trapezoid(ss, g))
        for h in horizons:
            idx = np.searchsorted(g, float(h), side="right") - 1
            idx = int(np.clip(idx, 0, len(g) - 1))
            probs[h][i] = 1.0 - ss[idx]
    return out, probs


# --------------------------------------------------------------------------
# 7. Métriques
# --------------------------------------------------------------------------
def metrics_rows(actual, pred):
    actual = np.asarray(actual, dtype=float)
    pred = np.asarray(pred, dtype=float)
    mask = np.isfinite(actual) & np.isfinite(pred)
    actual, pred = actual[mask], pred[mask]
    if len(actual) == 0:
        return None
    ae = np.abs(pred - actual)
    return {"N": int(len(actual)), "MAE": float(ae.mean()), "MedAE": float(np.median(ae)),
            "RMSE": float(np.sqrt((ae ** 2).mean())), "Bias": float((pred - actual).mean()),
            "Pct_Within_7d": float((ae <= 7).mean()),
            "Pct_Within_15d": float((ae <= 15).mean()),
            "Pct_Within_30d": float((ae <= 30).mean())}


# --------------------------------------------------------------------------
# 7bis. Convention unique de métrique (MAE poolée pondérée) — TÂCHE 2
# --------------------------------------------------------------------------
def pooled_mae(actual, pred, weights=None):
    """MAE poolée sur TOUTES les observations test, tous plis confondus.

    Convention unique du projet (contrainte 4) : pondération par le nombre de
    paiements test de chaque pli, obtenue simplement en agrégeant toutes les
    lignes Event=1 puis en moyennant les erreurs absolues — équivalent à une
    moyenne pondérée par le nombre d'observations par pli.
    """
    actual = np.asarray(actual, dtype=float)
    pred = np.asarray(pred, dtype=float)
    mask = np.isfinite(actual) & np.isfinite(pred)
    if not mask.any():
        return np.nan, 0
    d = actual[mask]
    p = pred[mask]
    w = None if weights is None else np.asarray(weights, dtype=float)[mask]
    ae = np.abs(p - d)
    if w is not None and float(np.sum(w)) > 0:
        return float(np.average(ae, weights=w)), int(mask.sum())
    return float(ae.mean()), int(mask.sum())


def client_blocks(pred_paid, cluster_col="End_Customer"):
    """Découpe un DataFrame de prédictions poolées en blocs de clusters.

    Chaque bloc = toutes les observations d'un même cluster (End_Customer).
    Nécessaire pour le block bootstrap / tests au niveau client (contrainte 3).
    """
    if cluster_col not in pred_paid.columns:
        return [(str(i), pred_paid.index.to_numpy()) for i in range(len(pred_paid))]
    clusters = pred_paid[cluster_col].astype("string").fillna("__MISSING__").astype(str)
    out = []
    for c in clusters.unique():
        m = (clusters == c).to_numpy()
        out.append((c, np.flatnonzero(m)))
    return out


def _ae_long(pred_paid, col, actual_col="Duration"):
    """Erreur absolue par observation pour une colonne de prédiction."""
    x = pred_paid[[actual_col, col]].copy()
    a = pd.to_numeric(x[actual_col], errors="coerce").to_numpy(float)
    p = pd.to_numeric(x[col], errors="coerce").to_numpy(float)
    mask = np.isfinite(a) & np.isfinite(p)
    return a[mask], p[mask], np.abs(p[mask] - a[mask])


BRIER_CONVENTION = "event_probability"
"""Convention unique du Brier IPCW du projet (voir ``ipcw_brier``).

``p = P(T <= h)`` : probabilite predite d'EVENEMENT avant l'horizon, jamais une
probabilite de survie. Toutes les colonnes ``P30_*``/``P60_*``/``P90_*``/``BP*``
sorties de ``dist_to_outputs`` (``1 - S(h)``) suivent cette convention.
"""


def ipcw_brier(durations, events, pred_event, h, train_durations=None, train_events=None,
               g_floor=0.01):
    """Brier score pondere IPCW a un horizon, convention probabilite d'evenement.

    Convention (unique, explicite)
    ------------------------------
    - ``p_i = P(T_i <= h | X_i)`` : probabilite predite d'evenement (paiement)
      avant l'horizon ; c'est ce que produisent les colonnes ``P*_`` et ``BP*``.
    - ``y_i = I(T_i <= h et delta_i = 1)`` : indicateur observe de l'evenement
      avant l'horizon.

    Formule (Graf et al. 1999, equivalente a ``sksurv.metrics.brier_score`` qui
    travaille en probabilite de survie ``pi = 1 - p``) ::

        BS(h) = 1/n * SUM_i [ y_i * (1 - p_i)^2 / G(T_i)
                            + I(T_i > h) * p_i^2 / G(h) ]

    Traitements inclus :
    - ``G`` = Kaplan-Meier de l'indicateur de censure, estimee sur
      ``train_durations``/``train_events`` lorsque fourni (convention
      scikit-survival) sinon sur l'echantillon d'evaluation, et bornee a
      ``g_floor`` (poids au plus ``1/g_floor``) ;
    - un sujet **cense avant l'horizon** n'a aucun terme (poids 0) mais reste
      compte dans le denominateur ``n``, comme dans scikit-survival (l'ancienne
      version le supprimait du denominateur, qui etait une somme de poids) ;
    - **horizon non observable** -> ``nan`` : ``h`` non fini ou ``<= 0``, aucun
      cas ni aucun sujet a risque, ou ``h`` au-dela de la plus longue duree
      observee (aucun controle, le terme ``1/G(h)`` n'a pas d'objet et le score
      ne serait pas comparable ; scikit-survival leve une ``ValueError``).

    Retourne
    --------
    float : score a l'horizon ``h`` (plus bas = meilleur), ou ``nan``.
    """
    d = np.asarray(durations, dtype=float).ravel()
    e = np.asarray(events, dtype=float).ravel()
    p = np.asarray(pred_event, dtype=float).ravel()
    h = float(h)
    if not np.isfinite(h) or h <= 0.0:
        return np.nan
    if d.size == 0 or e.size != d.size or p.size != d.size:
        return np.nan
    keep = np.isfinite(d) & np.isfinite(e) & np.isfinite(p)
    if not keep.any():
        return np.nan
    d, e, p = d[keep], e[keep], p[keep]
    n = d.size

    cases = (d <= h) & (e == 1.0)
    controls = d > h
    if not cases.any() and not controls.any():
        return np.nan                      # tout est censure avant h
    if not controls.any():
        return np.nan                      # horizon au-dela du suivi observe

    # --- loi de la censure G ---
    gd = np.asarray(train_durations, dtype=float).ravel() if train_durations is not None else d
    ge = np.asarray(train_events, dtype=float).ravel() if train_events is not None else e
    if gd.size == 0 or ge.size != gd.size:
        gd, ge = d, e
    ok = np.isfinite(gd) & np.isfinite(ge)
    gd, ge = gd[ok], ge[ok]
    if gd.size == 0:
        return np.nan
    km = KaplanMeierFitter().fit(gd, event_observed=(1.0 - ge).astype(int))
    g_t = np.clip(km.survival_function_at_times(d[cases]).to_numpy(dtype=float).ravel(),
                  g_floor, 1.0)
    g_h = float(np.clip(km.survival_function_at_times([h]).to_numpy(dtype=float).ravel()[0],
                        g_floor, 1.0))

    g_all = np.ones(n)
    g_all[cases] = g_t
    err = np.where(cases, (1.0 - p) ** 2 / g_all, 0.0)
    err = err + np.where(controls, p ** 2 / g_h, 0.0)
    return float(err.sum() / n)


def safe_cindex(durations, events, risk):
    try:
        return float(concordance_index(np.asarray(durations, dtype=float),
                                       -np.asarray(risk, dtype=float),
                                       np.asarray(events, dtype=int)))
    except Exception:
        return np.nan


def coverage_interval(duration, q25, q75):
    mask = np.isfinite(duration) & np.isfinite(q25) & np.isfinite(q75)
    if not mask.any():
        return {"N": 0, "coverage_50": np.nan, "pct_above_q25": np.nan,
                "median_width": np.nan}
    d, a, b = duration[mask], q25[mask], q75[mask]
    return {"N": int(mask.sum()),
            "coverage_50": float(((d >= a) & (d <= b)).mean()),
            "pct_above_q25": float((d >= a).mean()),
            "median_width": float(np.median(b - a))}


# --------------------------------------------------------------------------
# 8. Distributions de référence pour baselines / fallback
# --------------------------------------------------------------------------
def build_reference_dists(tr, grid):
    """KMs (durée, événement) sur le train : global + par catégorie + par termes."""
    refs = {}
    dur = tr["Duration"].to_numpy(float)
    ev = tr["Event"].to_numpy(int)
    km = KaplanMeierFitter().fit(dur, ev).survival_function_at_times(list(grid)).to_numpy().squeeze()
    refs["global"] = 1.0 - km

    cat = tr["Revenue_Category"].astype("string").fillna("__MISSING__")
    for v in cat.unique():
        m = (cat == v)
        if int(m.sum()) >= 50 and int(ev[m].sum()) >= 30:
            s = KaplanMeierFitter().fit(dur[m], ev[m]).survival_function_at_times(list(grid)).to_numpy().squeeze()
            refs[("category", v)] = 1.0 - s
    terms = tr["Payment_Terms"].astype("string").fillna("__MISSING__")
    for v in terms.unique():
        m = (terms == v)
        if int(m.sum()) >= 50 and int(ev[m].sum()) >= 30:
            s = KaplanMeierFitter().fit(dur[m], ev[m]).survival_function_at_times(list(grid)).to_numpy().squeeze()
            refs[("terms", v)] = 1.0 - s
    return refs


def reference_dist_for_row(rev_cat, terms, refs, emp, min_emp=EMPIR_MIN_HISTORY):
    if emp is not None and len(emp) >= min_emp:
        emp = np.asarray(emp, dtype=float)
        q25, q50, q75 = np.quantile(emp, [0.25, 0.5, 0.75])
        p30 = float(np.mean(emp <= 30))
        p60 = float(np.mean(emp <= 60))
        p90 = float(np.mean(emp <= 90))
        return q25, q50, q75, p30, p60, p90, "empirique_client"
    key = ("category", str(rev_cat)) if ("category", str(rev_cat)) in refs else "global"
    if key == "global" and str(rev_cat) != "nan":
        key = ("category", str(rev_cat)) if ("category", str(rev_cat)) in refs else "global"
    km = refs[key]
    g = refs["_grid"]
    d = km  # P(paiement <= t)
    q25 = g[np.searchsorted(d, 0.25, side="left")] if np.any(d >= 0.25) else g[-1]
    q50 = g[np.searchsorted(d, 0.50, side="left")] if np.any(d >= 0.50) else g[-1]
    q75 = g[np.searchsorted(d, 0.75, side="left")] if np.any(d >= 0.75) else g[-1]
    p30 = d[np.searchsorted(g, 30, side="right") - 1]
    p60 = d[np.searchsorted(g, 60, side="right") - 1]
    p90 = d[np.searchsorted(g, 90, side="right") - 1]
    return q25, q50, q75, float(p30), float(p60), float(p90), ("KM_" + str(key))


# --------------------------------------------------------------------------
# 9. Boucle walk-forward
# --------------------------------------------------------------------------
def temporal_folds(df, min_train_events=MIN_TRAIN_EVENTS, min_paid_test=MIN_PAID_TEST):
    years = np.sort(df["Invoice_Date"].dt.year.unique())
    fold_defs, excluded = [], []
    for te_y in years[1:]:
        tr_end = pd.Timestamp(f"{te_y - 1}-12-31")
        tr = df[df["Invoice_Date"] <= tr_end]
        te = df[(df["Invoice_Date"] >= pd.Timestamp(f"{te_y}-01-01")) &
                (df["Invoice_Date"] <= pd.Timestamp(f"{te_y}-12-31"))]
        n_ev = int(tr["Event"].sum())
        n_paid_te = int(te["Event"].sum())
        if n_ev < min_train_events or n_paid_te < min_paid_test:
            excluded.append({"Annee_candidate": int(te_y), "N_train": int(len(tr)),
                             "Evenements_train": n_ev, "N_test": int(len(te)),
                             "Payees_test": n_paid_te,
                             "Raison": "train trop petit" if n_ev < min_train_events else "test trop petit"})
            continue
        fold_defs.append({"Fold": len(fold_defs) + 1, "Test_Year": int(te_y),
                          "Train_End": tr_end.date(),
                          "Test_Start": pd.Timestamp(f"{te_y}-01-01").date(),
                          "Test_End": min(pd.Timestamp(f"{te_y}-12-31"),
                                          pd.Timestamp(df["Data_Cutoff_Date"].max())).date(),
                          "N_Train": int(len(tr)), "N_Test": int(len(te)),
                          "N_Paid_Test": n_paid_te, "N_Cens_Test": int((te["Event"] == 0).sum())})
    return pd.DataFrame(fold_defs), excluded, years


def run_walkforward(df, n_boot=200, verbose=True, max_folds=None, rsf_trees=40):
    """Exécute la validation temporelle complète et retourne un dict de résultats."""
    t0 = time.time()
    fold_defs, excluded, years = temporal_folds(df)
    if max_folds is not None and len(fold_defs) > max_folds:
        fold_defs = fold_defs.iloc[:max_folds].copy()
    results = {
        "version": VERSION,
        "fold_defs": fold_defs.to_dict("records"),
        "excluded_years": excluded,
        "years": [int(y) for y in years],
        "log": [],
    }

    fold_metrics = []
    fold_detail = []
    fold_brier = []
    fold_cal = []
    pred_pool = []

    gmed_all = float(df.loc[df["Event"] == 1, "Duration"].median())

    for d in fold_defs.itertuples():
        fy = int(d.Fold)
        tr_end = pd.Timestamp(str(d.Train_End))
        te_end = pd.Timestamp(str(d.Test_End))
        tr_raw = df[df["Invoice_Date"] <= tr_end]
        te = df[(df["Invoice_Date"] > tr_end) & (df["Invoice_Date"] <= te_end)].copy()
        tr = apply_closing(tr_raw, tr_end)

        # --- features PIT (contexte train + test identique) ---
        comb = pd.concat([tr, te])
        feat = add_customer_history_pit(comb)
        tr_f = tr.copy()
        tr_f[feat.columns] = feat.loc[tr.index]
        te_f = te.copy()
        te_f[feat.columns] = feat.loc[te.index]
        tr_f = enrich_features(tr_f)
        te_f = enrich_features(te_f)

        # --- baselines apprises sur train ---
        train_paid_delay = tr_f.loc[tr_f["Event"] == 1, "Payment_Delay"].astype(float)
        gmean = float(train_paid_delay.mean()) if len(train_paid_delay) else 0.0
        gmed = float(train_paid_delay.median()) if len(train_paid_delay) else 0.0
        te_f["BG"] = gmed
        te_f["BM"] = np.where(te_f["Hist_Paid_Count"] > 0,
                              te_f["Hist_Delay_Mean"], gmean)
        te_f["BD"] = np.where(te_f["Hist_Paid_Count"] >= MEDIAN_MIN_HISTORY,
                              te_f["Hist_Delay_Median"],
                              np.where(te_f["Hist_Paid_Count"] >= 1,
                                       te_f["Hist_Delay_Mean"], gmed))

        # grille de survie
        grid = survival_grid(tr_f, te_f)
        refs = build_reference_dists(tr_f, grid)
        refs["_grid"] = grid

        # --- distributions de référence pour baselines (intervalles) ---
        emp_by_cust = {c: np.sort(np.asarray(g["Payment_Delay"].astype(float).dropna()))
                       for c, g in tr_f[tr_f["Event"] == 1].groupby(tr_f.loc[tr_f["Event"] == 1, "End_Customer"].astype("string"))} \
            if "End_Customer" in tr_f else {}
        for colset in ["q25", "q50", "q75", "p30", "p60", "p90", "ref"]:
            te_f["BX_" + str(colset)] = np.nan
        # simplifié : quantiles de référence par ligne
        bq = []
        for idx, row in te_f.iterrows():
            emp = emp_by_cust.get(str(row.get("End_Customer")))
            q25, q50, q75, p30, p60, p90, ref = reference_dist_for_row(
                row.get("Revenue_Category"), row.get("Payment_Terms"), refs, emp)
            bq.append((q25, q50, q75, p30, p60, p90, ref))
        bq = pd.DataFrame(bq, columns=["q25", "q50", "q75", "p30", "p60", "p90", "ref"], index=te_f.index)
        te_f["BQ25"] = bq["q25"]
        te_f["BQ50"] = bq["q50"]
        te_f["BQ75"] = bq["q75"]
        te_f["BP30"] = bq["p30"]
        te_f["BP60"] = bq["p60"]
        te_f["BP90"] = bq["p90"]

        # --- preprocessing sur train uniquement ---
        pre = build_preprocessor(tr_f)
        Xtr = apply_preprocessor(tr_f, pre)
        const_cols = [c for c in Xtr.columns if Xtr[c].nunique() <= 1]
        Xtr = Xtr.drop(columns=const_cols)
        Xte = apply_preprocessor(te_f, pre).reindex(columns=Xtr.columns, fill_value=0.0)

        models = {}

        # Cox
        cph, fit_err, pen = fit_cox(Xtr, tr_f)
        models["Cox"] = ("cox", cph, fit_err)

        # AFT
        for name, cls in AFT_MODELS.items():
            m, err = fit_aft(cls, Xtr, tr_f)
            models[name] = ("aft", m, err)

        # RSF
        rsf, err = None, "ok"
        try:
            Xn = Xtr.to_numpy(float)
            Tn = tr_f["Duration"].to_numpy(float)
            En = tr_f["Event"].to_numpy(int)
            rsf = RandomSurvivalForest(n_estimators=rsf_trees, seed=SEED + fy).fit(Xn, Tn, En, grid)
        except Exception as e:
            err = str(e)[:300]
        models["RSF"] = ("rsf", rsf, err)

        # --- inférence survie sur test ---
        surv_out = {}
        Xte_np = Xte.to_numpy(float)
        for name, (kind, m, err) in models.items():
            if kind == "cox":
                if m is None:
                    surv_out[name] = None
                    continue
                S = cox_survival_matrix(m, Xte, grid)
                risk = m.predict_partial_hazard(Xte).to_numpy(float)
                te_f["Risk_%s" % name] = risk
            elif kind == "aft":
                if m is None:
                    surv_out[name] = None
                    continue
                S = aft_survival_matrix(m, Xte, grid)
                try:
                    # risque = -espérance (transformée monotone) ; la méthode
                    # log-hazard-relative n'existe pas sur les fitters AFT.
                    te_f["Risk_%s" % name] = -pd.to_numeric(
                        m.predict_expectation(Xte), errors="coerce").to_numpy(float).ravel()
                except Exception:
                    te_f["Risk_%s" % name] = np.nan
            else:  # rsf
                if rsf is None or err != "ok":
                    surv_out[name] = None
                    continue
                S = rsf.predict_survival(Xte_np, grid)
                chf = -np.log(np.clip(S, 1e-12, None))
                idx30 = int(np.searchsorted(grid, 30.0, side="right") - 1)
                te_f["Risk_%s" % name] = chf[:, idx30]
            dout, probs = dist_to_outputs(np.asarray(S), grid)
            if kind == "aft":
                # compenser le epsilon de décalage appliqué au fit
                for k in ["q25", "q50", "q75", "expect"]:
                    dout[k] = np.clip(dout[k] - 0.5, 0.0, None)
            for k, colname in [("q25", "Q25_%s" % name), ("q50", "Q50_%s" % name),
                               ("q75", "Q75_%s" % name), ("expect", "E_%s" % name)]:
                te_f[colname] = dout[k]
            for h, col in probs.items():
                te_f["P%d_%s" % (h, name)] = probs[h]
            te_f["Risk_%s" % name] = te_f.get("Risk_%s" % name, np.nan)
            surv_out[name] = {"S": np.asarray(S), "probs": probs}

        # --- métriques ponctuelles sur paiements observés ---
        paid = te_f[te_f["Event"] == 1]
        point_cols = {"Baseline_Globale": "BG", "Baseline_Moyenne_Client": "BM",
                      "Baseline_Mediane_Client": "BD"}
        surv_point_cols = {n: "Q50_%s" % n for n in models if "Q50_%s" % n in te_f.columns}
        point_cols.update({("Cox_Q50" if n == "Cox" else n + "_Q50"): c for n, c in surv_point_cols.items()})

        all_point = {}
        for mname, col in point_cols.items():
            r = metrics_rows(paid["Duration"].values.astype(float),
                             pd.to_numeric(paid[col], errors="coerce").values)
            all_point[mname] = r
        # expectation des modèles de survie
        for n in models:
            col = "E_%s" % n
            if col in te_f.columns:
                r = metrics_rows(paid["Duration"].values.astype(float),
                                 pd.to_numeric(paid[col], errors="coerce").values)
                all_point[n + "_Esp"] = r

        # métriques survie (population test complète)
        cidx = {}
        brier = {"Fold": fy}
        cal = {"Fold": fy}
        for n in models:
            risk_col = "Risk_%s" % n
            if risk_col in te_f.columns and surv_out.get(n) is not None:
                cidx[n] = safe_cindex(te_f["Duration"].values, te_f["Event"].values,
                                      te_f[risk_col].values)
                for h in HORIZONS:
                    pcol = "P%d_%s" % (h, n)
                    if pcol in te_f.columns:
                        brier["Brier_%d_%s" % (h, n)] = ipcw_brier(
                            te_f["Duration"].values, te_f["Event"].values,
                            te_f[pcol].values.astype(float), float(h))
                        kmt = KaplanMeierFitter().fit(te_f["Duration"].values.astype(float),
                                                      te_f["Event"].values)
                        obs = 1.0 - float(kmt.survival_function_at_times([float(h)]).to_numpy().squeeze())
                        cal["Cal_%d_%s" % (h, n)] = float(te_f[pcol].mean()) - obs
            else:
                cidx[n] = np.nan

        for h in HORIZONS:
            brier["Brier_%d_Baselines" % h] = ipcw_brier(
                te_f["Duration"].values, te_f["Event"].values,
                te_f["BP%d" % h].values.astype(float), float(h))
            kmt = KaplanMeierFitter().fit(te_f["Duration"].values.astype(float), te_f["Event"].values)
            obs = 1.0 - float(kmt.survival_function_at_times([float(h)]).to_numpy().squeeze())
            cal["Cal_%d_Baselines" % h] = float(te_f["BP%d" % h].mean()) - obs

        fold_brier.append(brier)
        fold_cal.append(cal)

        for mname, r in all_point.items():
            if r is None:
                continue
            fold_metrics.append({"Fold": fy, "Model": mname, "N": r["N"], "MAE": r["MAE"],
                                 "MedAE": r["MedAE"], "RMSE": r["RMSE"], "Bias": r["Bias"],
                                 "Pct_Within_7d": r["Pct_Within_7d"],
                                 "Pct_Within_15d": r["Pct_Within_15d"],
                                 "Pct_Within_30d": r["Pct_Within_30d"],
                                 "C_Index": cidx.get(mname.replace("_Q50", ""), np.nan)})

        fold_detail.append({"Fold": fy, "Test_Year": int(d.Test_Year), "N_Train": int(len(tr_f)),
                            "N_Test": int(len(te_f)), "N_Paid_Test": int(paid["Event"].sum()),
                            "N_Events_Train": int(tr_f["Event"].sum()),
                            "N_Features": int(len(Xtr.columns)), "Penalizer_Cox": pen,
                            "Train_Median_Delay": gmed,
                            "C_index_Cox": cidx.get("Cox"), "C_index_R2orig": None,
                            "Fit_Error": {k: (v[2]) for k, v in models.items()},
                            "Coverage_Cox": coverage_interval(paid["Duration"].values,
                                                              paid["Q25_Cox"].values,
                                                              paid["Q75_Cox"].values)})
        te_f["Fold"] = fy
        pred_pool.append(te_f)

        if verbose:
            print("fold %d | annee %d | n_test %d | payees %d | Cidx Cox %.3f | MAE BD %.1f | MAE Cox %.1f | pen %s"
                  % (fy, int(d.Test_Year), len(te_f), int(paid["Event"].sum()),
                     cidx.get("Cox", np.nan),
                     (all_point.get("Baseline_Mediane_Client") or {}).get("MAE", np.nan),
                     (all_point.get("Cox_Q50") or {}).get("MAE", np.nan), pen))

    results["fold_metrics"] = fold_metrics
    results["fold_detail"] = fold_detail
    results["fold_brier"] = fold_brier
    results["fold_cal"] = fold_cal
    pred_df = pd.concat(pred_pool, ignore_index=True)
    results["pred_df"] = pred_df
    results["runtime_s"] = time.time() - t0
    print("Runtime walk-forward : %.1f s" % results["runtime_s"])
    return results


# --------------------------------------------------------------------------
# 10. Analyse agrégée
# --------------------------------------------------------------------------
def pooled_analysis(results):
    pred_df = results["pred_df"]
    pred_paid = pred_df[pred_df["Event"] == 1].copy()

    point_models = ["Baseline_Globale", "Baseline_Moyenne_Client", "Baseline_Mediane_Client"]
    point_models += sorted([n for n in pred_df.columns if n.startswith("Q50_")])
    comp_rows = []
    for mname in point_models:
        col = "BG" if mname == "Baseline_Globale" else \
              "BM" if mname == "Baseline_Moyenne_Client" else \
              "BD" if mname == "Baseline_Mediane_Client" else mname
        r = metrics_rows(pred_paid["Duration"].values.astype(float),
                         pd.to_numeric(pred_paid[col], errors="coerce").values)
        if r is None:
            continue
        r["Model"] = mname
        comp_rows.append(r)
    comp = pd.DataFrame(comp_rows).set_index("Model")

    # Espérance (modèles de survie)
    esp_rows = []
    for n in sorted(set(c.replace("Q50_", "") for c in pred_df.columns if c.startswith("Q50_"))):
        col = "E_%s" % n
        if col not in pred_df.columns:
            continue
        r = metrics_rows(pred_paid["Duration"].values.astype(float),
                         pd.to_numeric(pred_paid[col], errors="coerce").values)
        if r:
            r["Model"] = n + "_Esp"
            esp_rows.append(r)
    esp = pd.DataFrame(esp_rows).set_index("Model") if esp_rows else pd.DataFrame()

    # C-index poolé
    cidx = {}
    for n in sorted(set(c.replace("Risk_", "") for c in pred_df.columns if c.startswith("Risk_"))):
        cidx[n] = safe_cindex(pred_df["Duration"].values, pred_df["Event"].values,
                              pd.to_numeric(pred_df["Risk_%s" % n], errors="coerce").values)
    comp["C_Index"] = comp.index.map(lambda m: cidx.get(m[4:] if m.startswith("Q50_") else m, np.nan))

    # Couverture Q25-Q75
    coverage = {}
    for n in sorted(set(c.replace("Q25_", "") for c in pred_df.columns if c.startswith("Q25_"))):
        if f"Q25_{n}" in pred_df.columns:
            coverage[n] = coverage_interval(pred_paid["Duration"].values,
                                            pred_paid[f"Q25_{n}"].values,
                                            pred_paid[f"Q75_{n}"].values)
    for n in ["Baseline"]:
        if "BQ25" in pred_df.columns:
            coverage["Baseline"] = coverage_interval(pred_paid["Duration"].values,
                                                     pred_paid["BQ25"].values,
                                                     pred_paid["BQ75"].values)

    # Brier et IBS poolés
    brier_pool = {}
    for n in sorted(set(c.replace("P30_", "") for c in pred_df.columns if c.startswith("P30_"))):
        for h in HORIZONS:
            col = f"P{h}_{n}"
            if col in pred_df.columns:
                brier_pool[(n, h)] = ipcw_brier(pred_df["Duration"].values, pred_df["Event"].values,
                                                pred_df[col].values.astype(float), float(h))
    for h in HORIZONS:
        brier_pool[("Baseline", h)] = ipcw_brier(pred_df["Duration"].values, pred_df["Event"].values,
                                                 pred_df["BP%d" % h].values.astype(float), float(h))
    ibs = {}
    ks30 = sorted(set(k[0] for k in brier_pool if k[1] == 30))
    for n in ks30:
        xs = [float(h) for h in HORIZONS]
        ys = [brier_pool.get((n, h), np.nan) for h in HORIZONS]
        if all(np.isfinite(y) for y in ys):
            ibs[n] = float(trapezoid(ys, xs) / (xs[-1] - xs[0]))

    # Calibration poolée
    km_all = KaplanMeierFitter().fit(pred_df["Duration"].values.astype(float), pred_df["Event"].values)
    cal_pool = {}
    for n in sorted(set(c.replace("P30_", "") for c in pred_df.columns if c.startswith("P30_"))):
        for h in HORIZONS:
            col = f"P{h}_{n}"
            if col in pred_df.columns:
                obs = 1.0 - float(km_all.survival_function_at_times([float(h)]).to_numpy().squeeze())
                cal_pool[(n, h)] = float(pred_df[col].mean()) - obs
    for h in HORIZONS:
        obs = 1.0 - float(km_all.survival_function_at_times([float(h)]).to_numpy().squeeze())
        cal_pool[("Baseline", h)] = float(pred_df["BP%d" % h].mean()) - obs

    return {
        "pooled_point": comp,
        "pooled_expectation": esp,
        "c_index": cidx,
        "coverage": coverage,
        "brier": brier_pool,
        "ibs": ibs,
        "calibration": cal_pool,
        "pred_df": pred_df,
        "pred_paid": pred_paid,
    }


def bootstrap_ci(pred_paid, models, cols, n_boot=200, seed=SEED, cluster_col=None):
    """Intervalle de confiance bootstrap de la MAE (et MedAE) d'un modèle.

    TÂCHE 3 — support du rééchantillonnage par cluster :
    - cluster_col=None (défaut) : bootstrap par facture (comportement historique).
    - cluster_col=... (ex. "End_Customer") : block bootstrap par CLIENT — chaque
      tirage est un échantillon de k clients tirés avec remise, toutes leurs
      factures étant conservées. Les intervalles reflètent alors la corrélation
      intra-client (attendus plus larges que par facture).
    """
    rows = []
    for i, (mname, col) in enumerate(zip(models, cols)):
        x = pred_paid[["Duration", col]].dropna()
        if len(x) < 20:
            continue
        dur = x["Duration"].to_numpy(float)
        pred = pd.to_numeric(x[col], errors="coerce").to_numpy(float)
        order = x.index.to_numpy()
        pos = {idx: j for j, idx in enumerate(pred_paid.index.to_numpy())}
        idxs = np.array([pos[idx] for idx in order], dtype=int)
        rg = np.random.default_rng(seed + i)
        mae_b = np.empty(n_boot)
        med_b = np.empty(n_boot)
        blocks = None
        if cluster_col is not None and cluster_col in pred_paid.columns:
            cl = pred_paid[cluster_col].astype("string").fillna("__MISSING__").astype(str).to_numpy()
            uni = np.unique(cl)
            bmap = {c: np.flatnonzero(cl == c) for c in uni}
            bkeys = list(bmap.keys())
            # position des factures de chaque client dans l'échantillon x
            blk_rows = []
            for c in bmap:
                sel = np.flatnonzero(np.isin(idxs, bmap[c]))
                if len(sel):
                    blk_rows.append(sel)
        else:
            blk_rows = None
        for b in range(n_boot):
            if blk_rows is None:
                idx = rg.integers(0, len(dur), size=len(dur))
                ae = np.abs(dur[idx] - pred[idx])
            else:
                k = len(blk_rows)
                chosen = rg.integers(0, k, size=k)
                sel = np.concatenate([blk_rows[ch] for ch in chosen])
                if len(sel) == 0:
                    mae_b[b] = med_b[b] = np.nan
                    continue
                ae = np.abs(dur[sel] - pred[sel])
            mae_b[b] = ae.mean()
            med_b[b] = np.median(ae)
        mae_b = mae_b[np.isfinite(mae_b)]
        med_b = med_b[np.isfinite(med_b)]
        rows.append({"Model": mname, "N": len(dur), "MAE": float(np.mean(mae_b)),
                     "MAE_lo95": float(np.percentile(mae_b, 2.5)),
                     "MAE_hi95": float(np.percentile(mae_b, 97.5)),
                     "MedAE": float(np.mean(med_b)),
                     "MedAE_lo95": float(np.percentile(med_b, 2.5)),
                     "MedAE_hi95": float(np.percentile(med_b, 97.5))})
    return pd.DataFrame(rows)


def diff_mae_ci(pred_paid, model_col, baseline_col, n_boot=500, seed=SEED,
                cluster_col="End_Customer", actual_col="Duration"):
    """IC95 bootstrap de la DIFFÉRENCE de MAE (model - baseline), par client
    (block bootstrap par End_Customer) par défaut, par facture sinon.

    Un IC qui n'inclut pas 0 à l'avantage du modèle (diff < 0) est un critère
    (c) de la règle de décision. La statistique est la moyenne des différences
    de MAE sur chaque client du rééchantillon (pondérée par son nombre de
    factures) — préserve la corrélation intra-client.
    """
    a, pm, aem = _ae_long(pred_paid, model_col, actual_col)
    base_mask = np.isfinite(pd.to_numeric(pred_paid[actual_col], errors="coerce").to_numpy(float))
    base_col = pd.to_numeric(pred_paid[baseline_col], errors="coerce").to_numpy(float)
    pb = base_col[base_mask]
    ab = pd.to_numeric(pred_paid[actual_col], errors="coerce").to_numpy(float)[base_mask]
    m = np.isfinite(pb) & np.isfinite(ab)
    ab, pb = ab[m], pb[m]
    aeb = np.abs(pb - ab)
    actual_arr = pd.to_numeric(pred_paid[actual_col], errors="coerce").to_numpy(float)
    # alignement de la longueur
    if len(a) != len(aeb):
        # on ne conserve que les paires où le modèle ET la baseline sont définies
        mmod = np.isfinite(actual_arr) & np.isfinite(pd.to_numeric(pred_paid[model_col], errors="coerce").to_numpy(float))
        mbase = mmod & np.isfinite(base_col) & np.isfinite(actual_arr)
        keep = mbase
        if not keep.any():
            return {"diff_mae": np.nan, "ci_lo": np.nan, "ci_hi": np.nan,
                    "significant": False, "mode": "client"}
        d = actual_arr[keep]
        pmm = pd.to_numeric(pred_paid[model_col], errors="coerce").to_numpy(float)[keep]
        pbb = base_col[keep]
        aem = np.abs(pmm - d)
        aeb = np.abs(pbb - d)
    else:
        keep = np.arange(len(a)) if len(a) == len(aeb) else a
        d = actual_arr[keep]
    ae_diff = aem - aeb
    cluster = pred_paid[cluster_col].astype("string").fillna("__MISSING__").astype(str).to_numpy() \
        if (cluster_col in pred_paid.columns) else None
    rg = np.random.default_rng(seed)
    if cluster is None:
        n = len(ae_diff)
        diffs = []
        for _ in range(n_boot):
            idx = rg.integers(0, n, size=n)
            diffs.append(float(ae_diff[idx].mean()))
        diffs = np.asarray(diffs, float)
        return {"diff_mae": float(ae_diff.mean()),
                "ci_lo": float(np.percentile(diffs, 2.5)),
                "ci_hi": float(np.percentile(diffs, 97.5)),
                "significant": float(np.percentile(diffs, 97.5)) < 0,
                "mode": "facture"}
    # block bootstrap par client
    uni = np.unique(cluster[keep])
    blocks = {c: np.flatnonzero(cluster[keep] == c) for c in uni}
    bkeys = list(blocks.keys())
    k = len(bkeys)
    diffs = []
    for _ in range(n_boot):
        chosen = rg.integers(0, k, size=k)
        sel = np.concatenate([blocks[bkeys[ch]] for ch in chosen])
        diffs.append(float(ae_diff[sel].mean()))
    diffs = np.asarray(diffs, float)
    return {"diff_mae": float(ae_diff.mean()),
            "ci_lo": float(np.percentile(diffs, 2.5)),
            "ci_hi": float(np.percentile(diffs, 97.5)),
            "significant": float(np.percentile(diffs, 97.5)) < 0,
            "mode": "client"}


def wilcoxon_paired_by_client(pred_paid, model_col, baseline_col,
                              cluster_col="End_Customer", actual_col="Duration"):
    """Test de Wilcoxon apparié au niveau CLIENT (critère d).

    Agrège l'erreur absolue moyenne par client pour le modèle ET pour la
    baseline, puis teste l'hypothèse d'égalité des médianes des différences
    appariées (un client = une observation appariée). Retourne p-value et
    statistique ; None si < 6 clients exploitables.
    """
    if cluster_col not in pred_paid.columns:
        return None
    a = pd.to_numeric(pred_paid[actual_col], errors="coerce").to_numpy(float)
    pm = pd.to_numeric(pred_paid[model_col], errors="coerce").to_numpy(float)
    pb = pd.to_numeric(pred_paid[baseline_col], errors="coerce").to_numpy(float)
    cl = pred_paid[cluster_col].astype("string").fillna("__MISSING__").astype(str).to_numpy()
    valid = np.isfinite(a) & np.isfinite(pm) & np.isfinite(pb)
    rows = {}
    for c in np.unique(cl[valid]):
        m = cl == c
        ae_m = np.abs(pm[m & valid] - a[m & valid])
        ae_b = np.abs(pb[m & valid] - a[m & valid])
        if len(ae_m) == 0:
            continue
        rows[c] = (float(ae_m.mean()), float(ae_b.mean()))
    if len(rows) < 6:
        return None
    d = pd.DataFrame(rows, index=["mae_model", "mae_base"]).T
    diff = d["mae_model"] - d["mae_base"]
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            res = sp_stats.wilcoxon(diff.to_numpy(float), alternative="two-sided")
        return {"statistic": float(res.statistic), "p_value": float(res.pvalue),
                "n_clients": int(len(diff)),
                "direction_model_better": float(diff.mean()) < 0}
    except ValueError:
        return None


def decision_rule(pred_paid, model_col, baseline_col, min_gain_pct=2.0,
                  min_fold_win_rate=0.6, n_boot=500, seed=SEED,
                  cluster_col="End_Customer"):
    """Règle de décision complète (contraintes a-d, point 3 du cahier des charges).

    Entrée : DataFrame poolé de prédictions (tous plis confondus) contenant les
    colonnes Duration, Event, model_col, baseline_col, Fold et le cluster.
    Sortie : dict avec chaque critère (a,b,c,d), le gain poolé en %, le taux de
    plis gagnants, l'IC95 bootstrap client et la p-value Wilcoxon appariée
    par client, puis une décision binaire.

    (b) gain positif sur une majorité de plis : calculé sur le gain pooled par
    pli (pondéré par le nombre de paiements test de chaque pli).
    """
    paid = pred_paid[pred_paid["Event"] == 1].copy() if "Event" in pred_paid.columns else pred_paid.copy()
    if len(paid) < 30:
        return {"decision": False, "reason": "trop peu d'observations payées"}
    # MAE poolées exactes (critère a)
    mae_m, _ = pooled_mae(pd.to_numeric(paid["Duration"], errors="coerce").to_numpy(float),
                          pd.to_numeric(paid[model_col], errors="coerce").to_numpy(float))
    mae_b, _ = pooled_mae(pd.to_numeric(paid["Duration"], errors="coerce").to_numpy(float),
                          pd.to_numeric(paid[baseline_col], errors="coerce").to_numpy(float))
    gain_pct = 100.0 * (mae_b - mae_m) / mae_b if mae_b > 0 else np.nan
    crit_a = bool(np.isfinite(gain_pct) and gain_pct >= min_gain_pct)

    # (b) taux de plis où pred < baseline (au sens MAE pondéré du pli)
    if "Fold" in paid.columns:
        fold_gains = []
        for f, g in paid.groupby("Fold"):
            mf, _ = pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                               pd.to_numeric(g[model_col], errors="coerce").to_numpy(float))
            bf, _ = pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                               pd.to_numeric(g[baseline_col], errors="coerce").to_numpy(float))
            if np.isfinite(mf) and np.isfinite(bf):
                fold_gains.append({"Fold": f, "model": mf, "baseline": bf,
                                   "better": bool(mf < bf)})
        n_folds = len(fold_gains)
        n_wins = int(sum(r["better"] for r in fold_gains))
        fold_win_rate = n_wins / n_folds if n_folds else np.nan
        crit_b = bool(n_folds >= 3 and fold_win_rate >= min_fold_win_rate)
    else:
        n_folds = n_wins = 0
        fold_win_rate = np.nan
        crit_b = False

    # (c) IC95 bootstrap client de la différence
    diff_ci = diff_mae_ci(paid, model_col, baseline_col, n_boot=n_boot, seed=seed,
                          cluster_col=cluster_col)
    crit_c = bool(diff_ci.get("significant", False))

    # (d) Wilcoxon apparié par client
    wil = wilcoxon_paired_by_client(paid, model_col, baseline_col, cluster_col=cluster_col)
    crit_d = bool(wil is not None and np.isfinite(wil["p_value"]) and wil["p_value"] < 0.05
                  and wil["direction_model_better"])
    decision = bool(crit_a and crit_b and crit_c and crit_d)

    return {
        "model": model_col, "baseline": baseline_col,
        "mae_model": mae_m, "mae_baseline": mae_b, "gain_pct": gain_pct,
        "crit_a_gain": crit_a, "crit_b_folds": crit_b,
        "fold_win_rate": fold_win_rate, "n_folds": n_folds, "n_folds_better": n_wins,
        "crit_c_ci": crit_c, "diff_ci": diff_ci,
        "crit_d_wilcoxon": crit_d, "wilcoxon": wil,
        "decision": decision,
        "rule": "gain>=%.0f%% AND >=%.0f%% plis AND IC95 client exclut 0 AND Wilcoxon p<0.05"
                % (min_gain_pct, 100 * min_fold_win_rate),
    }


def fold_gains_table(pred_paid, model_col, baseline_col):
    """Tableau des gains par pli (MAE pooled par pli, pondérée) pour documentation."""
    paid = pred_paid[pred_paid["Event"] == 1].copy() if "Event" in pred_paid.columns else pred_paid.copy()
    rows = []
    for f, g in paid.groupby("Fold"):
        mf, _ = pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                           pd.to_numeric(g[model_col], errors="coerce").to_numpy(float))
        bf, _ = pooled_mae(pd.to_numeric(g["Duration"], errors="coerce").to_numpy(float),
                           pd.to_numeric(g[baseline_col], errors="coerce").to_numpy(float))
        rows.append({"Fold": int(f), "N_paid": int((g["Event"] == 1).sum()),
                     "MAE_model": mf, "MAE_baseline": bf,
                     "Gain_pct": 100.0 * (bf - mf) / bf if bf > 0 else np.nan,
                     "Better": bool(mf < bf)})
    return pd.DataFrame(rows)


def error_analysis(analysis):
    pred_paid = analysis["pred_paid"]
    out = {}

    def _bucket(_n):
        _n = int(_n)
        if _n <= 0:
            return "nouveau (0 paiement)"
        if _n <= 4:
            return "1-4 paiements"
        if _n <= 19:
            return "5-19 paiements"
        return "20+ paiements"

    groups = {
        "historique_client": pred_paid["Hist_Paid_Count"].fillna(0).astype(int).map(_bucket),
        "nouveau": (pred_paid["Hist_Paid_Count"].fillna(0) == 0).astype(int),
        "annee": pred_paid["Invoice_Year"].astype(int),
        "categorie": pred_paid["Revenue_Category"].astype("string").fillna("__MISSING__"),
        "payment_terms": pred_paid["Payment_Terms"].astype("string").fillna("__MISSING__"),
        "client": pred_paid["End_Customer"].astype("string"),
    }
    amt = pd.to_numeric(pred_paid["Amount"], errors="coerce")
    t1, t2 = amt.quantile([1 / 3, 2 / 3])
    groups["tiers_montant"] = pd.cut(amt, [-np.inf, t1, t2, np.inf],
                                     labels=["T1_faible", "T2_moyen", "T3_eleve"])

    for gname, labels in groups.items():
        rows = []
        uniq = sorted((str(v) for v in labels.unique()))
        for g in uniq:
            m = labels.astype(str) == g
            sub = pred_paid[m]
            paid = sub[sub["Event"] == 1]
            row = {"Groupe": g, "N_total": int(len(sub)), "N_payees": int((sub["Event"] == 1).sum())}
            for mdl, col in [("BD", "BD")]:
                r = metrics_rows(paid["Duration"].values.astype(float),
                                 pd.to_numeric(paid[col], errors="coerce").values)
                row["MAE_" + mdl] = r["MAE"] if r else np.nan
            if f"Q50_Cox" in paid.columns:
                r = metrics_rows(paid["Duration"].values.astype(float),
                                 pd.to_numeric(paid["Q50_Cox"], errors="coerce").values)
                row["MAE_Cox_Q50"] = r["MAE"] if r else np.nan
            rows.append(row)
        out[gname] = rows

    # top erreurs (Cox Q50)
    if "Q50_Cox" in pred_paid.columns:
        pp = pred_paid.copy()
        pp["_err"] = (pd.to_numeric(pp["Q50_Cox"], errors="coerce") - pp["Duration"].astype(float)).abs()
        pp = pp.sort_values("_err", ascending=False)
        out["top_erreurs"] = pp.head(40)[["Invoice_ID", "Fold", "End_Customer", "Revenue_Category",
                                          "Payment_Terms", "Amount", "Hist_Paid_Count",
                                          "Duration", "Q50_Cox", "_err"]].to_dict("records")
    return out


# --------------------------------------------------------------------------
# 11. Sélection du modèle final + moteur hybride
# --------------------------------------------------------------------------
def select_final_model(comp, analysis):
    """Règle conservative : le modele de survie est retenu pour la prévision
    ponctuelle uniquement s'il bat la meilleure baseline de > 2% MAE poolé."""
    baselines = [m for m in comp.index if m in ("Baseline_Globale", "Baseline_Moyenne_Client",
                                                "Baseline_Mediane_Client")]
    surv = [m for m in comp.index if m.startswith("Q50_")]
    bl_best = comp.loc[baselines, "MAE"].idxmin()
    bl_mae = float(comp.loc[bl_best, "MAE"])
    best_model = None
    best_mae = None
    for m in surv:
        mae_m = float(comp.loc[m, "MAE"])
        if mae_m <= bl_mae * (1 - IMPROVEMENT_THRESHOLD):
            if best_mae is None or mae_m < best_mae:
                best_model, best_mae = m, mae_m
    if best_model is not None:
        return {"chosen_point": best_model.replace("Q50_", ""), "mae": best_mae,
                "best_baseline": bl_best.replace("Baseline_", ""), "baseline_mae": bl_mae,
                "improvement_pct": 100 * (1 - best_mae / bl_mae),
                "survival_beats_baseline": True}
    return {"chosen_point": None, "mae": None,
            "best_baseline": bl_best.replace("Baseline_", ""), "baseline_mae": bl_mae,
            "improvement_pct": 0.0,
            "survival_beats_baseline": False}


# --------------------------------------------------------------------------
# 12. Prédiction ponctuelle (fonction publique)
# --------------------------------------------------------------------------
def predict_payment_delay(data, cutoff_date, forecast_end_date=None, historical_path=None,
                          min_hist_for_median=MEDIAN_MIN_HISTORY, *, history_df=None):
    """Prédit le délai de règlement pour chaque facture.

    Paramètres
    ----------
    data : DataFrame avec au minimum End_Customer, Invoice_Date, Amount ;
           options : Payment_Terms, Revenue_Category, Revenue_Subcategory,
           Project, Source, Sales_Status, Deal_Status, Billable_Customer, Due_Date.
    cutoff_date : date de clôture métier (les paiements reçus après cette date
        sont non observables ; les modèles sont ré-entraînés sur <= cutoff).
    forecast_end_date : borne supérieure de la fenêtre de prévision ; colonnes
        concernées filtrées si fournie.
    historical_path : chemin du dataset historique (parquet) ; par défaut
        ``data/processed/survival_dataset.parquet`` résolu par
        ``utils.paths.dataset_path()`` depuis la racine du sous-projet
        analyses/ (indépendant du répertoire courant).

    Retourne un DataFrame avec, par facture :
        Invoice_ID, Customer, Invoice_Date, Amount, Predicted_Delay_Days,
        Predicted_Payment_Date, Q25_Delay, Q50_Delay, Q75_Delay,
        Probability_30_Days, Probability_60_Days, Probability_90_Days,
        Prediction_Method, Prediction_Reliability, Historical_Payment_Count,
        Segment_Reference_Delay_Days, Model_Version, Notes.

    La valeur ponctuelle vient exclusivement de
    ``baseline.published_point_estimate`` (échelle de repli unique, paramètres
    publiés) : aucune valeur n'est inventée, un historique absent descend d'un
    cran de repli et est signalé par ``Prediction_Reliability``.
    ``Segment_Reference_Delay_Days`` est informatif : il donne la médiane du
    segment du client sans que celle-ci soit utilisée tant que la variante
    « repli segment » n'est pas publiée (cf.
    ``data/outputs/model_selection_report.json``).
    """
    if data.empty:
        return pd.DataFrame(columns=["Invoice_ID", "Customer", "Invoice_Date", "Amount",
            "Predicted_Delay_Days", "Predicted_Payment_Date", "Prediction_Reliability"])
    cutoff = pd.Timestamp(cutoff_date).normalize()
    if historical_path is None:
        paths = _paths()
        raw_powerbi = paths.raw_dir() / "powerbi" / "Fact_Revenue.parquet"
        # La source Power BI est prioritaire si elle existe. Le repli traité
        # reste disponible pour les environnements offline/tests.
        if raw_powerbi.exists() and os.getenv("OPENCELL_USE_PROCESSED_SOURCE", "0") != "1":
            from .powerbi_history import prepare_powerbi_history
            hist = prepare_powerbi_history(raw_powerbi, cutoff=cutoff)
        else:
            historical_path = str(paths.dataset_path())
            hist = pd.read_parquet(historical_path)
    else:
        hist = history_df.copy() if history_df is not None else pd.read_parquet(historical_path)
    for c in ["Invoice_Date", "Date_Paid", "Data_Cutoff_Date"]:
        if c in hist.columns:
            hist[c] = pd.to_datetime(hist[c], errors="coerce")

    drop_cols = [c for c in ["Customer_Historical_Invoice_Count",
                             "Customer_Historical_Mean_Payment_Delay"] if c in hist.columns]
    if drop_cols:
        hist = hist.drop(columns=drop_cols)

    # clôture à la date choisie + features PIT sur l'historique clos
    closed = apply_closing(hist, cutoff)
    closed = closed[closed["Event"] >= 0]  # garde la structure
    feat = add_customer_history_pit(closed)
    closed_f = closed.copy()
    closed_f[feat.columns] = feat.loc[closed.index]
    closed_f = enrich_features(closed_f)

    train_paid = closed_f.loc[closed_f["Event"] == 1, "Payment_Delay"].astype(float)
    if not len(train_paid):
        raise ValueError("Aucun paiement observe a la cloture : prediction indisponible.")
    gmean = float(train_paid.mean())
    gmed = float(train_paid.median())

    # référence de segment (apprise sur l'historique clos a cutoff seul) :
    # elle sert de repli pour les factures sans aucun paiement antérieur.
    seg_ref = baseline.segment_reference(closed_f)

    grid = survival_grid(closed_f, closed_f)
    refs = build_reference_dists(closed_f, grid)
    refs["_grid"] = grid
    emp_by_cust = {c: pd.to_numeric(g["Payment_Delay"], errors="coerce").dropna().to_numpy()
                   for c, g in closed_f[closed_f["Event"] == 1].groupby(
                       closed_f.loc[closed_f["Event"] == 1, "End_Customer"].astype("string"))}

    data = data.copy()
    if "Invoice_Date" in data.columns:
        data["Invoice_Date"] = pd.to_datetime(data["Invoice_Date"], errors="coerce")
    if data["Invoice_Date"].isna().any():
        raise ValueError("Date de facture invalide dans le portefeuille a predire.")
    if "End_Customer" not in data.columns:
        for k in ["Customer", "Billable_Customer"]:
            if k in data.columns:
                data["End_Customer"] = data[k]
                break
    if "End_Customer" not in data.columns:
        data["End_Customer"] = "__NA__"
    if "Amount" not in data.columns:
        data["Amount"] = np.nan

    # features PIT pour chaque facture à prédire (point-in-time à sa date)
    pred = data.copy()
    pred["Date_Paid"] = pd.NaT
    pred["Event"] = 0
    pred["Duration"] = np.nan
    pred["Payment_Delay"] = np.nan
    n_hist = len(closed_f)
    hist_ctx = pd.concat([closed_f.reset_index(drop=True), pred.reset_index(drop=True)],
                         ignore_index=True)
    featp = add_customer_history_pit(hist_ctx)
    pred_f = pred.reset_index(drop=True).copy()
    pred_f[featp.columns] = featp.loc[range(n_hist, n_hist + len(pred))].reset_index(drop=True)
    pred_f = enrich_features(pred_f)

    rows = []
    # échelle de repli unique (baseline) : médiane client >= 3 paiements,
    # moyenne client 1-2, puis la cible de repli publiée à 0 paiement ;
    # chaque facture reçoit aussi son niveau de fiabilité.
    pt = baseline.published_point_estimate(pred_f, gmed, segment=seg_ref,
                                           min_history=min_hist_for_median)
    for idx, row in pred_f.iterrows():
        paid_n = float(row.get("Hist_Paid_Count", 0)) if np.isfinite(row.get("Hist_Paid_Count", 0)) else 0
        emp = emp_by_cust.get(str(row.get("End_Customer")))
        est = pt.loc[idx]
        if paid_n >= min_hist_for_median and np.isfinite(row.get("Hist_Delay_Median")):
            q50 = float(est["Predicted_Delay_Days"])
            method = str(est["Prediction_Method"])
            q25 = float(row.get("Hist_Delay_Q25")) if np.isfinite(row.get("Hist_Delay_Q25")) else np.nan
            q75 = float(row.get("Hist_Delay_Q75")) if np.isfinite(row.get("Hist_Delay_Q75")) else np.nan
            p30 = p60 = p90 = None
            if emp is not None and len(emp) >= EMPIR_MIN_HISTORY:
                p30 = float(np.mean(emp <= 30)); p60 = float(np.mean(emp <= 60))
                p90 = float(np.mean(emp <= 90))
            else:
                q25, q50b, q75b, p30, p60, p90, ref = reference_dist_for_row(
                    row.get("Revenue_Category"), row.get("Payment_Terms"), refs, emp)
        else:
            # repli documenté : moyenne client (1-2), segment (0) sinon globale
            q50 = float(est["Predicted_Delay_Days"])
            method = str(est["Prediction_Method"])
            q25, _q50, q75, p30, p60, p90, ref = reference_dist_for_row(
                row.get("Revenue_Category"), row.get("Payment_Terms"), refs, emp)
        d_inv = row["Invoice_Date"]
        d_pay = d_inv + pd.to_timedelta(q50, unit="D")
        q25d = d_inv + pd.to_timedelta(q25 if np.isfinite(q25) else q50, unit="D")
        q75d = d_inv + pd.to_timedelta(q75 if np.isfinite(q75) else q50, unit="D")
        seg_delay = est["Segment_Reference_Delay_Days"]
        rows.append({
            "Invoice_ID": str(row.get("Invoice_ID", row.name)),
            "Customer": str(row.get("End_Customer")),
            "Invoice_Date": d_inv.date().isoformat(),
            "Amount": float(row.get("Amount")) if np.isfinite(row.get("Amount")) else np.nan,
            "Predicted_Delay_Days": float(q50),
            "Predicted_Payment_Date": d_pay.date().isoformat(),
            "Q25_Delay": float(q25) if np.isfinite(q25) else np.nan,
            "Q50_Delay": float(q50),
            "Q75_Delay": float(q75) if np.isfinite(q75) else np.nan,
            "Predicted_Payment_Date_Q25": q25d.date().isoformat() if not pd.isna(q25d) else "",
            "Predicted_Payment_Date_Q75": q75d.date().isoformat() if not pd.isna(q75d) else "",
            "Probability_30_Days": float(p30) if p30 is not None else np.nan,
            "Probability_60_Days": float(p60) if p60 is not None else np.nan,
            "Probability_90_Days": float(p90) if p90 is not None else np.nan,
            "Prediction_Method": method,
            "Prediction_Reliability": str(est["Prediction_Reliability"]),
            "Historical_Payment_Count": int(est["Hist_Paid_Count"]),
            "Segment_Reference_Delay_Days": (float(seg_delay)
                                             if np.isfinite(seg_delay) else np.nan),
            "Model_Version": VERSION if False else "2.0.0",
        })
    out = pd.DataFrame(rows)
    if forecast_end_date is not None:
        fe = pd.Timestamp(forecast_end_date)
        out = out[pd.to_datetime(out["Invoice_Date"]) <= fe]
        out = out[pd.to_datetime(out["Invoice_Date"]) >= cutoff]
    out = out.reset_index(drop=True)
    return out


# --------------------------------------------------------------------------
# 13. Sauvegarde du bundle final
# --------------------------------------------------------------------------
def save_bundle(results, analysis, selection, out_dir=None):
    """Ecrit ``bundle_metadata.json`` et ``bundle.pkl``.

    ``out_dir=None`` (défaut) résout ``models/final_engine`` depuis la racine
    du sous-projet analyses/ via ``utils.paths.bundle_dir()`` : le bundle n'est
    plus écrit dans le répertoire courant.
    """
    if out_dir is None:
        out_dir = str(_paths().bundle_dir())
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    bundle = {
        "version": VERSION,
        "seed": SEED,
        "created_at": pd.Timestamp.now().isoformat(),
        "features": {"numeric": NUMERIC_FEATURES, "categorical": CATEGORICAL_FEATURES},
        "params": {
            "min_history_for_client_median": MEDIAN_MIN_HISTORY,
            "min_history_for_empirical": EMPIR_MIN_HISTORY,
            "horizons": HORIZONS,
            "rare_category_min_count": RARE_CATEGORY_MIN_COUNT,
            "improvement_threshold": IMPROVEMENT_THRESHOLD,
            "penalizers_tried": MODEL_PENALIZERS,
        },
        "selection": selection,
    }
    with (out_dir / "bundle_metadata.json").open("w", encoding="utf-8") as f:
        json.dump(bundle, f, indent=2, ensure_ascii=False, default=str)
    with (out_dir / "bundle.pkl").open("wb") as f:
        pickle.dump({"bundle": bundle, "analysis": analysis}, f)
    return str(out_dir)
