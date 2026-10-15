"""Test manuel réseau Pennylane.

L'appel réseau n'est effectué que si le fichier est lancé directement, jamais
pendant la découverte unittest.
"""
from __future__ import annotations

import os
from pathlib import Path

import requests
from dotenv import load_dotenv


def main() -> int:
    root = Path(__file__).resolve().parents[1]
    env_file = root / ".env"
    load_dotenv(env_file, override=False)
    base_url = (os.getenv("PENNYLANE_BASE_URL") or "https://app.pennylane.com/api/external/v2").rstrip("/")
    token = (os.getenv("PENNYLANE_API_TOKEN") or "").strip().strip('"').strip("'")
    print("Fichier de configuration :", env_file)
    print("URL de test              :", f"{base_url}/me")
    print("Token présent             :", "oui" if token else "non")
    if not token:
        print("ERREUR : PENNYLANE_API_TOKEN est absent du fichier .env")
        return 2
    response = requests.get(f"{base_url}/me", headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}, timeout=20)
    print("Status :", response.status_code)
    if response.status_code == 200:
        payload = response.json()
        company = payload.get("company", {}) if isinstance(payload, dict) else {}
        print("Authentification : OK")
        print("Société ID       :", company.get("id", "non fourni"))
        print("Société nom      :", company.get("name", "non fourni"))
        return 0
    print("Réponse :", response.text[:1000])
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
