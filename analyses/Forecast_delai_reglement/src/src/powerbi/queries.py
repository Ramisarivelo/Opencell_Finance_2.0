"""
Requêtes DAX du projet Opencell.
"""

FACT_REVENUE_TABLE = "Fact_Revenue"


FACT_REVENUE_COLUMNS = [

    # Identification
    "Invoice ID",
    "Invoice Line ID",
    "TransType",
    "Key",

    # Client
    "End customer",
    "Billable customer",

    # Dates
    "Invoice date",
    "Date paid",
    "Due date",
    "Accrual date",
    "Period start date",
    "Period end date",

    # Paiement
    "Payment status",
    "Payment terms",
    "Days Past Due",
    "Duration",
    "Date payment expected",

    # Montants
    "Base Amount Ex VAT",
    "Amount VAT",
    "Amount Inc VAT",
    "Accrued excl VAT",
    "AccruedRev incl VAT",
    "BillingVAT",
    "Collections",

    # Revenus
    "Revenue category",
    "Revenue sub-category",
    "Revenue ITD",
    "Revenue MTD",

    # Contexte
    "Project",
    "Long code",
    "Short code",
    "MRR",
    "Deal status",
    "Sales status",
    "Scenario",

    # Contrat / période
    "Period",
    "Deferred subscription",

    # Autres
    "Currency",
    "Note",
    "Source",
]


def build_fact_revenue_query() -> str:
    """
    Construit une requête DAX SELECTCOLUMNS.
    """

    expressions = []

    for column in FACT_REVENUE_COLUMNS:

        expressions.append(
            f'"{column}", '
            f"'{FACT_REVENUE_TABLE}'[{column}]"
        )

    query = f"""
EVALUATE

SELECTCOLUMNS(
    '{FACT_REVENUE_TABLE}',
    {", ".join(expressions)}
)
"""

    return query.strip()


FACT_REVENUE_QUERY = build_fact_revenue_query()

# Colonnes minimales nécessaires à la préparation et à la prédiction.
# Les colonnes calculées (Amount, Payment_Terms_Days, Event, Duration,
# Data_Cutoff_Date) sont produites après extraction et ne sont pas demandées
# comme champs physiques Power BI.
PREDICTION_REQUIRED_COLUMNS = {
    "Invoice ID", "End customer", "Invoice date", "Date paid", "Due date",
    "Payment terms", "Base Amount Ex VAT", "Revenue category",
    "Revenue sub-category", "Project", "Currency", "Billable customer",
    "Source", "Sales status", "Deal status",
}
AUDIT_REQUIRED_COLUMNS = {
    "Invoice Line ID", "TransType", "Period", "Revenue MTD", "Payment status",
}


def validate_extracted_columns(columns, *, require_audit=True):
    """Retourne les colonnes manquantes avant d'envoyer les données au pipeline."""
    present = {str(c) for c in columns}
    required = set(PREDICTION_REQUIRED_COLUMNS)
    if require_audit:
        required |= AUDIT_REQUIRED_COLUMNS
    return sorted(required - present)


def parse_execute_queries_rows(payload):
    """Lit la réponse JSON ExecuteQueries et normalise les noms ``Table[col]``."""
    def check_errors(node):
        if isinstance(node, dict):
            if node.get("error") or node.get("errors"):
                raise RuntimeError("Partial or failed ExecuteQueries response: " + str(node.get("error") or node.get("errors")))
            for value in node.values(): check_errors(value)
        elif isinstance(node, list):
            for value in node: check_errors(value)
    check_errors(payload)
    try:
        rows = payload["results"][0]["tables"][0].get("rows", [])
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("Réponse ExecuteQueries sans table de résultats.") from exc
    return [
        {str(k).split("[", 1)[-1].rstrip("]"): v for k, v in row.items()}
        for row in rows
    ]


def execute_fact_revenue(client, workspace_id, dataset_id):
    """Exécute la requête complète et affiche un résultat exploitable."""
    payload = client.execute_query(
        dataset_id=dataset_id,
        query=FACT_REVENUE_QUERY,
        workspace_id=workspace_id,
    )
    rows = parse_execute_queries_rows(payload)
    columns = set(rows[0]) if rows else set()
    missing = validate_extracted_columns(columns)
    if missing:
        raise RuntimeError(
            "Extraction reçue mais contrat de colonnes incomplet. "
            "Colonnes manquantes : " + ", ".join(missing)
        )
    print("✅ EXTRACTION Fact_Revenue : OK")
    print(f"Lignes reçues : {len(rows)}")
    print(f"Colonnes reçues : {len(columns)}")
    print("Colonnes nécessaires à la prédiction : OK")
    return rows


if __name__ == "__main__":
    # Même extraction que extraction.py ; sortie canonique Parquet.
    try:
        from extraction import extract_fact_revenue
        from config import DATASET_ID, WORKSPACE_ID
        path, count = extract_fact_revenue(WORKSPACE_ID, DATASET_ID)
        print("✅ EXTRACTION Fact_Revenue : OK")
        print(f"Lignes reçues : {count}")
        print(f"Fichier Parquet : {path}")
        print("Colonnes nécessaires à la prédiction : OK")
    except Exception as error:
        print("❌ EXTRACTION Fact_Revenue : ÉCHEC")
        print(f"Cause : {error}")
        raise SystemExit(1)
