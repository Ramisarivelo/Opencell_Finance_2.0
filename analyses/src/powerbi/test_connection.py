"""
Test minimal de connexion Power BI
et de lecture de Fact_Revenue.
"""

import os
import sys

from pathlib import Path

import pandas as pd
from dotenv import load_dotenv


# ============================================================
# RACINE DU PROJET
# ============================================================

PROJECT_DIR = Path(__file__).resolve().parents[3]

load_dotenv(PROJECT_DIR / ".env")


# ============================================================
# IMPORT CLIENT
# ============================================================

sys.path.insert(
    0,
    str(PROJECT_DIR / "src" / "powerbi")
)

from powerbi_client import PowerBIClient


# ============================================================
# CONFIGURATION
# ============================================================

WORKSPACE_ID = os.getenv(
    "POWERBI_WORKSPACE_ID"
)

DATASET_ID = os.getenv(
    "POWERBI_DATASET_ID"
)


# ============================================================
# VALIDATION
# ============================================================

if not WORKSPACE_ID:
    raise ValueError(
        "POWERBI_WORKSPACE_ID absent du .env"
    )

DATASET_ID = (os.getenv("POWERBI_DATASET_ID") or "").strip()


def discover_dataset_id(client, workspace_id):
    payload = client.get(f"/groups/{workspace_id}/datasets")
    datasets = payload.get("value") or []
    probe_query = "EVALUATE TOPN(1, 'Fact_Revenue')"
    for dataset in datasets:
        candidate = dataset.get("id")
        if not candidate:
            continue
        try:
            result = client.execute_query(
                dataset_id=candidate,
                query=probe_query,
                workspace_id=workspace_id,
            )
        except RuntimeError:
            continue
        results = result.get("results") or []
        tables = results[0].get("tables") if results and not results[0].get("error") else None
        if tables and not tables[0].get("error") and isinstance(tables[0].get("rows"), list):
            print(f"Jeu de données découvert : {dataset.get('name')} ({candidate})")
            return candidate
    raise RuntimeError(
        "Aucun jeu de données du workspace ne contient la table Fact_Revenue."
    )


# ============================================================
# REQUETE DE TEST
# ============================================================

QUERY = """
EVALUATE

SELECTCOLUMNS(
    TOPN(
        10,
        'Fact_Revenue'
    ),

    "Invoice_ID",
    'Fact_Revenue'[Invoice ID],

    "Customer",
    'Fact_Revenue'[End customer],

    "Invoice_Date",
    'Fact_Revenue'[Invoice date],

    "Date_Paid",
    'Fact_Revenue'[Date paid],

    "Due_Date",
    'Fact_Revenue'[Due date]
)
"""


# ============================================================
# EXECUTION
# ============================================================

def main():

    print("=" * 70)
    print("TEST FACT_REVENUE POWER BI")
    print("=" * 70)

    client = PowerBIClient()

    print("Authentification : OK")

    dataset_id = DATASET_ID
    if not dataset_id:
        print("POWERBI_DATASET_ID absent : découverte automatique...")
        dataset_id = discover_dataset_id(client, WORKSPACE_ID)
    else:
        print(f"Jeu de données configuré : {dataset_id}")

    print("Exécution de la requête...")

    result = client.execute_query(
        dataset_id=dataset_id,
        query=QUERY,
        workspace_id=WORKSPACE_ID,
    )

    print("Requête : OK")

    # --------------------------------------------------------
    # Extraction des lignes
    # --------------------------------------------------------

    tables = (
        result
        .get("results", [{}])[0]
        .get("tables", [])
    )

    if not tables:
        raise RuntimeError(
            "Aucune table retournée par Power BI."
        )

    rows = tables[0].get("rows", [])

    if not rows:
        print("Aucune ligne retournée.")
        return

    df = pd.DataFrame(rows)

    print()
    print("Nombre de lignes :", len(df))
    print()

    print("Colonnes :")

    for column in df.columns:
        print(" -", column)

    print()
    print(df.head(10).to_string())


# ============================================================
# MAIN
# ============================================================

if __name__ == "__main__":
    main()
