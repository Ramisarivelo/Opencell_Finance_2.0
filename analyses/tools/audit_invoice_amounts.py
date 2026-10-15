# -*- coding: utf-8 -*-
"""Audit des montants de facture (variable ``Amount``).

Le fichier ``Fact_Revenue.xlsx`` est un **panneau** : chaque ligne de facture est
répétée à chaque mois d'observation (colonne ``Period``), les trois fois, une
fois par scénario. Additionner ``Base Amount Ex VAT`` sur toutes les lignes
d'une facture additionne donc la même ligne environ 26 fois.

Ce script mesure l'écart entre les définitions possibles du montant d'une
facture, le compare à une référence indépendante (``MRR/Revenue.xlsx``) et
publie les tables d'audit. Il **ne modifie aucune donnée source**.

Définitions comparées
---------------------
- ``Amount_raw_sum``      : somme de toutes les lignes du panneau (ancienne
  règle, gonflée) ;
- ``Amount_invoice_unique`` : somme des lignes de facture **distinctes** après
  déduplication du panneau (règle candidate) ;
- ``Amount_max_line``     : plus grande ligne de facture ;
- ``Amount_median_line``  : médiane des lignes de facture.

Contrôles de cohérence (mêmes données, indépendants de la règle) :
somme sur **une seule période** du panneau (période la plus fournie) et somme
de ``Revenue MTD`` (reconnaissance de revenu).

Exécution : python -X utf8 tools/audit_invoice_amounts.py [--cache <pickle>]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
RAW = ROOT / "data" / "raw" / "Fact_Revenue.xlsx"
REFERENCE = REPO / "MRR" / "Revenue.xlsx"
OUT = ROOT / "data" / "outputs" / "amount_audit"

# Mêmes paramètres que notebooks/02_preparation.ipynb.
SCENARIO_RETENU = "Base case"
SOURCES_RETENUES = ("Legacy", "Pennylane")
TRANSACTIONS_POPULATION = ("Invoice",)
RAW_ROWS_EXPECTED = 354825
INVOICES_EXPECTED = 2391

TEXT_COLS = [
    "Scenario", "Source", "TransType", "Invoice ID", "Invoice Line ID",
    "End customer", "Billable customer", "Currency", "Project",
    "Revenue category", "Revenue sub-category", "Payment terms",
    "Payment status", "Sales status", "Deal status",
]
AMOUNT_COL = "Base Amount Ex VAT"


def log(msg: str) -> None:
    print(msg, flush=True)


def sha256_file(path: Path, chunk_size: int = 1 << 20) -> str:
    import hashlib

    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_raw(cache: Path | None) -> tuple[pd.DataFrame, str]:
    """Charge le brut (Excel ou cache). Le cache n'accélère que la lecture."""
    if cache is not None and cache.is_file():
        payload = pd.read_pickle(cache)
        source_hash = sha256_file(RAW)
        if isinstance(payload, dict) and payload.get("sha256") == source_hash:
            log(f"Brut (cache) : {cache.name} — sha256 source {source_hash[:16]}…")
            return payload["frame"], source_hash
        log("Cache obsolète (sha256 différent) : lecture du classeur source.")
    if not RAW.is_file():
        raise FileNotFoundError(f"Source introuvable : {RAW}")
    source_hash = sha256_file(RAW)
    t0 = time.time()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        frame = pd.read_excel(RAW, keep_default_na=False)
    log(f"Brut lu en {time.time() - t0:.0f} s — {frame.shape[0]:,} lignes, "
        f"{frame.shape[1]} colonnes — sha256 {source_hash[:16]}…")
    if cache is not None:
        cache.parent.mkdir(parents=True, exist_ok=True)
        pd.to_pickle({"sha256": source_hash, "frame": frame}, cache)
        log(f"Cache écrit : {cache}")
    return frame, source_hash


def clean(series: pd.Series) -> pd.Series:
    return series.astype("string").str.strip()


def select_scope(df: pd.DataFrame) -> dict:
    """Reproduit les filtres de 02_preparation.ipynb et compte les écarts."""
    frame = df.copy()
    for col in TEXT_COLS:
        if col in frame.columns:
            frame[col] = clean(frame[col])

    scen_counts = frame.groupby("Scenario", sort=False).size().to_dict()
    assert list(scen_counts) == ["Base case", "Worst case", "Mid case"], scen_counts
    assert all(v == len(frame) // 3 for v in scen_counts.values()), "scénarios déséquilibrés"

    base = frame[frame["Scenario"].eq(SCENARIO_RETENU)].copy()
    no_id = base[base["Invoice ID"].isna()].copy()
    sources_ok = base[base["Source"].isin(SOURCES_RETENUES)].copy()
    base_src = sources_ok[sources_ok["Invoice ID"].notna()].copy()
    pop_ids = base_src.loc[base_src["TransType"].isin(TRANSACTIONS_POPULATION),
                           "Invoice ID"].unique()
    scope = base_src[base_src["Invoice ID"].isin(pop_ids)].copy()
    invoice_rows = scope[scope["TransType"].isin(TRANSACTIONS_POPULATION)].copy()

    for col in (AMOUNT_COL, "Amount Inc VAT", "Revenue MTD", "Revenue ITD"):
        invoice_rows[col] = pd.to_numeric(invoice_rows[col], errors="coerce")

    stats = {
        "n_raw_rows": int(len(frame)),
        "n_raw_rows_by_scenario": {str(k): int(v) for k, v in scen_counts.items()},
        "n_base_case_rows": int(len(base)),
        "n_scenario_retained_rows": int(len(base)),
        "n_no_invoice_id_rows": int(len(no_id)),
        "n_sources_retained_rows": int(len(sources_ok)),
        "n_sources_retained_with_id_rows": int(len(base_src)),
        "n_scope_rows": int(len(scope)),
        "n_invoice_rows": int(len(invoice_rows)),
        "n_non_invoice_scope_rows": int(len(scope) - len(invoice_rows)),
        "n_invoices_selected": int(len(pop_ids)),
        "n_invalid_amount_rows": int(
            (invoice_rows[AMOUNT_COL].isna()).sum()),
    }
    return {"scope": scope, "invoice_rows": invoice_rows, "no_id": no_id,
            "stats": stats, "frame": frame}


def invoice_amounts(invoice_rows: pd.DataFrame, scope: pd.DataFrame) -> pd.DataFrame:
    """Agrège les définitions de montant par facture + contrôles.

    ``Source_Line_Count`` compte **toutes** les lignes du périmètre (les lignes
    non ``Invoice`` restent traçables, comme dans 02_preparation.ipynb) ;
    les montants n'utilisent que les lignes ``Invoice``.
    """
    rows = []
    scope_counts = scope.groupby("Invoice ID", sort=False).size()
    groups = invoice_rows.groupby("Invoice ID", sort=False)
    for invoice_id, grp in groups:
        amounts = grp[AMOUNT_COL].dropna()
        # Une période du panneau = un instantané complet des lignes de facture.
        by_period = grp.groupby("Period", sort=False)[AMOUNT_COL]
        period_counts = by_period.size().dropna()
        modal_period = period_counts.idxmax() if len(period_counts) else None
        modal_sum = (float(by_period.get_group(modal_period).dropna().sum())
                     if modal_period is not None else np.nan)
        # Identité de ligne : (date de début de période de service, montant).
        service_key = (grp["Period start date"].astype("string").str.strip()
                       + "|" + amounts.reindex(grp.index).astype("string"))
        unique_by_service = amounts[~service_key.reindex(amounts.index).duplicated()]
        n_lines = int(amounts.drop_duplicates().size)
        rows.append({
            "Invoice_ID": invoice_id,
            "Source": grp["Source"].iloc[0],
            "End_Customer": grp["End customer"].iloc[0],
            "Invoice_Date_Raw": grp["Invoice date"].iloc[0],
            "Source_Line_Count": int(scope_counts[invoice_id]),
            "Invoice_Line_Count": int(grp["TransType"].isin(TRANSACTIONS_POPULATION).sum()),
            "Panel_Period_Count": int(grp["Period"].nunique()),
            "Modal_Period": (int(modal_period) if modal_period is not None else None),
            "Modal_Period_Row_Count": int(period_counts.max()) if len(period_counts) else 0,
            "Unique_Invoice_Line_Count": n_lines,
            "Has_Repeated_Invoice_Line_ID": bool(scope_counts[invoice_id] > n_lines),
            "Amount_raw_sum": float(amounts.sum()),
            "Amount_invoice_unique": float(amounts.drop_duplicates().sum()),
            "Amount_invoice_unique_service_key": float(unique_by_service.sum()),
            "Amount_max_line": float(amounts.max()) if len(amounts) else np.nan,
            "Amount_median_line": float(amounts.median()) if len(amounts) else np.nan,
            "Amount_period_check": modal_sum,
            "Amount_revenue_mtd_sum": float(grp["Revenue MTD"].fillna(0).sum()),
            "Amount_negative_lines": int((amounts < 0).sum()),
        })
    out = pd.DataFrame(rows).sort_values("Invoice_ID").reset_index(drop=True)

    # Contrôles de cohérence : la règle retenue doit égaler les deux contrôles.
    cents = 0.005
    out["Amount_Rule_Consistent"] = (
        (out["Amount_invoice_unique"] - out["Amount_period_check"]).abs().le(cents)
        & (out["Amount_invoice_unique"] - out["Amount_invoice_unique_service_key"]).abs().le(cents)
    )
    out["Amount_MTD_Consistent"] = (
        out["Amount_invoice_unique"] - out["Amount_revenue_mtd_sum"]).abs().le(cents)
    return out


def reference_amounts() -> tuple[pd.DataFrame | None, dict]:
    """Agrégats indépendants issus de MRR/Revenue.xlsx (si présent)."""
    if not REFERENCE.is_file():
        return None, {"present": False, "chemin": "MRR/Revenue.xlsx"}
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        legacy = pd.read_excel(REFERENCE, sheet_name="Legacy")
        overdue = pd.read_excel(REFERENCE, sheet_name="Overdue invoices")
    frames = []
    for sheet, frame in (("Legacy", legacy), ("Overdue invoices", overdue)):
        if "Invoice ID" not in frame.columns:
            continue
        frame = frame.copy()
        frame["Invoice ID"] = frame["Invoice ID"].astype("string").str.strip()
        frame["montant"] = pd.to_numeric(frame[AMOUNT_COL], errors="coerce")
        if "TransType" in frame.columns:
            frame = frame[frame["TransType"].eq("Invoice")]
        frame = frame[frame["Invoice ID"].notna() & frame["Invoice ID"].ne("nan")]
        agg = (frame.groupby("Invoice ID", sort=False)
               .agg(**{"Reference_Amount": ("montant", "sum"),
                       "Reference_Line_Count": ("montant", "size")})
               .reset_index().rename(columns={"Invoice ID": "Invoice_ID"}))
        agg["Reference_Source"] = sheet
        frames.append(agg)
    if not frames:
        return None, {"present": True, "chemin": "MRR/Revenue.xlsx", "lignes": 0}
    ref = (pd.concat(frames, ignore_index=True)
           .sort_values("Reference_Source")
           .drop_duplicates("Invoice_ID", keep="first"))
    meta = {"present": True, "chemin": "MRR/Revenue.xlsx",
            "factures_reference": int(len(ref)),
            "lignes_legacy": int(len(legacy)), "lignes_overdue": int(len(overdue))}
    return ref, meta


def definition_table(invoices: pd.DataFrame, ref: pd.DataFrame | None) -> pd.DataFrame:
    """Comparaison chiffrée des définitions de montant."""
    definitions = [
        ("Amount_raw_sum", "Somme de toutes les lignes du panneau (ancienne règle)"),
        ("Amount_invoice_unique", "Somme des lignes de facture distinctes (candidat)"),
        ("Amount_max_line", "Plus grande ligne de facture"),
        ("Amount_median_line", "Médiane des lignes de facture"),
    ]
    ref_map = None
    if ref is not None:
        ref_map = ref.set_index("Invoice_ID")["Reference_Amount"]
    rows = []
    base = invoices["Amount_invoice_unique"]
    for column, label in definitions:
        values = invoices[column]
        row = {
            "Definition": column,
            "Libelle": label,
            "Total": float(values.sum()),
            "Mediane": float(values.median()),
            "Moyenne": float(values.mean()),
            "Min": float(values.min()),
            "Max": float(values.max()),
            "Factures_negatives": int((values < 0).sum()),
            "Factures_nulles": int((values == 0).sum()),
            "Rapport_total_sur_candidat": float(values.sum() / base.sum()),
        }
        if ref_map is not None:
            joined = invoices.set_index("Invoice_ID")[column].to_frame("valeur").join(
                ref_map.rename("reference"), how="inner")
            ecart = (joined["valeur"] - joined["reference"]).abs()
            row["Factures_vs_reference"] = int(len(joined))
            row["Accords_reference"] = int(ecart.le(0.005).sum())
            row["Taux_accord_reference_%"] = round(
                100.0 * float(ecart.le(0.005).mean()), 2)
            row["Ecart_absolu_moyen"] = float(ecart.mean())
        rows.append(row)
    return pd.DataFrame(rows)


def excluded_rows_summary(scope_stats: dict) -> pd.DataFrame:
    rows = [
        ("Lignes du classeur brut", scope_stats["n_raw_rows"], None),
        ("Écartées — scénario ≠ « Base case » (réplication ×3)",
         scope_stats["n_raw_rows"] - scope_stats["n_base_case_rows"], None),
        ("Scénario retenu", scope_stats["n_base_case_rows"], None),
        ("Écartées — ligne sans « Invoice ID »", scope_stats["n_no_invoice_id_rows"], None),
        ("Écartées — source hors (Legacy, Pennylane)",
         scope_stats["n_base_case_rows"] - scope_stats["n_no_invoice_id_rows"]
         - scope_stats["n_sources_retained_with_id_rows"], None),
        ("Sources retenues avec identifiant",
         scope_stats["n_sources_retained_with_id_rows"], None),
        ("Lignes du périmètre (factures avec ≥ 1 ligne Invoice)",
         scope_stats["n_scope_rows"], None),
        ("Écartées — périmètre, « TransType » ≠ Invoice (dates / audit)",
         scope_stats["n_non_invoice_scope_rows"], None),
        ("Lignes « Invoice » agrégées", scope_stats["n_invoice_rows"], None),
    ]
    return pd.DataFrame(rows, columns=["Étape", "Lignes", "Factures"])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=None,
                        help="cache pickle du brut (lecture seule, sha256 vérifié)")
    parser.add_argument("--out", type=Path, default=OUT,
                        help="dossier des sorties d'audit")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    frame, source_hash = load_raw(args.cache)
    assert len(frame) == RAW_ROWS_EXPECTED, f"effectif brut modifié : {len(frame)}"

    selected = select_scope(frame)
    stats = selected["stats"]
    assert stats["n_invoices_selected"] == INVOICES_EXPECTED, stats
    assert stats["n_scope_rows"] == 71495, stats

    invoices = invoice_amounts(selected["invoice_rows"], selected["scope"])
    assert invoices["Invoice_ID"].is_unique
    assert len(invoices) == INVOICES_EXPECTED
    assert int(invoices["Source_Line_Count"].sum()) == stats["n_scope_rows"]

    ref, ref_meta = reference_amounts()
    if ref is not None:
        invoices = invoices.merge(ref, on="Invoice_ID", how="left")
        invoices["Reference_Ecart"] = (
            invoices["Amount_invoice_unique"] - invoices["Reference_Amount"])
    comparisons = definition_table(invoices, ref)

    discrep = pd.DataFrame()
    if ref is not None:
        discrep = invoices[invoices["Reference_Amount"].notna()
                           & invoices["Reference_Ecart"].abs().gt(0.005)].copy()

    args.out.mkdir(parents=True, exist_ok=True)
    invoices.to_parquet(args.out / "invoice_amount_audit.parquet", index=False)
    invoices.to_csv(args.out / "invoice_amount_audit.csv", index=False)
    comparisons.to_csv(args.out / "amount_definition_comparison.csv", index=False)
    excluded_rows_summary(stats).to_csv(
        args.out / "excluded_rows_summary.csv", index=False)
    if len(discrep):
        discrep.to_csv(args.out / "amount_reference_discrepancies.csv", index=False)

    summary = {
        "source": {"chemin": "data/raw/Fact_Revenue.xlsx", "sha256": source_hash,
                   "lignes": int(len(frame))},
        "parametres": {"scenario": SCENARIO_RETENU,
                       "sources": list(SOURCES_RETENUES),
                       "transactions": list(TRANSACTIONS_POPULATION)},
        "perimetre": stats,
        "reference": ref_meta,
        "regle_retenue": ("Amount = somme des Base Amount Ex VAT des lignes de facture "
                          "distinctes après déduplication du panneau (une ligne = "
                          "un poste de facture, répété par mois d'observation)"),
        "controles": {
            "factures": int(len(invoices)),
            "regle_coherente_avec_periode": int(invoices["Amount_Rule_Consistent"].sum()),
            "regle_coherente_avec_revenue_mtd": int(invoices["Amount_MTD_Consistent"].sum()),
            "factures_lignes_repetees": int(invoices["Has_Repeated_Invoice_Line_ID"].sum()),
            "factures_multilignes": int((invoices["Unique_Invoice_Line_Count"] > 1).sum()),
            "factures_avec_montant_negatif": int(
                (invoices["Amount_invoice_unique"] < 0).sum()),
            "factures_avec_lignes_negatives": int(
                (invoices["Amount_negative_lines"] > 0).sum()),
            "inflation_moyenne_raw_sur_unique": round(float(
                invoices["Amount_raw_sum"].sum() / invoices["Amount_invoice_unique"].sum()), 2),
            "inflation_mediane_raw_sur_unique": round(float(
                (invoices["Amount_raw_sum"] / invoices["Amount_invoice_unique"]).median()), 2),
        },
        "comparaison_definitions": json.loads(comparisons.to_json(orient="records",
                                                                  force_ascii=False)),
    }
    if ref is not None:
        mask_ref = (invoices["Reference_Amount"].notna()
                    & invoices["Reference_Ecart"].abs().le(0.005))
        summary["controles"]["factures_vs_reference"] = int(
            invoices["Reference_Amount"].notna().sum())
        summary["controles"]["accords_reference"] = int(mask_ref.sum())
        summary["controles"]["ecarts_reference"] = int(len(discrep))
    (args.out / "amount_audit_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    log("\n=== Comparaison des définitions de montant ===")
    log(comparisons.to_string(index=False))
    log("\n=== Contrôles de cohérence ===")
    for key, value in summary["controles"].items():
        log(f"  {key:45s} {value}")
    if ref is not None:
        log("\n=== Écarts avec MRR/Revenue.xlsx ===")
        cols = ["Invoice_ID", "Source_Line_Count", "Unique_Invoice_Line_Count",
                "Amount_invoice_unique", "Reference_Amount", "Reference_Line_Count",
                "Reference_Ecart"]
        log(discrep[cols].to_string(index=False) if len(discrep) else "  aucun")
    log(f"\nSorties écrites dans {args.out.relative_to(ROOT).as_posix()}/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
