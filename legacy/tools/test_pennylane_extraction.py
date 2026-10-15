"""Test réel, lecture seule, de l'extraction Pennylane.

Usage:
    python tools/test_pennylane_extraction.py
    python tools/test_pennylane_extraction.py --start 2026-08-01 --end 2026-08-31

Le script ne réalise jamais de POST/PUT/PATCH/DELETE et n'affiche jamais le
token API. Il est destiné au diagnostic du dossier sandbox.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient
from opencell.integrations.pennylane.errors import PennylaneError
from opencell.integrations.pennylane.extractor import PennylaneExtractor


def main() -> int:
    parser = argparse.ArgumentParser(description="Teste l'extraction Pennylane en lecture seule.")
    parser.add_argument("--start", default=None, help="Date de début YYYY-MM-DD.")
    parser.add_argument("--end", default=None, help="Date de fin YYYY-MM-DD.")
    args = parser.parse_args()

    print("=" * 72)
    print("TEST EXTRACTION PENNYLANE — LECTURE SEULE")
    print("=" * 72)
    try:
        settings = load_settings(ROOT / ".env")
        print(f"Environnement : {settings.environment}")
        print(f"Société cible  : {settings.company_id or '(absente)'}")
        print(f"Lecture seule  : {'oui' if settings.read_only else 'non'}")
        print(f"Simulation     : {'oui' if settings.dry_run else 'non'}")
        settings.validate()
        snapshot, issues = PennylaneExtractor(PennylaneClient(settings)).extract(
            period_start=args.start, period_end=args.end
        )
    except PennylaneError as exc:
        print("\n[ECHEC] EXTRACTION")
        print(f"Cause : {exc}")
        return 1
    except Exception as exc:
        print("\n[ERREUR] INATTENDUE")
        print(f"Type  : {type(exc).__name__}")
        print(f"Cause : {exc}")
        return 1

    print(f"Sociétés       : {len(snapshot.companies)}")
    print(f"Journaux       : {len(snapshot.journals)}")
    print(f"Comptes        : {len(snapshot.accounts)}")
    print(f"Documents      : {len(snapshot.documents)}")
    errors = [issue for issue in issues if issue.severity == "error"]
    warnings = [issue for issue in issues if issue.severity != "error"]
    print("\n[BLOQUEE] EXTRACTION" if errors else "\n[OK] EXTRACTION REUSSIE")
    print(f"Erreurs données: {len(errors)}")
    print(f"Avertissements : {len(warnings)}")
    for issue in issues:
        print(f"- [{issue.severity}] {issue.code}: {issue.message}")
    return 0 if not errors else 2


if __name__ == "__main__":
    raise SystemExit(main())
