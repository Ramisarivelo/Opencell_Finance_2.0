# -*- coding: utf-8 -*-
"""Tests de la règle de montant (``Amount``) du jeu de survie.

Le montant d'une facture est la somme de ses **postes de facture distincts**
(déduplication du panneau mensuel) : le fichier source répète chaque ligne à
chaque mois d'observation (colonne ``Period``), additionner toutes les lignes
multiplie donc le montant d'un facteur médian de 26.

Ce test verifie, sur les artefacts regeneres par ``notebooks/02_preparation.ipynb``
et ``tools/audit_invoice_amounts.py`` :

- ``Amount`` == ``Amount_invoice_unique`` (la regle appliquee) ;
- la regle egale la somme d'un **instantane** du panneau (controle A) ;
- la regle egale la somme de ``Revenue MTD`` (controle B), au plus une exception ;
- ``Amount_raw_sum`` (ancien montant) reste superieur ou egal, sauf factures a
  ligne negative ;
- la reconciliation avec le referentiel ``MRR/Revenue.xlsx`` ;
- la comparaison backtest avant/après des definitions de montant.

Style pytest (fonctions ``test_*`` + ``assert``), executable sans pytest :

    python -X utf8 tests\\test_amount_rule.py          # depuis analyses/
    python -X utf8 analyses\\tests\\test_amount_rule.py  # depuis la racine
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import pandas as pd  # noqa: E402

DATASET = ROOT / "data" / "processed" / "survival_dataset.parquet"
QUALITY = ROOT / "data" / "processed" / "preparation_quality_report.json"
AUDIT = ROOT / "data" / "outputs" / "amount_audit" / "invoice_amount_audit.parquet"
AUDIT_SUMMARY = ROOT / "data" / "outputs" / "amount_audit" / "amount_audit_summary.json"
BACKTEST = ROOT / "data" / "outputs" / "amount_audit" / "amount_backtest_summary.json"
BACKUP = ROOT / "data" / "outputs" / "amount_audit_before"
REFERENCE = ROOT.parent / "MRR" / "Revenue.xlsx"

COLONNES_REGLE = [
    "Amount", "Amount_raw_sum", "Amount_invoice_unique", "Amount_max_line",
    "Amount_median_line", "Source_Line_Count", "Unique_Invoice_Line_Count",
    "Has_Repeated_Invoice_Line_ID",
]


def saut(raison: str) -> None:
    print("SAUT (artefact absent) : {}".format(raison))


def test_montant_egal_a_la_somme_des_lignes_distinctes():
    """La colonne Amount applique la règle retenue, facture par facture."""
    df = pd.read_parquet(DATASET)
    manquantes = [c for c in COLONNES_REGLE if c not in df.columns]
    assert not manquantes, "colonnes de montant absentes : {}".format(manquantes)
    assert df["Invoice_ID"].is_unique
    assert (df["Amount"] == df["Amount_invoice_unique"]).all()
    assert (df["Base_Amount_Ex_VAT"] == df["Amount"]).all()
    # le panneau est comptabilise, jamais utilise comme montant
    regle_ok = (df["Amount_raw_sum"] >= df["Amount"] - 0.005) | df["Has_Negative_Line"]
    assert regle_ok.all()
    assert (df["Unique_Invoice_Line_Count"] <= df["Source_Line_Count"]).all()
    # aucune facture a plusieurs postes n'est reduite a un seul montant
    multilignes = df["Unique_Invoice_Line_Count"] > 1
    assert int(multilignes.sum()) > 0, "aucune facture multiligne : inattendu"


def test_controle_instantane_et_revenue_mtd():
    """Contrôles A (instantané de panneau) et B (reconnaissance) de la règle."""
    if not AUDIT.is_file():
        saut(str(AUDIT.relative_to(ROOT)))
        return
    aud = pd.read_parquet(AUDIT)
    assert len(aud) == 2391, len(aud)
    assert aud["Amount_Rule_Consistent"].all(), \
        "regle != somme dun instantané : {}".format(
            aud.loc[~aud["Amount_Rule_Consistent"], "Invoice_ID"].tolist())
    ecarts = aud.loc[~aud["Amount_MTD_Consistent"], "Invoice_ID"].tolist()
    assert len(ecarts) <= 1, ecarts
    # le défaut de l'ancienne regle : le panneau est superieur d'un facteur ~26 en mediane
    positif = aud["Amount_invoice_unique"] > 0
    ratio = (aud.loc[positif, "Amount_raw_sum"] / aud.loc[positif, "Amount_invoice_unique"])
    assert ratio.median() > 20, ratio.median()
    # la somme du panneau ne peut etre inferieure que pour des factures a ligne negative
    coherent = ((aud["Amount_raw_sum"] >= aud["Amount_invoice_unique"] - 0.005)
                | aud["Amount_negative_lines"].gt(0))
    assert coherent.all()


def test_reconciliation_rapport_qualite():
    """Le rapport de qualité publie la regle, ses controles, sans chemin de poste."""
    if not QUALITY.is_file():
        saut(str(QUALITY.relative_to(ROOT)))
        return
    rapport = json.loads(QUALITY.read_text(encoding="utf-8"))
    montant = rapport.get("amount")
    assert montant, "bloc amount absent de preparation_quality_report.json"
    assert montant["controles_instantane_ok"] == montant["factures_controlees"]
    assert montant["factures_controlees"] == 2391
    assert montant["controles_revenue_mtd_ok"] in (2390, 2391)
    assert montant["total_regles"] < montant["total_ancien_panneau"]
    assert montant["rapport_panneau_sur_regle"] > 20
    source = rapport["source"]
    assert not source.startswith("/") and not source[1:3] == ":\\", source
    assert "\\" not in source, source


def test_reconciliation_avec_le_referentiel_mrr():
    """Accord avec la facturation de reference (MRR/Revenue.xlsx)."""
    if not AUDIT_SUMMARY.is_file() or not REFERENCE.is_file():
        saut("reference MRR ou resume d'audit absent")
        return
    resume = json.loads(AUDIT_SUMMARY.read_text(encoding="utf-8"))
    controles = resume["controles"]
    assert controles["factures_vs_reference"] == 1559
    assert controles["accords_reference"] >= 1540, controles
    taux = 100.0 * controles["accords_reference"] / controles["factures_vs_reference"]
    assert taux >= 99.0, taux
    par_definition = {d["Definition"]: d for d in resume["comparaison_definitions"]}
    retenue = par_definition["Amount_invoice_unique"]
    ancienne = par_definition["Amount_raw_sum"]
    assert retenue["Taux_accord_reference_%"] >= 99.0
    assert ancienne["Taux_accord_reference_%"] < 5.0
    # l'ancienne regle surestime les montants d'un facteur d'ordre 30
    assert abs(retenue["Rapport_total_sur_candidat"] - 1.0) < 1e-9
    assert ancienne["Rapport_total_sur_candidat"] > 25


def test_definitions_alternatives_tracees():
    """Les autres definitions de montant sont produites pour comparaison."""
    df = pd.read_parquet(DATASET)
    alternatives = ["Amount_max_line", "Amount_median_line"]
    for colonne in alternatives:
        assert colonne in df.columns, colonne
        assert df[colonne].notna().all(), colonne
    # factures positives sans ligne negative : mediane <= poste max <= somme des
    # postes <= somme du panneau (les factures a ligne negative sont couvertes par
    # le test des controles)
    positif = df[(df["Amount"] > 0) & ~df["Has_Negative_Line"]]
    assert len(positif) > 1000, len(positif)
    assert (positif["Amount_median_line"] <= positif["Amount_max_line"] + 0.005).all()
    assert (positif["Amount_max_line"] <= positif["Amount"] + 0.005).all()
    assert (positif["Amount"] <= positif["Amount_raw_sum"] + 0.005).all()


def test_backtest_avant_apres():
    """La définition corrigée est comparée à l'état d'avant-correction."""
    if not BACKTEST.is_file():
        saut(str(BACKTEST.relative_to(ROOT)))
        return
    resume = json.loads(BACKTEST.read_text(encoding="utf-8"))
    controle = resume.get("controle_raw_sum_vs_avant") or {}
    assert controle.get("identique_au_tolerant_1e-6") is True, controle
    assert resume["regle_retenue"] == "invoice_unique"
    definitions = resume["par_definition"]
    assert set(definitions) == {"raw_sum", "invoice_unique", "max_line", "median_line"}
    # la baseline de production (sans montant comme entree) est inchangee
    mae_bd = {k: v["mae"]["BD"] for k, v in definitions.items()}
    assert max(mae_bd.values()) - min(mae_bd.values()) < 1e-9, mae_bd
    assert mae_bd["invoice_unique"] <= 22.5, mae_bd
    # le modèle RSF reste dans la tolerance du garde-fou de 09_*
    assert definitions["invoice_unique"]["mae"]["Q50_RSF"] <= 22.5


def test_etat_avant_sauvegarde():
    """L'état d'avant-correction est conservé pour comparaison."""
    attendus = [
        BACKUP / "survival_dataset.parquet",
        BACKUP / "optimisation" / "T2_walkforward_pred.parquet",
        BACKUP / "before_manifest.json",
    ]
    absents = [str(p.relative_to(ROOT)) for p in attendus if not p.is_file()]
    if absents:
        saut("sauvegarde avant absente : {}".format(absents))
        return
    avant = pd.read_parquet(BACKUP / "survival_dataset.parquet")
    apres = pd.read_parquet(DATASET)
    assert len(avant) == len(apres), (len(avant), len(apres))
    assert (avant["Invoice_ID"].to_numpy() == apres["Invoice_ID"].to_numpy()).all()
    # avant : Amount etait la somme du panneau ; apres : la regle dedupliquee
    ecart = float(avant["Amount"].sum() - apres["Amount"].sum())
    assert ecart > 10 * apres["Amount"].sum(), ecart
    assert (apres["Amount_raw_sum"] - avant["Amount"]).abs().max() < 0.01


if __name__ == "__main__":
    tests = [
        (nom, objet)
        for nom, objet in sorted(globals().items())
        if nom.startswith("test_") and callable(objet)
    ]
    echecs = []
    for nom, fonction in tests:
        try:
            fonction()
        except Exception as exc:  # noqa: BLE001
            echecs.append((nom, exc))
            print("ECHEC {} : {}: {}".format(nom, type(exc).__name__, exc))
        else:
            print("ok    {}".format(nom))
    print("\n{} tests, {} echec(s)".format(len(tests), len(echecs)))
    if echecs:
        sys.exit(1)
