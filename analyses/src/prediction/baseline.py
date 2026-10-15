# -*- coding: utf-8 -*-
"""Règle ponctuelle de production : échelle de repli, fiabilité, publication.

Ce module est la **source unique** de la règle qui transforme l'historique
d'un client en délai de règlement estimé. ``final_pipeline``,
``cutoff`` et ``survival_experiments`` l'importent : il ne dépend que de
numpy/pandas, donc aucun cycle d'import.

Échelle de repli (jamais de valeur inventée, une donnée absente descend
d'un cran puis devient une alerte de fiabilité)::

    n >= 3 paiements   -> médiane client          (Hist_Delay_Median)
    1 <= n <= 2        -> moyenne client          (Hist_Delay_Mean ;
                         identique à la médiane pour n <= 2), ou rétrécissement
                         documenté vers la cible de repli si shrink_lambda > 0
    n = 0 paiement     -> cible de repli : médiane globale (publiée) ou
                         médiane de segment Revenue_Category x Payment_Terms
                         (>= 5 payées sinon repli global)

Chaque ligne porte ``Prediction_Reliability``, dérivé du seul historique
connaissable avant émission (jamais une probabilité subjective).

La variante « repli segment à 0 paiement » et le rétrécissement ont été
évalués en validation temporelle imbriquée : aucun ne passe les critères de
publication, la règle publiée reste donc la baseline médiane client
(``PUBLISHED_*``). Voir ``publication_gate`` et
``docs/DECISION_MODELE_PRODUCTION.md``.
"""
from __future__ import annotations

from datetime import datetime, timezone

import numpy as np
import pandas as pd

__all__ = [
    "MIN_HISTORY_MEDIAN",
    "MIN_SEGMENT_COUNT",
    "SEGMENT_KEYS",
    "SHRINK_LAMBDAS",
    "RELIABILITY_LEVELS",
    "METHODS",
    "PUBLISHED_FALLBACK",
    "PUBLISHED_SHRINK_LAMBDA",
    "PUBLISHED_SCOPE",
    "reliability_level",
    "reliability_levels",
    "reliability_column",
    "segment_keys_of",
    "segment_reference",
    "point_estimate",
    "published_point_estimate",
    "published_rule",
    "fallback_rules",
    "describe_rule",
    "publication_gate",
]

# --- paramètres de la règle (invariants de test, cf. MEDIAN_MIN_HISTORY) ---
MIN_HISTORY_MEDIAN = 3
MIN_SEGMENT_COUNT = 5
SEGMENT_KEYS = ("Revenue_Category", "Payment_Terms")
SHRINK_LAMBDAS = (1, 2, 3, 5, 8)
GLOBAL_KEY = "__GLOBAL__"
MISSING_KEY = "__MISSING__"

# --- règle PUBLIÉE (arbitrée par data/outputs/model_selection_report.json) ---
# La sélection imbriquée (tools/run_production_selection.py) a évalué le repli
# segment à 0 paiement et le rétrécissement : aucun candidat ne passe les
# critères a-d, donc la baseline médiane client reste publiée.
# `fallback` = cible du repli à 0 paiement ET cible du lissage.
PUBLISHED_FALLBACK = "global"      # "global" | "segment"
PUBLISHED_SHRINK_LAMBDA = 0.0      # 0.0 = règle brute, sans lissage
PUBLISHED_SCOPE = "ladder"         # "ladder" | "all"
FALLBACKS = ("global", "segment")

RELIABILITY_LEVELS = [
    "Tres_faible_0_paiement",
    "Faible_1-2_paiements",
    "Moyenne_3-9_paiements",
    "Elevee_10+_paiements",
]

METHOD_MEDIAN_CLIENT = "mediane_client"
METHOD_MEAN_CLIENT = "moyenne_client_fallback"
METHOD_SHRINKAGE = "shrinkage_client_segment"
METHOD_SEGMENT = "mediane_segment"
METHOD_GLOBAL = "globale_fallback"
METHODS = (METHOD_MEDIAN_CLIENT, METHOD_MEAN_CLIENT, METHOD_SHRINKAGE,
           METHOD_SEGMENT, METHOD_GLOBAL)


# --------------------------------------------------------------------------
# Fiabilité
# --------------------------------------------------------------------------
def reliability_level(hist_paid_count):
    """Niveau de fiabilité d'une facture, dérivé de l'historique paiements.

    Critère documenté (pas une probabilité) :
      - ``Tres_faible_0_paiement``   : 0 paiement  -> repli segment/globale ;
      - ``Faible_1-2_paiements``     : 1-2 paiements -> moyenne ou segment ;
      - ``Moyenne_3-9_paiements``    : 3-9  -> médiane client disponible ;
      - ``Elevee_10+_paiements``     : >=10 -> médiane client stabilisée.
    """
    try:
        n = float(hist_paid_count)
    except (TypeError, ValueError):
        n = 0.0
    if not np.isfinite(n) or n <= 0:
        return RELIABILITY_LEVELS[0]
    if n < 3:
        return RELIABILITY_LEVELS[1]
    if n < 10:
        return RELIABILITY_LEVELS[2]
    return RELIABILITY_LEVELS[3]


def reliability_levels(hist_paid_counts):
    """Version vectorisée de :func:`reliability_level` (tableau numpy)."""
    n = pd.to_numeric(pd.Series(np.asarray(hist_paid_counts, dtype=object).ravel()
                                if not isinstance(hist_paid_counts, pd.Series)
                                else hist_paid_counts),
                      errors="coerce").fillna(0).to_numpy(float)
    return np.asarray(np.where(n <= 0, RELIABILITY_LEVELS[0],
                               np.where(n < 3, RELIABILITY_LEVELS[1],
                                        np.where(n < 10, RELIABILITY_LEVELS[2],
                                                 RELIABILITY_LEVELS[3]))), dtype=object)


def reliability_column(frame, source="Hist_Paid_Count"):
    """Colonne ``Prediction_Reliability`` pour un DataFrame."""
    if source in frame.columns:
        counts = frame[source]
    else:
        counts = 0
    out = reliability_levels(counts)
    return pd.Series(out, index=frame.index, name="Prediction_Reliability")


# --------------------------------------------------------------------------
# Référence de segment (apprise sur le train uniquement)
# --------------------------------------------------------------------------
def _segment_key_series(frame, key_cols=SEGMENT_KEYS):
    parts = []
    for c in key_cols:
        s = frame[c] if c in frame.columns else pd.Series(MISSING_KEY, index=frame.index)
        s = pd.Series(s).astype("string").fillna(MISSING_KEY).replace({"": MISSING_KEY})
        parts.append(s)
    out = parts[0]
    for p in parts[1:]:
        out = out + "||" + p
    return out.astype(object)


def segment_keys_of(frame, key_cols=SEGMENT_KEYS):
    """Tableau des clés ``categorie||termes`` d'un DataFrame (même ordre)."""
    return _segment_key_series(frame, key_cols).to_numpy()


def segment_reference(train, key_cols=SEGMENT_KEYS, min_count=MIN_SEGMENT_COUNT,
                      value_col=None):
    """Médiane des délais payés par segment, apprise sur ``train`` **seul**.

    ``train`` doit être fermé à la date de clôture (pas de fuite) et contenir
    les colonnes de ``key_cols`` plus une colonne de délai. Les segments avec
    moins de ``min_count`` paiements payés ne sont **pas** référencés : la
    recherche retombe alors sur la médiane globale (``GLOBAL_KEY``).

    Retourne ``{clé_segment: médiane}`` avec toujours ``GLOBAL_KEY`` si au
    moins un paiement est observé ; sinon dict vide (aucun repli inventé).
    """
    paid = train[train["Event"] == 1] if "Event" in train.columns else train
    if value_col is None:
        for cand in ("Payment_Delay", "Duration"):
            if cand in paid.columns:
                value_col = cand
                break
    if value_col is None:
        raise KeyError("aucune colonne de délai (Payment_Delay / Duration) dans train")
    y = pd.to_numeric(paid[value_col], errors="coerce")
    ok = np.isfinite(y.to_numpy(float))
    if not ok.any():
        return {}
    keys = _segment_key_series(paid, key_cols)[ok]
    yv = y[ok]
    ref = {GLOBAL_KEY: float(yv.median())}
    stat = pd.DataFrame({"_seg": keys.to_numpy(), "_y": yv.to_numpy(float)})
    grp = stat.groupby("_seg")["_y"].agg(["count", "median"])
    for seg, row in grp.iterrows():
        if int(row["count"]) >= min_count and np.isfinite(float(row["median"])):
            ref[str(seg)] = float(row["median"])
    return ref


def _lookup_segment(frame, segment, key_cols=SEGMENT_KEYS):
    """(values, known) : médiane de segment par ligne et disponibilité."""
    n = len(frame)
    vals = np.full(n, np.nan)
    known = np.zeros(n, dtype=bool)
    if not segment:
        return vals, known
    keys = segment_keys_of(frame, key_cols)
    for i, k in enumerate(keys):
        v = segment.get(str(k))
        if v is not None and np.isfinite(float(v)):
            vals[i] = float(v)
            known[i] = True
    return vals, known


# --------------------------------------------------------------------------
# Échelle de repli
# --------------------------------------------------------------------------
def point_estimate(frame, global_median, segment=None, shrink_lambda=0.0,
                   scope="ladder", fallback="global",
                   min_history=MIN_HISTORY_MEDIAN,
                   key_cols=SEGMENT_KEYS, count_col="Hist_Paid_Count",
                   median_col="Hist_Delay_Median", mean_col="Hist_Delay_Mean"):
    """Applique l'échelle de repli à chaque ligne de ``frame``.

    Paramètres
    ----------
    global_median : médiane globale des délais payés, **apprise sur le train**.
    segment : dict renvoyé par :func:`segment_reference` (train seul).
    shrink_lambda : 0 = règle brute ; > 0 = rétrécissement documenté
        ``(n * client + lambda * cible) / (n + lambda)``.
    scope : ``"ladder"`` = rétrécissement uniquement sur la branche 1-2
        paiements (la branche >= 3 garde la médiane client) ; ``"all"`` =
        rétrécissement sur toutes les branches (n = 0 -> cible exacte).
    fallback : cible utilisée à 0 paiement **et** cible du lissage —
        ``"global"`` (médiane globale, règle publiée) ou ``"segment"``
        (médiane de segment Revenue_Category x Payment_Terms, repli global si
        le segment n'est pas référencé).

    Retourne un DataFrame aligné sur ``frame.index`` avec
    ``Predicted_Delay_Days``, ``Prediction_Method``, ``Prediction_Reliability``,
    ``Hist_Paid_Count`` et ``Segment_Reference_Delay_Days`` (médiane de
    segment observée, à titre informatif ; ``NaN`` si absente du référentiel).

    Aucune valeur n'est inventée : sans historique, sans segment et sans
    médiane globale, la prédiction reste ``NaN``.
    """
    if scope not in ("ladder", "all"):
        raise ValueError("scope attendu : 'ladder' ou 'all'")
    if fallback not in FALLBACKS:
        raise ValueError("fallback attendu : %s" % " ou ".join(FALLBACKS))
    lam = float(shrink_lambda)
    if lam < 0:
        raise ValueError("shrink_lambda doit être >= 0")

    n = (pd.to_numeric(frame[count_col], errors="coerce").fillna(0).to_numpy(float)
         if count_col in frame.columns else np.zeros(len(frame)))
    med = (pd.to_numeric(frame[median_col], errors="coerce").to_numpy(float)
           if median_col in frame.columns else np.full(len(frame), np.nan))
    mean = (pd.to_numeric(frame[mean_col], errors="coerce").to_numpy(float)
            if mean_col in frame.columns else np.full(len(frame), np.nan))
    client = np.where(np.isfinite(med), med, mean)

    seg_val, seg_known = _lookup_segment(frame, segment, key_cols)
    gmed = float(global_median) if np.isfinite(global_median) else np.nan
    # cible de repli à 0 paiement et cible du lissage
    use_segment = (fallback == "segment")
    seg_ok = seg_known if use_segment else np.zeros(len(frame), dtype=bool)
    seg_target = np.where(seg_ok, seg_val, gmed)

    m_zero = n <= 0
    m_high = (~m_zero) & (n >= min_history)
    m_low = (~m_zero) & (n < min_history)

    est = np.full(len(frame), np.nan)
    method = np.full(len(frame), METHOD_GLOBAL, dtype=object)

    # --- n = 0 : médiane de segment, sinon médiane globale ---
    est[m_zero] = seg_target[m_zero]
    method[m_zero] = np.where(seg_ok[m_zero], METHOD_SEGMENT, METHOD_GLOBAL)

    # --- n >= min_history : médiane client (ou rétrécissement si scope="all") ---
    if lam > 0 and scope == "all":
        num = n[m_high] * client[m_high] + lam * seg_target[m_high]
        den = n[m_high] + lam
        est[m_high] = np.where(np.isfinite(client[m_high]), num / den, seg_target[m_high])
        method[m_high] = METHOD_SHRINKAGE
    else:
        est[m_high] = np.where(np.isfinite(med[m_high]), med[m_high],
                               np.where(np.isfinite(mean[m_high]), mean[m_high],
                                        seg_target[m_high]))
        method[m_high] = np.where(np.isfinite(med[m_high]), METHOD_MEDIAN_CLIENT,
                                  np.where(np.isfinite(mean[m_high]), METHOD_MEAN_CLIENT,
                                           np.where(seg_ok[m_high], METHOD_SEGMENT,
                                                    METHOD_GLOBAL)))

    # --- 1 <= n < min_history : moyenne client (ou rétrécissement) ---
    if lam > 0:
        num = n[m_low] * client[m_low] + lam * seg_target[m_low]
        den = n[m_low] + lam
        est[m_low] = np.where(np.isfinite(client[m_low]), num / den, seg_target[m_low])
        method[m_low] = METHOD_SHRINKAGE
    else:
        est[m_low] = np.where(np.isfinite(mean[m_low]), mean[m_low],
                              np.where(np.isfinite(med[m_low]), med[m_low],
                                       seg_target[m_low]))
        method[m_low] = np.where(np.isfinite(mean[m_low]), METHOD_MEAN_CLIENT,
                                 np.where(np.isfinite(med[m_low]), METHOD_MEDIAN_CLIENT,
                                          np.where(seg_ok[m_low], METHOD_SEGMENT,
                                                   METHOD_GLOBAL)))

    # --- garde-fou : jamais de NaN silencieux si un repli existe ---
    rescue = ~np.isfinite(est) & np.isfinite(gmed)
    est[rescue] = gmed
    method[rescue] = METHOD_GLOBAL

    out = pd.DataFrame({
        "Predicted_Delay_Days": est,
        "Prediction_Method": method,
        "Prediction_Reliability": reliability_levels(n),
        "Hist_Paid_Count": n.astype(int),
        "Segment_Reference_Delay_Days": np.where(seg_known, seg_val, np.nan),
    }, index=frame.index)
    out["Hist_Paid_Count"] = pd.to_numeric(out["Hist_Paid_Count"], errors="coerce").fillna(0).astype(int)
    return out


def published_rule():
    """Paramètres de la règle publiée (les mêmes que le rapport de sélection).

    Les clés correspondent aux paramètres de :func:`point_estimate`.
    """
    return {"fallback": PUBLISHED_FALLBACK,
            "shrink_lambda": float(PUBLISHED_SHRINK_LAMBDA),
            "scope": PUBLISHED_SCOPE,
            "min_history": MIN_HISTORY_MEDIAN}


def published_point_estimate(frame, global_median, segment=None, **kwargs):
    """Prédiction ponctuelle avec les paramètres publiés.

    Les paramètres explicites (``shrink_lambda``, ``scope``, ``fallback``)
    restent surchargeables : ils servent aux variantes évaluées par
    ``tools/run_production_selection.py``.
    """
    params = published_rule()
    params.update(kwargs)
    return point_estimate(frame, global_median, segment=segment, **params)


# --------------------------------------------------------------------------
# Description de la règle (bundle, rapport, documentation)
# --------------------------------------------------------------------------
def fallback_rules():
    """Échelle de repli sous forme de règles ordonnées (données machine).

    Les règles décrivent la **variante publiée** (cf. :func:`published_rule`) ;
    les variantes évaluées et non retenues restent documentées dans
    ``data/outputs/model_selection_report.json``.
    """
    cible = ("la médiane de segment %s (>= %d payées), repli médiane globale"
             % (" x ".join(SEGMENT_KEYS), MIN_SEGMENT_COUNT)
             if PUBLISHED_FALLBACK == "segment" else "la médiane globale")
    return [
        {"priorite": 1,
         "condition": "Hist_Paid_Count >= %d" % MIN_HISTORY_MEDIAN,
         "statistique": "mediane du client (Hist_Delay_Median)",
         "prediction_method": METHOD_MEDIAN_CLIENT,
         "repli": "moyenne du client si médiane absente, puis la cible de repli"},
        {"priorite": 2,
         "condition": "1 <= Hist_Paid_Count < %d" % MIN_HISTORY_MEDIAN,
         "statistique": "moyenne du client (Hist_Delay_Mean) ; "
                        "médiane == moyenne pour n <= 2",
         "prediction_method": METHOD_MEAN_CLIENT,
         "repli": "cible de repli si moyenne absente",
         "option": ("publié sans lissage (shrink_lambda = 0) ; variante "
                    "(n*client + lambda*cible)/(n + lambda) évaluée dans "
                    "model_selection_report.json, prediction_method=%s"
                    % METHOD_SHRINKAGE)},
        {"priorite": 3,
         "condition": "Hist_Paid_Count == 0",
         "statistique": cible,
         "prediction_method": (METHOD_SEGMENT if PUBLISHED_FALLBACK == "segment"
                               else METHOD_GLOBAL),
         "repli": "mediane globale si la cible n'est pas disponible (%s)" % METHOD_GLOBAL},
    ]


def describe_rule():
    """Description complète de la règle, écrite dans le bundle de production."""
    return {
        "min_history_median": MIN_HISTORY_MEDIAN,
        "segment_keys": list(SEGMENT_KEYS),
        "min_segment_count": MIN_SEGMENT_COUNT,
        "global_key": GLOBAL_KEY,
        "methods": list(METHODS),
        "reliability_levels": list(RELIABILITY_LEVELS),
        "shrink_lambdas": list(SHRINK_LAMBDAS),
        "published": published_rule(),
        "rules": fallback_rules(),
    }


def publication_gate(decision, extra_blocks=(), label=""):
    """Contrôle de sortie vers la production : la publication doit être prouvée.

    ``decision`` : dict renvoyé par ``final_pipeline.decision_rule`` (critères
    a-d). ``extra_blocks`` : iterable de motifs supplémentaires (ex. empreinte
    de données manquante). Retourne ``{"allowed": bool, "reasons": [...]}`` :
    toute condition non démontrée **bloque**, aucune n'est compensée par une
    autre (pas de moyenne de critères).
    """
    reasons = []
    if not isinstance(decision, dict):
        reasons.append("decision absente")
        return {"allowed": False, "reasons": reasons, "label": label,
                "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}

    gain = decision.get("gain_pct")
    if not decision.get("crit_a_gain", False) or not np.isfinite(gain):
        reasons.append("critère a non satisfait : gain MAE insuffisant (%s %%)"
                       % ("nan" if not np.isfinite(gain) else ("%.2f" % gain)))
    if not decision.get("crit_b_folds", False):
        reasons.append("critère b non satisfait : taux de plis gagnants %s"
                       % decision.get("fold_win_rate"))
    if not decision.get("crit_c_ci", False):
        reasons.append("critère c non satisfait : IC95 bootstrap client non excluante")
    if not decision.get("crit_d_wilcoxon", False):
        reasons.append("critère d non satisfait : Wilcoxon apparié non significatif")
    reasons.extend(list(extra_blocks))

    out = {
        "allowed": not reasons,
        "reasons": reasons,
        "label": label,
        "rule": decision.get("rule"),
        "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    if decision.get("crit_a_gain") is not None:
        out["gain_pct"] = float(gain) if np.isfinite(gain) else None
    return out
