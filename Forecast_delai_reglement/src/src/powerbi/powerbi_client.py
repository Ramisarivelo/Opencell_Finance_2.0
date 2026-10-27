"""
Client Power BI REST API.

Projet :
    Opencell - Analyse du délai de règlement client

Fonctions principales :
    - authentification
    - appels GET Power BI
    - exécution de requêtes DAX
"""

from pathlib import Path
import sys
import requests


# ============================================================
# 1. IMPORT AUTHENTIFICATION
# ============================================================

CURRENT_DIR = Path(__file__).resolve().parent

if str(CURRENT_DIR) not in sys.path:
    sys.path.insert(0, str(CURRENT_DIR))

from authentication import get_access_token


# ============================================================
# 2. CONFIGURATION
# ============================================================

POWERBI_API_URL = (
    "https://api.powerbi.com/v1.0/myorg"
)


# ============================================================
# 3. CLIENT
# ============================================================

class PowerBIClient:
    """
    Client REST API Power BI.

    Le client est utilisé en lecture
    pour récupérer les données nécessaires
    au projet Data Science.
    """

    def __init__(self):

        self.token = get_access_token()

        self.headers = {
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
        }

    # ========================================================
    # GET
    # ========================================================

    def get(self, endpoint: str):
        """
        Effectue une requête HTTP GET vers Power BI.
        """

        url = f"{POWERBI_API_URL}{endpoint}"

        response = requests.get(
            url,
            headers=self.headers,
            timeout=60,
        )

        if not response.ok:

            raise RuntimeError(
                "Erreur Power BI API\n"
                f"HTTP : {response.status_code}\n"
                f"URL : {url}\n"
                f"Réponse : {response.text}"
            )

        return response.json()

    # ========================================================
    # EXECUTE QUERIES
    # ========================================================

    def execute_query(
        self,
        dataset_id: str,
        query: str,
        workspace_id: str,
    ):
        """
        Exécute une requête DAX sur un modèle sémantique Power BI.

        Parameters
        ----------
        dataset_id:
            ID du modèle sémantique.

        query:
            Requête DAX commençant généralement par EVALUATE.

        workspace_id:
            ID du workspace.

        Returns
        -------
        dict
            Réponse JSON de Power BI.
        """

        url = (
            f"{POWERBI_API_URL}"
            f"/groups/{workspace_id}"
            f"/datasets/{dataset_id}"
            f"/executeQueries"
        )

        payload = {
            "queries": [
                {
                    "query": query
                }
            ],
            "serializerSettings": {
                "includeNulls": True
            }
        }

        response = requests.post(
            url,
            headers=self.headers,
            json=payload,
            timeout=900,
        )

        if not response.ok:

            raise RuntimeError(
                "Erreur Execute Queries Power BI\n"
                f"HTTP : {response.status_code}\n"
                f"URL : {url}\n"
                f"Réponse : {response.text}"
            )

        result = response.json()

        return result


# ============================================================
# 4. TEST
# ============================================================

if __name__ == "__main__":

    print("=" * 60)
    print("TEST CLIENT POWER BI")
    print("=" * 60)

    try:

        client = PowerBIClient()

        print("Authentification : OK")
        print("Client Power BI : OK")

        workspaces = client.get("/groups")

        print(
            f"Workspaces accessibles : "
            f"{len(workspaces.get('value', []))}"
        )

        print()
        print("Connexion Power BI : OK")

    except Exception as error:

        print()
        print("ERREUR")
        print("-" * 60)
        print(error)