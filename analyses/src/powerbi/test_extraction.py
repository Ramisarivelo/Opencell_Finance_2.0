"""Test minimal d'exécution DAX Power BI.

Ce fichier ne lance pas l'extraction complète. Il vérifie :
1) le token ; 2) le Workspace ; 3) le Dataset ; 4) ExecuteQueries avec
``EVALUATE ROW("Connexion", 1)``. Il classe l'erreur pour faciliter le
correctif des permissions.

Usage depuis C:\\Projet_Analyse_Survie :
    python -X utf8 Projet_opencell\\analyses\\src\\powerbi\\test_extraction.py
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from authentication import get_access_token  # noqa: E402
from config import DATASET_ID, WORKSPACE_ID  # noqa: E402
from powerbi_client import PowerBIClient  # noqa: E402

DAX_TEST = 'EVALUATE ROW("Connexion", 1)'


def _http_code(message: str) -> str | None:
    match = re.search(r"HTTP\s*:\s*(\d{3})", message)
    return match.group(1) if match else None


def explain_error(error: Exception) -> str:
    """Retourne un diagnostic sans exposer de secret."""
    text = str(error)
    code = _http_code(text)
    lower = text.lower()
    if "proxyerror" in lower or "connectionerror" in lower or "max retries" in lower:
        return (
            "RÉSEAU : Python ne peut pas joindre Microsoft/Power BI. "
            "Vérifiez le proxy, le pare-feu et l'accès HTTPS à "
            "login.microsoftonline.com et api.powerbi.com."
        )
    if code == "401" or "powerbinotauthorizedexception" in lower:
        return (
            "AUTORISATION DAX (401) : le token est accepté mais ExecuteQueries est refusé. "
            "Activez Dataset Execute Queries REST API dans Integration settings, "
            "accordez Read + Build au Service Principal sur le modèle et vérifiez que le "
            "modèle n'utilise pas RLS/SSO incompatible avec un Service Principal."
        )
    if code == "403":
        return (
            "ACCÈS (403) : l'application est authentifiée mais son accès au Workspace, "
            "au modèle ou au réglage tenant est refusé. Vérifiez le groupe de sécurité "
            "et le rôle du Service Principal."
        )
    if code == "404":
        return (
            "IDENTIFIANT (404) : le Workspace ID ou le Dataset ID n'existe pas à cette "
            "adresse, ou le modèle n'est pas dans ce Workspace."
        )
    if code == "400":
        return (
            "REQUÊTE/MODÈLE (400) : l'API répond mais refuse la requête DAX ou le modèle. "
            "La requête minimale utilisée ici est normalement valide ; vérifiez le modèle "
            "et ses restrictions."
        )
    if "dataset" in lower and "introuvable" in lower:
        return "DATASET : le Dataset ID n'est pas retourné par le Workspace ciblé."
    return "ERREUR NON CLASSÉE : consulter le message Power BI complet ci-dessous."


def main() -> int:
    parser = argparse.ArgumentParser(description="Test minimal ExecuteQueries Power BI")
    parser.add_argument("--workspace", default=WORKSPACE_ID)
    parser.add_argument("--dataset", default=DATASET_ID)
    args = parser.parse_args()

    print("=" * 72)
    print("TEST MINIMAL EXTRACTION POWER BI")
    print("=" * 72)
    print(f"Workspace : {args.workspace}")
    print(f"Dataset  : {args.dataset}")
    print(f"DAX      : {DAX_TEST}")

    try:
        token = get_access_token()
        print("[1/4] Token Microsoft : OK (secret non affiché)")
        if not token:
            raise RuntimeError("Token vide")

        client = PowerBIClient()
        workspace = client.get(f"/groups/{args.workspace}")
        print(f"[2/4] Workspace : OK — {workspace.get('name', args.workspace)}")

        datasets = client.get(f"/groups/{args.workspace}/datasets").get("value", [])
        dataset = next((d for d in datasets if d.get("id") == args.dataset), None)
        if dataset is None:
            raise RuntimeError(
                f"Dataset {args.dataset} introuvable dans /groups/{args.workspace}/datasets "
                f"({len(datasets)} dataset(s) retourné(s))."
            )
        print(f"[3/4] Dataset : OK — {dataset.get('name', args.dataset)}")

        response = client.execute_query(args.dataset, DAX_TEST, args.workspace)
        print("[4/4] ExecuteQueries : OK")
        print("Réponse Power BI :", response)
        print("\n✅ TEST RÉUSSI : l'application peut exécuter une requête DAX minimale.")
        return 0
    except Exception as error:
        print("\n❌ TEST ÉCHOUÉ")
        print("Message brut :")
        print(error)
        print("\nDiagnostic détaillé :")
        print(explain_error(error))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
