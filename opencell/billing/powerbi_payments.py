"""Read-only Power BI payment aggregates; per-user, model-scoped offline cache.
No secrets or invoice-level data are saved in the cache.
"""
import hashlib
import json
import os
from pathlib import Path
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from uuid import UUID, uuid4

import msal
import requests
from dotenv import dotenv_values

# Workspace « Opencell » (workspace identity).
DEFAULT_WORKSPACE_ID = "b5a8a660-6695-4cb1-a99b-45c829ed8541"

# Match the previous payment-history policy: positive calendar-day delays only.
# Weighting is by Fact_Revenue row (not by distinct invoice).
QUERY = """
EVALUATE
VAR PaidRows = FILTER('Fact_Revenue',
    NOT ISBLANK('Fact_Revenue'[Invoice date]) &&
    NOT ISBLANK('Fact_Revenue'[Date paid]) &&
    'Fact_Revenue'[Date paid] <= TODAY() &&
    'Fact_Revenue'[Date paid] > 'Fact_Revenue'[Invoice date])
RETURN
GROUPBY(
    SELECTCOLUMNS(PaidRows,
        "Customer", 'Fact_Revenue'[End customer],
        "Delay", DATEDIFF('Fact_Revenue'[Invoice date], 'Fact_Revenue'[Date paid], DAY)),
    [Customer],
    "Count", COUNTX(CURRENTGROUP(), [Delay]),
    "TotalDays", SUMX(CURRENTGROUP(), [Delay]))
"""


def configuration():
    path = Path(os.environ.get("OPENCELL_CONFIG_FILE", str(Path(__file__).resolve().parents[2] / ".env")))
    raw = dict(dotenv_values(path)) if path.is_file() else {}
    # Accept conventional ``KEY = value`` files without retaining whitespace
    # in the variable names.
    values = {str(k).strip(): v for k, v in raw.items()}
    for key in ("TENANT_ID", "CLIENT_ID", "CLIENT_SECRET", "POWERBI_WORKSPACE_ID", "POWERBI_DATASET_ID"):
        if os.environ.get(key):
            values[key] = os.environ[key]
    # Existing project IDs, configurable independently on every workstation.
    values.setdefault("POWERBI_WORKSPACE_ID", DEFAULT_WORKSPACE_ID)
    values["POWERBI_WORKSPACE_ID"] = str(values.get("POWERBI_WORKSPACE_ID") or "").strip()
    values["POWERBI_DATASET_ID"] = str(values.get("POWERBI_DATASET_ID") or "").strip()
    # Common setup mistake: pasting the Entra App ID into the workspace field.
    if values.get("POWERBI_WORKSPACE_ID") == values.get("CLIENT_ID"):
        values["POWERBI_WORKSPACE_ID"] = DEFAULT_WORKSPACE_ID
    return values


def cache_path(config):
    identity = "|".join(str(config.get(k, "")) for k in
                        ("TENANT_ID", "CLIENT_ID", "POWERBI_WORKSPACE_ID", "POWERBI_DATASET_ID"))
    root = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Opencell" / "cache"
    return root / (hashlib.sha256(identity.encode()).hexdigest() + ".json")


def parse_response(payload):
    if payload.get("error"):
        raise ValueError("Power BI a retourné une erreur de requête.")
    results = payload.get("results", [])
    if len(results) != 1 or results[0].get("error"):
        raise ValueError("Résultat Power BI incomplet ou tronqué.")
    tables = results[0].get("tables", [])
    if len(tables) != 1 or tables[0].get("error"):
        raise ValueError("Table Power BI absente ou incomplète.")
    rows = tables[0].get("rows")
    if not isinstance(rows, list) or len(rows) >= 100000:
        raise ValueError("Réponse Power BI invalide ou limite de lignes atteinte.")
    aggregates = {}
    for row in rows:
        name = str(row.get("[Customer]") or "").strip().casefold()
        count = Decimal(str(row.get("[Count]")))
        total = Decimal(str(row.get("[TotalDays]")))
        if not count.is_finite() or not total.is_finite() or count <= 0 or count != int(count) or total <= 0:
            raise ValueError("Agrégats de paiement invalides.")
        old_count, old_total = aggregates.get(name, (Decimal(0), Decimal(0)))
        aggregates[name] = (old_count + count, old_total + total)
    days = lambda n: int(n.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    lookup = {name: days(total / count) for name, (count, total) in aggregates.items() if name}
    count = sum((c for c, t in aggregates.values()), Decimal(0))
    total = sum((t for c, t in aggregates.values()), Decimal(0))
    return dict(lookup=lookup, global_days=days(total/count) if count else None,
                observations=int(count), customers=len(lookup))


def discover_dataset(workspace_id, headers, base_url):
    response = requests.get(f"{base_url}/groups/{workspace_id}/datasets",
        headers=headers, timeout=(10, 45))
    if response.status_code == 404:
        raise ValueError(
            "Power BI HTTP 404 : espace de travail introuvable "
            "pour ce compte de service. Vérifier l'identifiant du workspace "
            "et ajouter l'application Entra comme membre/administrateur."
        )
    if not response.ok:
        raise ValueError(f"Power BI HTTP {response.status_code} : liste des jeux de données inaccessible.")
    datasets = response.json().get("value") or []
    probe = {"queries": [{"query": "EVALUATE TOPN(1, 'Fact_Revenue')"}],
             "serializerSettings": {"includeNulls": True}}
    for dataset in datasets:
        dataset_id = dataset.get("id")
        if not dataset_id:
            continue
        probe_response = requests.post(
            f"{base_url}/groups/{workspace_id}/datasets/{dataset_id}/executeQueries",
            headers=headers, json=probe, timeout=(10, 45))
        if not probe_response.ok:
            continue
        payload = probe_response.json()
        results = payload.get("results") or []
        tables = results[0].get("tables") if results and not results[0].get("error") else None
        if tables and not tables[0].get("error") and isinstance(tables[0].get("rows"), list):
            return dataset_id
    raise ValueError(
        "Aucun jeu de données du workspace ne contient la table Fact_Revenue. "
        "Vérifier le modèle sémantique publié dans l'espace de travail."
    )


def fetch_live(config):
    for key in ("TENANT_ID", "CLIENT_ID", "CLIENT_SECRET", "POWERBI_WORKSPACE_ID"):
        if not config.get(key):
            raise ValueError(f"Configuration Power BI manquante : {key}.")
        if key != "CLIENT_SECRET":
            UUID(config[key])
    dataset_id = str(config.get("POWERBI_DATASET_ID") or "").strip()
    if dataset_id:
        UUID(dataset_id)
    app = msal.ConfidentialClientApplication(config["CLIENT_ID"],
        authority="https://login.microsoftonline.com/" + config["TENANT_ID"],
        client_credential=config["CLIENT_SECRET"], timeout=20)
    token = app.acquire_token_for_client(scopes=["https://analysis.windows.net/powerbi/api/.default"])
    if "access_token" not in token:
        raise ValueError("Authentification Microsoft refusée : vérifier les accès et le secret Entra ID.")
    headers = {"Authorization": "Bearer " + token["access_token"]}
    base_url = "https://api.powerbi.com/v1.0/myorg"
    if not dataset_id:
        dataset_id = discover_dataset(config["POWERBI_WORKSPACE_ID"], headers, base_url)
    url = (f"{base_url}/groups/{config['POWERBI_WORKSPACE_ID']}"
           f"/datasets/{dataset_id}/executeQueries")
    response = requests.post(url, headers=headers,
        json={"queries": [{"query": QUERY}], "serializerSettings": {"includeNulls": True}}, timeout=(10, 45))
    if not response.ok:
        if response.status_code == 404:
            raise ValueError(
                "Power BI HTTP 404 : espace de travail ou jeu de données introuvable "
                "pour ce compte de service. Vérifier les deux identifiants et ajouter "
                "l'application Entra comme membre/administrateur du workspace."
            )
        if response.status_code in (401, 403):
            raise ValueError(
                f"Power BI HTTP {response.status_code} : le compte de service n'a pas "
                "les droits Dataset.Read.All/ExecuteQueries sur ce workspace."
            )
        raise ValueError(f"Power BI HTTP {response.status_code} : vérifier le modèle et Execute Queries.")
    result = parse_response(response.json())
    result.update(fetched_at=datetime.now(timezone.utc).isoformat(), status="live", warning="",
                  workspace_id=config["POWERBI_WORKSPACE_ID"], dataset_id=dataset_id)
    return result


def load_payment_snapshot(config=None, path=None):
    config = configuration() if config is None else config
    path = cache_path(config) if path is None else Path(path)
    try:
        result = fetch_live(config)
    except Exception as exc:
        # Never expose tokens, credentials or upstream response bodies.
        warning = str(exc) if isinstance(exc, ValueError) else "Connexion Power BI indisponible (réseau ou service)."
        try:
            cached = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(cached["lookup"], dict) or not cached.get("fetched_at"):
                raise ValueError("Invalid cache")
            vals = list(cached["lookup"].values()) + [cached["global_days"]]
            if any(v is not None and (type(v) is not int or v < 0) for v in vals):
                raise ValueError("Invalid cache")
            cached.update(status="cache", warning=warning + " Dernière consultation utilisée ; données potentiellement anciennes.")
            return cached
        except (OSError, ValueError, KeyError, TypeError):
            return dict(lookup={}, global_days=None, fetched_at=None, status="unavailable",
                        observations=0, customers=0,
                        warning=warning + " Date payment expected laissée vide ; téléchargement disponible.")
    temporary = path.with_name(path.stem + "-" + uuid4().hex + ".tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_text(json.dumps(result), encoding="utf-8")
        temporary.replace(path)
    except OSError:
        result["warning"] = "Données Power BI obtenues, mais cache local non enregistrable."
    finally:
        temporary.unlink(missing_ok=True)
    return result


if __name__ == "__main__":
    # Diagnostic CLI: never print credentials or invoice-level rows.
    snapshot = load_payment_snapshot()
    print(json.dumps({
        "status": snapshot.get("status"),
        "observations": snapshot.get("observations", 0),
        "customers": snapshot.get("customers", 0),
        "global_days": snapshot.get("global_days"),
        "fetched_at": snapshot.get("fetched_at"),
        "workspace_id": snapshot.get("workspace_id", ""),
        "dataset_id": snapshot.get("dataset_id", ""),
        "warning": snapshot.get("warning", ""),
    }, ensure_ascii=False))
