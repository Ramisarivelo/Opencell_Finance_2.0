"""
Authentification Microsoft Entra ID pour le projet Opencell.

Utilise une application Microsoft Entra ID / Service Principal
pour obtenir un token OAuth2 permettant d'appeler Power BI.

Variables attendues dans .env :

TENANT_ID
CLIENT_ID
CLIENT_SECRET
POWERBI_SCOPE
"""

from pathlib import Path
import os

import msal
from dotenv import load_dotenv


# ============================================================
# 1. RACINE DU PROJET
# ============================================================

PROJECT_DIR = Path(__file__).resolve().parents[3]


# ============================================================
# 2. FICHIER .ENV
# ============================================================

ENV_FILE = PROJECT_DIR / ".env"

if not ENV_FILE.exists():
    raise FileNotFoundError(
        f"Fichier .env introuvable : {ENV_FILE}"
    )

load_dotenv(ENV_FILE)


# ============================================================
# 3. CONFIGURATION MICROSOFT
# ============================================================

TENANT_ID = os.getenv("TENANT_ID")
CLIENT_ID = os.getenv("CLIENT_ID")
CLIENT_SECRET = os.getenv("CLIENT_SECRET")

POWERBI_SCOPE = os.getenv(
    "POWERBI_SCOPE",
    "https://analysis.windows.net/powerbi/api/.default",
)


# ============================================================
# 4. VALIDATION
# ============================================================

def validate_configuration() -> None:
    """
    Vérifie que toutes les variables nécessaires existent.
    """

    required = {
        "TENANT_ID": TENANT_ID,
        "CLIENT_ID": CLIENT_ID,
        "CLIENT_SECRET": CLIENT_SECRET,
    }

    missing = [
        name
        for name, value in required.items()
        if not value or not value.strip()
    ]

    if missing:
        raise ValueError(
            "Variables manquantes dans .env : "
            + ", ".join(missing)
        )


# ============================================================
# 5. OBTENTION DU TOKEN
# ============================================================

def get_access_token() -> str:
    """
    Obtient un token OAuth2 Microsoft Entra ID
    pour l'API Power BI.

    Returns
    -------
    str
        Access token.

    Raises
    ------
    RuntimeError
        Si Microsoft refuse l'authentification.
    """

    validate_configuration()

    authority = (
        f"https://login.microsoftonline.com/{TENANT_ID}"
    )

    app = msal.ConfidentialClientApplication(
        client_id=CLIENT_ID,
        client_credential=CLIENT_SECRET,
        authority=authority,
    )

    result = app.acquire_token_for_client(
        scopes=[POWERBI_SCOPE]
    )

    if "access_token" not in result:

        error = result.get(
            "error",
            "unknown_error",
        )

        description = result.get(
            "error_description",
            "Aucune description disponible.",
        )

        raise RuntimeError(
            "Échec de l'authentification Microsoft Entra ID.\n"
            f"Erreur : {error}\n"
            f"Description : {description}"
        )

    return result["access_token"]


# ============================================================
# 6. TEST
# ============================================================

if __name__ == "__main__":

    print("=" * 60)
    print("TEST AUTHENTIFICATION POWER BI")
    print("=" * 60)

    try:

        validate_configuration()

        print("Configuration .env : OK")
        print("Tenant ID : OK")
        print("Client ID : OK")
        print("Client Secret : OK")
        print()

        token = get_access_token()

        print("Authentification Microsoft Entra ID : OK")
        print(f"Token obtenu : {len(token)} caractères")

    except Exception as error:

        print()
        print("ERREUR")
        print("-" * 60)
        print(error)