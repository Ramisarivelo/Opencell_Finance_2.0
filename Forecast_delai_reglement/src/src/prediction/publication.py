"""Routeur baseline/modèle, abstention, suivi prospectif et porte de publication.

Emplacement conseillé : ``analyses/src/prediction/publication.py``.

Principe (voir la spécification Opencell, sections 8, 10 et 15) :

* la **baseline** (médiane client) sert les clients réguliers à historique suffisant ;
* le **modèle** sert les clients en évolution, variables ou à faible historique ;
* une facture **hors du délai habituel** n'a pas de date (abstention, relance manuelle) ;
* la publication n'est autorisée que par une **porte** qui lit des preuves *prospectives*
  (clôtures gelées puis rapprochées des règlements réellement observés) et une
  validation humaine explicite (finance). Une validation rétrospective ne l'ouvre jamais.

Tant que la porte est fermée, l'application reste en mode OMBRE : la valeur affichée est la baseline
(décision de production du 28/09/2026) et le modèle est calculé à côté, gelé et mesuré.

Aucune dépendance au reste de ``src/`` : le module ne lit ni ne modifie les données brutes.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional, Protocol

import numpy as np
import pandas as pd
from scipy import stats

VERSION_PROTOCOLE = "publication-2.0.0"
MODE_PUBLIE = "PUBLIE"
MODE_OMBRE = "OMBRE"


# =============================================================================
# 1. Seuils (gelés avant toute lecture de résultats prospectifs)
# =============================================================================
@dataclass(frozen=True)
class SeuilsRouteur:
    """Seuils du routeur, déjà gelés dans le notebook 06_etude_parquet_reglement_autonome."""
    min_paiements: int = 5            # en dessous : historique insuffisant -> modèle
    anciennete_max_jours: int = 365   # dernier paiement plus ancien -> historique périmé -> modèle
    iqr_regulier: float = 7.0         # IQR <= 7 j : régulier -> baseline
    iqr_variable: float = 60.0        # 7 < IQR <= 60 : variable ; au-delà : erratique
    queue_percentile: float = 0.95    # sans historique client : limite de support = P95 global


@dataclass(frozen=True)
class SeuilsPorte:
    """Critères de publication. Toute modification crée une nouvelle version du protocole."""
    # "non_inferiorite" : le modèle ne doit pas dégrader la baseline de plus de `marge` jours
    #                     et doit apporter des intervalles calibrés (valeur ajoutée non ponctuelle).
    # "superiorite"     : les quatre critères historiques (gain >= 2 %, plis, IC95 client, Wilcoxon).
    mode: str = "non_inferiorite"
    marge_non_inferiorite_jours: float = 1.0   # OPEN_DECISION : à faire approuver par la finance
    gain_min_pct: float = 2.0                  # utilisé seulement en mode "superiorite"
    taux_plis_min: float = 0.6
    plis_min: int = 3
    alpha: float = 0.05
    couverture_q25_q75: tuple = (0.35, 0.65)   # nominal 0,50 ; OPEN_DECISION
    min_clotures: int = 3                      # spécification §10.2
    min_reglements_modele: int = 100           # OPEN_DECISION : support minimum du domaine modèle
    maturite_jours: int = 120                  # une clôture n'est évaluée qu'après ce délai
    n_boot: int = 3000
    graine: int = 2026


GOUVERNANCE_REQUISE = (
    "approbation_finance",             # seuils et marge approuvés par la finance
    "semantique_paiements_confirmee",  # règlement complet, avoirs, litiges, radiations
    "quarantaine_resolue",             # groupes de factures en quarantaine tranchés avec preuves
    "seuils_geles_avant_test",         # protocole figé avant lecture des résultats prospectifs
)


# =============================================================================
# 2. Profil client à la clôture et routage
# =============================================================================
def profil_client_au_cutoff(donnees: pd.DataFrame, cutoff: pd.Timestamp,
                            colonne_client: str = "End_Customer"):
    """Profil de règlement par client avec les SEULS paiements connus à la clôture.

    Retourne ``(profil, delais_connus)``. Un paiement postérieur à ``cutoff`` n'est jamais utilisé.
    """
    connus = donnees[
        donnees["Date_Paid"].notna()
        & (donnees["Date_Paid"] <= cutoff)
        & (donnees["Invoice_Date"] <= cutoff)
    ].copy()
    connus["delai"] = (connus["Date_Paid"] - connus["Invoice_Date"]).dt.days
    connus = connus[connus["delai"] >= 0]   # délai négatif = cas d'audit, pas un comportement
    g = connus.groupby(colonne_client)["delai"]
    profil = pd.DataFrame({
        "n_paid": g.size(),
        "q25": g.quantile(0.25),
        "q75": g.quantile(0.75),
        "delai_max": g.max(),
        "dernier_paiement": connus.groupby(colonne_client)["Date_Paid"].max(),
    })
    profil["iqr"] = profil["q75"] - profil["q25"]
    return profil, connus["delai"]


def segmenter(n_paid, iqr, dernier_paiement, cutoff, s: SeuilsRouteur = SeuilsRouteur()) -> pd.Series:
    """Segment de routage déterministe, lisible par la finance, sans aucun score."""
    n_paid = pd.Series(n_paid).fillna(0).reset_index(drop=True)
    iqr = pd.Series(iqr).reset_index(drop=True)
    anciennete = (cutoff - pd.to_datetime(pd.Series(dernier_paiement).reset_index(drop=True))).dt.days
    conditions = [
        n_paid == 0,
        (n_paid < s.min_paiements) | (anciennete > s.anciennete_max_jours),
        iqr <= s.iqr_regulier,
        iqr <= s.iqr_variable,
    ]
    segments = ["sans_historique", "peu_historique", "regulier", "variable"]
    return pd.Series(np.select(conditions, segments, default="erratique"))


def appliquer_routage(factures: pd.DataFrame, profil: pd.DataFrame, cutoff: pd.Timestamp,
                      s: SeuilsRouteur = SeuilsRouteur(), colonne_client: str = "End_Customer") -> pd.DataFrame:
    """Ajoute n_paid, Router_Segment et Router_Role. Un client régulier n'est jamais confié au modèle."""
    out = factures.merge(
        profil[["n_paid", "iqr", "delai_max", "dernier_paiement"]],
        left_on=colonne_client, right_index=True, how="left",
    ).reset_index(drop=True)
    out["n_paid"] = out["n_paid"].fillna(0).astype(int)
    out["Router_Segment"] = segmenter(out["n_paid"], out["iqr"], out["dernier_paiement"], cutoff, s).values
    out["Router_Role"] = np.where(out["Router_Segment"] == "regulier", "baseline", "modele")
    return out


# =============================================================================
# 3. Interface modèle et sortie applicative
# =============================================================================
class ModeleDelai(Protocol):
    """Contrat que doit respecter le modèle (RSF ou autre) pour être branché sur l'application.

    ``predire`` reçoit les factures à prévoir (avec leurs variables point-in-time) et renvoie un
    DataFrame de même longueur avec les colonnes ``Delay_Model``, ``Q25_Model``, ``Q75_Model``
    (NaN autorisé : la ligne retombe alors sur la baseline, avec un statut explicite).
    """
    def predire(self, factures: pd.DataFrame) -> pd.DataFrame: ...


class ModeleAbsent:
    """Valeur par défaut : aucun modèle branché. Tout retombe sur la baseline."""
    def predire(self, factures: pd.DataFrame) -> pd.DataFrame:
        return pd.DataFrame({"Delay_Model": np.nan, "Q25_Model": np.nan, "Q75_Model": np.nan},
                            index=factures.index)


def produire_sortie_application(frame: pd.DataFrame, cutoff: pd.Timestamp, mode: str,
                                seuil_global_jours: float) -> pd.DataFrame:
    """Construit les colonnes de sortie de l'application à partir d'un frame routé.

    Colonnes d'entrée requises : Invoice_ID, End_Customer, Invoice_Date, Invoice_Age_At_Cutoff,
    Delay_Baseline, Router_Role, delai_max ; optionnelles : Q25/Q75_Baseline, Delay_Model, Q25/Q75_Model.

    En mode OMBRE, la valeur affichée est TOUJOURS la baseline ; le modèle n'apparaît que dans les
    colonnes ``shadow_*``. En mode PUBLIE, le routeur décide. L'abstention s'applique dans les deux modes.
    """
    if mode not in (MODE_PUBLIE, MODE_OMBRE):
        raise ValueError(f"mode inconnu : {mode}")
    out = frame.copy()
    for c in ("Delay_Model", "Q25_Model", "Q75_Model", "Q25_Baseline", "Q75_Baseline"):
        if c not in out.columns:
            out[c] = np.nan

    utilise_modele = (mode == MODE_PUBLIE) & (out["Router_Role"] == "modele") & out["Delay_Model"].notna()
    out["pred_Delay_P50"] = np.where(utilise_modele, out["Delay_Model"], out["Delay_Baseline"])
    out["pred_Delay_P25"] = np.where(utilise_modele, out["Q25_Model"], out["Q25_Baseline"])
    out["pred_Delay_P75"] = np.where(utilise_modele, out["Q75_Model"], out["Q75_Baseline"])

    methode = np.where(utilise_modele, "modele_survie", "baseline_mediane_client")
    methode = np.where((mode == MODE_PUBLIE) & (out["Router_Role"] == "modele") & out["Delay_Model"].isna(),
                       "baseline_repli_modele_absent", methode)
    out["pred_method"] = methode

    # Abstention : plus ancien que tout le support observé -> aucune date inventée.
    limite = out["delai_max"].fillna(seuil_global_jours)
    hors_delai = out["Invoice_Age_At_Cutoff"] > limite
    sans_delai = out["pred_Delay_P50"].isna()
    out["pred_status"] = np.select(
        [hors_delai, sans_delai], ["abstention_hors_delai_habituel", "abstention_sans_delai"], default="predit")
    out["pred_reason"] = np.select(
        [hors_delai, sans_delai],
        ["facture plus ancienne que le délai maximal observé : relance manuelle",
         "aucun délai estimable : relance manuelle"],
        default="")
    pas_de_date = out["pred_status"] != "predit"
    for c in ("pred_Delay_P50", "pred_Delay_P25", "pred_Delay_P75"):
        out.loc[pas_de_date, c] = np.nan

    # Convention d'arrondi : jours entiers (np.rint). À consigner dans la configuration du run.
    inv = pd.to_datetime(out["Invoice_Date"])
    out["pred_Date_payment_expected_P50"] = inv + pd.to_timedelta(np.rint(out["pred_Delay_P50"]), unit="D")
    out["pred_Date_payment_expected_P25"] = inv + pd.to_timedelta(np.rint(out["pred_Delay_P25"]), unit="D")
    out["pred_Date_payment_expected_P75"] = inv + pd.to_timedelta(np.rint(out["pred_Delay_P75"]), unit="D")
    out["pred_mode"] = mode
    out["shadow_Delay_P50_model"] = out["Delay_Model"]
    out["shadow_Router_Role"] = out["Router_Role"]

    datees = out["pred_Date_payment_expected_P50"].notna()
    if datees.any() and not (out.loc[datees, "pred_Date_payment_expected_P50"] > cutoff).all():
        raise ValueError("Date prédite non postérieure à la clôture : incohérence à investiguer, pas à corriger.")
    return out


# =============================================================================
# 4. Registre prospectif : clôtures gelées, immuables, vérifiables
# =============================================================================
def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for bloc in iter(lambda: f.read(1 << 20), b""):
            h.update(bloc)
    return h.hexdigest()


COLONNES_REGISTRE = ["Invoice_ID", "End_Customer", "Invoice_Date", "Router_Segment", "Router_Role",
                     "Delay_Baseline", "Q25_Baseline", "Q75_Baseline",
                     "Delay_Model", "Q25_Model", "Q75_Model"]


def enregistrer_cloture(registry_dir, cloture: str, frame: pd.DataFrame, meta: Optional[dict] = None) -> Path:
    """Gèle les prédictions d'une clôture (baseline ET modèle, même en mode OMBRE).

    Refuse d'écraser une clôture existante : la prédiction initiale ne change jamais (spécification §15.2).
    """
    manquantes = [c for c in COLONNES_REGISTRE if c not in frame.columns]
    if manquantes:
        raise KeyError(f"Colonnes manquantes pour le registre : {manquantes}")
    dossier = Path(registry_dir) / f"cloture_{cloture}"
    if dossier.exists():
        raise FileExistsError(f"La clôture {cloture} est déjà gelée : {dossier}")
    dossier.mkdir(parents=True)
    fichier = dossier / "predictions.csv"
    frame[COLONNES_REGISTRE].to_csv(fichier, index=False)
    manifeste = {
        "cloture": cloture,
        "gele_le": datetime.now(timezone.utc).isoformat(),
        "lignes": int(len(frame)),
        "sha256": _sha256(fichier),
        "protocole": VERSION_PROTOCOLE,
        "meta": meta or {},
    }
    (dossier / "manifest.json").write_text(json.dumps(manifeste, ensure_ascii=False, indent=2), encoding="utf-8")
    return dossier


def lire_cloture(registry_dir, cloture: str) -> pd.DataFrame:
    """Relit une clôture gelée après vérification de son empreinte (détecte toute modification)."""
    dossier = Path(registry_dir) / f"cloture_{cloture}"
    manifeste = json.loads((dossier / "manifest.json").read_text(encoding="utf-8"))
    if _sha256(dossier / "predictions.csv") != manifeste["sha256"]:
        raise ValueError(f"Clôture {cloture} altérée : l'empreinte ne correspond plus.")
    return pd.read_csv(dossier / "predictions.csv", parse_dates=["Invoice_Date"])


def lister_clotures(registry_dir) -> list:
    base = Path(registry_dir)
    if not base.exists():
        return []
    return sorted(p.name.replace("cloture_", "") for p in base.glob("cloture_*") if (p / "manifest.json").exists())


def construire_table_prospective(registry_dir, observe: pd.DataFrame, date_observation: pd.Timestamp,
                                 s: SeuilsPorte = SeuilsPorte()) -> pd.DataFrame:
    """Rapproche les prédictions gelées des règlements observés (sans biais de mémoire).

    ``observe`` : colonnes Invoice_ID et Date_Paid (statut réel à ``date_observation``).
    Seules sont évaluées les clôtures âgées d'au moins ``maturite_jours`` (la plupart des règlements sont
    alors connus) ; les factures encore impayées sont comptées dans ``couverture_observation``, jamais
    effacées. Si Delay_Model est absent, l'erreur du modèle est celle de la baseline (aucun gain fictif).
    """
    obs = observe[["Invoice_ID", "Date_Paid"]].copy()
    obs["Date_Paid"] = pd.to_datetime(obs["Date_Paid"], errors="coerce")
    morceaux = []
    for cloture in lister_clotures(registry_dir):
        fin_cloture = pd.Period(cloture, freq="M").end_time.normalize()
        if (date_observation - fin_cloture).days < s.maturite_jours:
            continue                                   # clôture trop récente : horizon non mûr
        pred = lire_cloture(registry_dir, cloture).merge(obs, on="Invoice_ID", how="left")
        total = len(pred)
        paye = pred[pred["Date_Paid"].notna() & (pred["Date_Paid"] <= date_observation)].copy()
        paye["delai_obs"] = (paye["Date_Paid"] - paye["Invoice_Date"]).dt.days
        paye = paye[paye["delai_obs"] >= 0]
        delai_modele = paye["Delay_Model"].fillna(paye["Delay_Baseline"])
        q25m = paye["Q25_Model"].fillna(paye["Q25_Baseline"])
        q75m = paye["Q75_Model"].fillna(paye["Q75_Baseline"])
        paye["err_base"] = (paye["Delay_Baseline"] - paye["delai_obs"]).abs()
        paye["err_modele"] = (delai_modele - paye["delai_obs"]).abs()
        paye["couv_modele"] = ((paye["delai_obs"] >= q25m) & (paye["delai_obs"] <= q75m)).astype(float)
        paye["couv_modele"] = paye["couv_modele"].where(q25m.notna() & q75m.notna())
        paye["role"] = paye["Router_Role"]
        paye["Fold"] = cloture
        paye["couverture_observation"] = len(paye) / total if total else np.nan
        morceaux.append(paye[["Invoice_ID", "End_Customer", "Fold", "role", "err_base", "err_modele",
                              "couv_modele", "couverture_observation"]])
    if not morceaux:
        return pd.DataFrame(columns=["Invoice_ID", "End_Customer", "Fold", "role", "err_base",
                                     "err_modele", "couv_modele", "couverture_observation"])
    return pd.concat(morceaux, ignore_index=True).dropna(subset=["err_base", "err_modele"])


# =============================================================================
# 5. Évaluation par domaine et porte de publication
# =============================================================================
def evaluer_domaine(x: pd.DataFrame, s: SeuilsPorte = SeuilsPorte()) -> dict:
    """Gain du modèle contre la baseline sur un sous-ensemble (mêmes lignes, mêmes erreurs).

    IC95 par bootstrap de CLIENTS (les factures d'un client ne sont pas indépendantes).
    """
    if len(x) == 0:
        return {"n": 0}
    mae_b, mae_m = float(x["err_base"].mean()), float(x["err_modele"].mean())
    par_client = x.groupby("End_Customer").agg(b=("err_base", "sum"), m=("err_modele", "sum"),
                                                n=("err_base", "size"))
    rng = np.random.default_rng(s.graine)
    gains = np.empty(s.n_boot)
    for i in range(s.n_boot):
        y = par_client.loc[rng.choice(par_client.index, len(par_client))]
        gains[i] = (y["b"].sum() - y["m"].sum()) / y["n"].sum()
    ic_bas, ic_haut = np.percentile(gains, [2.5, 97.5])
    par_pli = x.groupby("Fold").agg(b=("err_base", "mean"), m=("err_modele", "mean"))
    diff_client = (par_client["b"] - par_client["m"]) / par_client["n"]
    try:
        p_wil = float(stats.wilcoxon(diff_client).pvalue) if (diff_client != 0).any() else 1.0
    except ValueError:
        p_wil = float("nan")
    couv = float(x["couv_modele"].mean()) if "couv_modele" in x.columns and x["couv_modele"].notna().any() else np.nan
    return {
        "n": int(len(x)), "clients": int(len(par_client)), "plis": int(len(par_pli)),
        "mae_baseline": round(mae_b, 3), "mae_modele": round(mae_m, 3),
        "gain_pct": round(100 * (mae_b - mae_m) / mae_b, 3), "gain_jours": round(mae_b - mae_m, 3),
        "ic95_bas": round(float(ic_bas), 3), "ic95_haut": round(float(ic_haut), 3),
        "taux_plis_gagnes": round(float((par_pli["m"] < par_pli["b"]).mean()), 3),
        "taux_plis_non_degrades": round(float((par_pli["m"] - par_pli["b"] <= s.marge_non_inferiorite_jours).mean()), 3),
        "wilcoxon_p": round(p_wil, 4), "couverture_q25_q75": None if np.isnan(couv) else round(couv, 3),
    }


def criteres_domaine_modele(r: dict, s: SeuilsPorte = SeuilsPorte()) -> dict:
    """Critères non compensables du domaine du modèle (selon ``s.mode``)."""
    if r.get("n", 0) == 0:
        return {"donnees_presentes": False}
    if s.mode == "superiorite":
        return {
            "a_gain>=%.0f%%" % s.gain_min_pct: r["gain_pct"] >= s.gain_min_pct,
            "b_plis_gagnes": r["plis"] >= s.plis_min and r["taux_plis_gagnes"] >= s.taux_plis_min,
            "c_IC95_client_exclut_0": r["ic95_bas"] > 0,
            "d_wilcoxon": r["wilcoxon_p"] < s.alpha,
        }
    if s.mode == "non_inferiorite":
        cmin, cmax = s.couverture_q25_q75
        couv = r.get("couverture_q25_q75")
        return {
            "a_perte_max_<_%.1fj" % s.marge_non_inferiorite_jours: r["ic95_bas"] > -s.marge_non_inferiorite_jours,
            "b_plis_non_degrades": r["plis"] >= s.plis_min and r["taux_plis_non_degrades"] >= s.taux_plis_min,
            "c_intervalles_calibres": couv is not None and cmin <= couv <= cmax,
        }
    raise ValueError(f"mode de porte inconnu : {s.mode}")


def evaluer_porte(prospective: pd.DataFrame, gouvernance: dict, couverture_forecast_ok: bool,
                  disponibilite_ok: bool, retrospective: Optional[pd.DataFrame] = None,
                  s: SeuilsPorte = SeuilsPorte()) -> dict:
    """Décision de publication. Seule la table PROSPECTIVE peut ouvrir la porte.

    ``retrospective`` est rapportée à titre d'information (jamais décisive : fichier déjà exploré).
    """
    raisons = []
    if not couverture_forecast_ok:
        raisons.append("aucun événement Forecast dans la population prédite (cible de la spécification non couverte)")
    if not disponibilite_ok:
        raisons.append("disponibilité historique des variables non prouvée")
    manquants = [k for k in GOUVERNANCE_REQUISE if not gouvernance.get(k, False)]
    if manquants:
        raisons.append("validations humaines manquantes : " + ", ".join(manquants))

    n_clotures = int(prospective["Fold"].nunique()) if len(prospective) else 0
    dom = prospective[prospective["role"] == "modele"] if len(prospective) else prospective
    if n_clotures < s.min_clotures:
        raisons.append(f"clôtures prospectives mûres insuffisantes : {n_clotures} / {s.min_clotures}")
    if len(dom) < s.min_reglements_modele:
        raisons.append(f"support insuffisant dans le domaine du modèle : {len(dom)} / {s.min_reglements_modele} règlements")

    res_modele = evaluer_domaine(dom, s) if len(dom) else {"n": 0}
    criteres = criteres_domaine_modele(res_modele, s)
    echecs = [k for k, ok in criteres.items() if not ok]
    if echecs:
        raisons.append("domaine du modèle : critères non satisfaits " + str(echecs))

    # Le système routé complet ne doit jamais dégrader la baseline (la baseline sert les réguliers).
    res_route = {}
    if len(prospective):
        route = prospective.copy()
        route["err_modele"] = np.where(route["role"] == "baseline", route["err_base"], route["err_modele"])
        res_route = evaluer_domaine(route, s)
        if res_route.get("ic95_bas", 0) <= -s.marge_non_inferiorite_jours:
            raisons.append("le système routé dégrade la baseline au-delà de la marge")

    return {
        "autorise": len(raisons) == 0,
        "mode_publication": MODE_PUBLIE if len(raisons) == 0 else MODE_OMBRE,
        "raisons_blocage": raisons,
        "protocole": VERSION_PROTOCOLE,
        "seuils_porte": asdict(s),
        "clotures_evaluees": n_clotures,
        "domaine_modele": res_modele,
        "criteres_domaine_modele": {k: bool(v) for k, v in criteres.items()},
        "systeme_route": res_route,
        "retrospective_info": evaluer_domaine(retrospective, s) if retrospective is not None and len(retrospective) else None,
        "gouvernance": {k: bool(gouvernance.get(k, False)) for k in GOUVERNANCE_REQUISE},
        "verifie_le": datetime.now(timezone.utc).isoformat(),
    }


def ecrire_porte(chemin, decision: dict) -> Path:
    chemin = Path(chemin)
    chemin.parent.mkdir(parents=True, exist_ok=True)
    chemin.write_text(json.dumps(decision, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    return chemin


def lire_mode_application(chemin_porte, validite_jours: int = 45) -> str:
    """Mode utilisé par l'application. Par sécurité : OMBRE si le fichier est absent, périmé ou d'une autre version."""
    chemin = Path(chemin_porte)
    if not chemin.exists():
        return MODE_OMBRE
    try:
        d = json.loads(chemin.read_text(encoding="utf-8"))
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(d["verifie_le"])).days
    except (ValueError, KeyError, json.JSONDecodeError):
        return MODE_OMBRE
    if d.get("protocole") != VERSION_PROTOCOLE or age > validite_jours:
        return MODE_OMBRE
    return MODE_PUBLIE if d.get("autorise") is True else MODE_OMBRE


# =============================================================================
# 6. Ligne de commande : recalcul mensuel de la porte
# =============================================================================
def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Recalcule la porte de publication à partir du registre prospectif.")
    p.add_argument("--registry", required=True, help="dossier du registre des clôtures gelées")
    p.add_argument("--observed", required=True, help="fichier parquet/csv avec Invoice_ID et Date_Paid à jour")
    p.add_argument("--date", required=True, help="date d'observation AAAA-MM-JJ")
    p.add_argument("--governance", required=True, help="governance.json (validations humaines)")
    p.add_argument("--out", required=True, help="fichier de sortie publication_gate.json")
    p.add_argument("--forecast-ok", action="store_true", help="des événements Forecast sont couverts")
    p.add_argument("--availability-ok", action="store_true", help="disponibilité historique prouvée")
    a = p.parse_args(argv)
    chemin = Path(a.observed)
    observe = pd.read_parquet(chemin) if chemin.suffix == ".parquet" else pd.read_csv(chemin)
    gouv = json.loads(Path(a.governance).read_text(encoding="utf-8"))
    table = construire_table_prospective(a.registry, observe, pd.Timestamp(a.date))
    decision = evaluer_porte(table, gouv, a.forecast_ok, a.availability_ok)
    ecrire_porte(a.out, decision)
    print(json.dumps({k: decision[k] for k in ("autorise", "mode_publication", "raisons_blocage")},
                     ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
