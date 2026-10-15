"""Archive un export Power BI Fact_Revenue immuable et horodate.

Le script ne fait aucun fallback silencieux vers un fichier local : un snapshot
est cree uniquement apres une reponse API valide.
"""
from __future__ import annotations
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from powerbi.powerbi_client import PowerBIClient  # noqa: E402
from powerbi.queries import FACT_REVENUE_QUERY  # noqa: E402


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _rows_to_frame(payload: dict) -> pd.DataFrame:
    results = payload.get("results") or []
    if not results or results[0].get("error"):
        raise RuntimeError(f"Réponse Power BI invalide : {payload}")
    tables = results[0].get("tables") or []
    if not tables or not isinstance(tables[0].get("rows"), list):
        raise RuntimeError("La requête Power BI ne contient aucune ligne exploitable.")
    return pd.DataFrame(tables[0]["rows"])


def archive_snapshot(output_dir: Path) -> Path:
    workspace = (os.getenv("POWERBI_WORKSPACE_ID") or "").strip()
    dataset = (os.getenv("POWERBI_DATASET_ID") or "").strip()
    if not workspace or not dataset:
        raise RuntimeError("POWERBI_WORKSPACE_ID et POWERBI_DATASET_ID sont obligatoires.")
    observed = datetime.now(timezone.utc)
    client = PowerBIClient()
    payload = client.execute_query(dataset_id=dataset, query=FACT_REVENUE_QUERY, workspace_id=workspace)
    frame = _rows_to_frame(payload)
    required = {"Invoice ID", "Invoice date", "End customer"}
    if not required <= set(frame.columns):
        raise RuntimeError("Colonnes Fact_Revenue absentes : " + str(sorted(required - set(frame.columns))))
    folder = output_dir / observed.strftime("%Y%m%dT%H%M%S%fZ")
    folder.mkdir(parents=True, exist_ok=False)
    parquet = folder / "Fact_Revenue.parquet"
    frame.to_parquet(parquet, index=False)
    meta = {
        "observed_at": observed.isoformat(),
        "workspace_id": workspace,
        "dataset_id": dataset,
        "rows": int(len(frame)),
        "columns": list(frame.columns),
        "sha256": _sha256(parquet),
        "source": "Power BI Execute Queries API",
    }
    (folder / "snapshot.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return folder


if __name__ == "__main__":
    from dotenv import load_dotenv
    load_dotenv(ROOT.parent / ".env")
    try:
        path = archive_snapshot(ROOT / "data" / "snapshots")
        print(f"SNAPSHOT_OK {path}")
    except Exception as exc:
        print(f"SNAPSHOT_ERROR {type(exc).__name__}: {exc}")
        raise SystemExit(1)
