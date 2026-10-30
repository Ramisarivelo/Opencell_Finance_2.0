"""Extraction contrôlée de ``Fact_Revenue`` depuis Power BI.

Usage depuis ``analyses/``::

    python -X utf8 src/powerbi/extraction.py

Le script effectue les contrôles dans l'ordre : token, Workspace, Dataset,
requête DAX. Il affiche une alerte explicite et retourne un code différent de
zéro si une étape échoue. Le secret n'est jamais affiché.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from authentication import get_access_token  # noqa: E402
from powerbi_client import PowerBIClient  # noqa: E402
from config import DATASET_ID as DEFAULT_DATASET_ID  # noqa: E402
from config import WORKSPACE_ID as DEFAULT_WORKSPACE_ID  # noqa: E402
from queries import FACT_REVENUE_QUERY, validate_extracted_columns, parse_execute_queries_rows
from complete_extraction import extract_complete  # noqa: E402

DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "data" / "raw" / "powerbi"
DEFAULT_PARQUET_NAME = "Fact_Revenue.parquet"


def _rows_from_response(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Extrait les lignes du format ``ExecuteQueries`` et normalise les clés."""
    return parse_execute_queries_rows(payload)


def _check_workspace(client: PowerBIClient, workspace_id: str) -> dict[str, Any]:
    """Vérifie la visibilité dans /groups puis l'accès direct au Workspace."""
    listed = client.get("/groups").get("value", [])
    listed_match = next((w for w in listed if w.get("id") == workspace_id), None)
    try:
        direct = client.get(f"/groups/{workspace_id}")
    except Exception as exc:
        if listed_match is None:
            raise RuntimeError(
                f"Workspace {workspace_id} invisible dans /groups et inaccessible directement. "
                "Ajoutez le Service Principal au Workspace et vérifiez les Tenant settings Power BI."
            ) from exc
        direct = listed_match
    return {"listed_count": len(listed), "listed": listed_match is not None, "workspace": direct}


def extract_fact_revenue(
    workspace_id: str = DEFAULT_WORKSPACE_ID,
    dataset_id: str = DEFAULT_DATASET_ID,
    output_dir: Path = DEFAULT_OUTPUT,
) -> tuple[Path, int]:
    """Extrait ``Fact_Revenue`` et retourne ``(fichier, nombre_de_lignes)``."""
    if not workspace_id:
        raise ValueError("WORKSPACE_ID est vide : renseignez le vrai ID du Workspace.")
    if not dataset_id:
        raise ValueError("DATASET_ID est vide : renseignez l'ID du modèle sémantique.")

    # Appel séparé pour confirmer l'authentification avant tout appel métier.
    token = get_access_token()
    if not token:
        raise RuntimeError("Token Power BI vide après authentification.")
    client = PowerBIClient()
    workspace_info = _check_workspace(client, workspace_id)

    datasets = client.get(f"/groups/{workspace_id}/datasets").get("value", [])
    dataset = next((d for d in datasets if d.get("id") == dataset_id), None)
    if dataset is None:
        raise RuntimeError(
            f"Dataset {dataset_id} introuvable dans le Workspace {workspace_id}. "
            f"Datasets visibles : {len(datasets)}."
        )

    rows, manifest = extract_complete(client, workspace_id, dataset_id)
    missing = validate_extracted_columns(rows[0].keys() if rows else set())
    if missing:
        raise RuntimeError(
            "Extraction reçue mais colonnes nécessaires absentes : "
            + ", ".join(missing)
        )
    output_dir.mkdir(parents=True, exist_ok=True)
    frame = pd.DataFrame(rows)
    parquet_path = output_dir / DEFAULT_PARQUET_NAME
    temporary_path = output_dir / "Fact_Revenue.pending.parquet"
    frame.to_parquet(temporary_path, index=False)
    temporary_path.replace(parquet_path)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    json_path = output_dir / f"Fact_Revenue_{stamp}.json"
    json_path.write_text(json.dumps(rows, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    (output_dir / f"Fact_Revenue_{stamp}.manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print("Source count verified:", manifest["rows_received"])
    print("Latest payment in source:", manifest["source_after"].get("PaidMax"))
    return parquet_path, len(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description="Tester et extraire Fact_Revenue depuis Power BI")
    parser.add_argument("--workspace", default=DEFAULT_WORKSPACE_ID)
    parser.add_argument("--dataset", default=DEFAULT_DATASET_ID)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    print("=" * 72)
    print("EXTRACTION POWER BI — Fact_Revenue")
    print("=" * 72)
    try:
        path, count = extract_fact_revenue(args.workspace, args.dataset, args.output_dir)
        print("✅ ALERTE EXTRACTION OK")
        print(f"Workspace : {args.workspace}")
        print(f"Dataset  : {args.dataset}")
        print(f"Lignes extraites : {count}")
        print(f"Fichier Parquet : {path}")
        return 0
    except Exception as exc:
        print("❌ ALERTE EXTRACTION ÉCHOUÉE")
        print(f"Cause : {exc}")
        print("Consultez la cause ci-dessus. Aucun résultat partiel ne doit être utilisé pour la prédiction.")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
