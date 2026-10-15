"""Produit le rapport local de tâche 1 FAE."""
from __future__ import annotations

import argparse
from pathlib import Path

from opencell.integrations.pennylane.fae_inventory import write_fae_inventory


def main() -> int:
    parser = argparse.ArgumentParser(description="Inventaire Ledger Entry Lines pour la FAE")
    parser.add_argument("--project-root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    path = write_fae_inventory(args.project_root.resolve(), args.output.resolve() if args.output else None)
    print(f"Rapport tâche 1 FAE écrit : {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
