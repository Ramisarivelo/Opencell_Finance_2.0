"""
Test d'accès aux Workspaces Power BI.

Projet :
    Opencell - Analyse du délai de règlement client
"""

from pathlib import Path
import sys


# ============================================================
# 1. IMPORT CLIENT POWER BI
# ============================================================

CURRENT_DIR = Path(__file__).resolve().parent

if str(CURRENT_DIR) not in sys.path:
    sys.path.insert(0, str(CURRENT_DIR))

from powerbi_client import PowerBIClient


# ============================================================
# 2. CONFIGURATION
# ============================================================

WORKSPACE_ID = "95a0cb91-b99e-4d18-b535-054b83f87240"


# ============================================================
# 3. TEST
# ============================================================

if __name__ == "__main__":

    print("=" * 70)
    print("TEST ACCÈS WORKSPACE POWER BI")
    print("=" * 70)

    try:

        # ----------------------------------------------------
        # Authentification
        # ----------------------------------------------------

        client = PowerBIClient()

        print()
        print("Authentification : OK")
        print("Client Power BI   : OK")

        # ====================================================
        # TEST 1 : LISTE DES WORKSPACES
        # ====================================================

        print()
        print("=" * 70)
        print("TEST 1 : LISTE DES WORKSPACES ACCESSIBLES")
        print("=" * 70)

        result = client.get("/groups")

        workspaces = result.get("value", [])

        print()
        print(
            f"Nombre de Workspaces retournés : "
            f"{len(workspaces)}"
        )

        if not workspaces:

            print()
            print("⚠️ Aucun Workspace retourné par l'API.")

        else:

            print()

            for i, workspace in enumerate(
                workspaces,
                start=1
            ):

                print(f"[{i}]")
                print(f"Nom : {workspace.get('name')}")
                print(f"ID  : {workspace.get('id')}")
                print("-" * 70)

        # ====================================================
        # TEST 2 : RECHERCHE DU WORKSPACE
        # ====================================================

        print()
        print("=" * 70)
        print("TEST 2 : RECHERCHE DU WORKSPACE CIBLE")
        print("=" * 70)

        print()
        print(f"ID recherché : {WORKSPACE_ID}")

        workspace_found = None

        for workspace in workspaces:

            if workspace.get("id") == WORKSPACE_ID:

                workspace_found = workspace
                break

        if workspace_found:

            print()
            print("✅ WORKSPACE TROUVÉ DANS /groups")
            print()
            print(
                f"Nom : {workspace_found.get('name')}"
            )
            print(
                f"ID  : {workspace_found.get('id')}"
            )

        else:

            print()
            print("❌ WORKSPACE NON TROUVÉ DANS /groups")

            print()
            print(
                "Cela signifie que le token utilisé "
                "n'expose pas ce Workspace dans /groups."
            )

            # =================================================
            # TEST 3 : APPEL DIRECT
            # =================================================

            print()
            print("=" * 70)
            print("TEST 3 : APPEL DIRECT DU WORKSPACE")
            print("=" * 70)

            try:

                workspace = client.get(
                    f"/groups/{WORKSPACE_ID}"
                )

                print()
                print("✅ WORKSPACE ACCESSIBLE DIRECTEMENT")

                print()
                print(
                    f"Nom : {workspace.get('name')}"
                )

                print(
                    f"ID  : {workspace.get('id')}"
                )

            except Exception as error:

                print()
                print("❌ APPEL DIRECT ÉCHOUÉ")

                print()
                print(error)

        print()
        print("=" * 70)
        print("FIN DU TEST")
        print("=" * 70)

    except Exception as error:

        print()
        print("=" * 70)
        print("ERREUR GÉNÉRALE")
        print("=" * 70)

        print()
        print(error)