"""Inventaire de la source FAE Ledger Entry Lines, sans appel réseau."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .inventory import discover_local_sources, inventory_rows


FAE_FIELD_MAPPING = {
    "line_id": {"candidates": ["id", "line_id", "ledger_entry_line_id", "uuid"], "required": True},
    "document_id": {"candidates": ["document_id", "invoice_id", "source_document_id"], "required": True},
    "client": {"candidates": ["customer", "customer_name", "client", "invoice_label"], "required": True},
    "label": {"candidates": ["label", "description", "invoice_label"], "required": True},
    "date": {"candidates": ["date", "accounting_date", "entry_date"], "required": True},
    "amount_ht": {"candidates": ["amount_excl_tax", "balance", "credit", "amount"], "required": True},
    "account": {"candidates": ["plan_item_number", "account", "account_number"], "required": True},
    "journal_code": {"candidates": ["journal_code", "journal", "journal_code_name"], "required": True},
    "debit": {"candidates": ["debit"], "required": True},
    "credit": {"candidates": ["credit"], "required": True},
    "is_eom": {"candidates": ["is_eom", "is_eom_line"], "required": False},
    "currency": {"candidates": ["currency", "currency_code"], "required": False},
    "analytic_code": {"candidates": ["analytic_code", "analytic", "analytical_axis"], "required": False},
}


def build_fae_inventory(project_root: Path) -> dict[str, Any]:
    sources = discover_local_sources(project_root)
    observed = []
    for source in sources:
        if source["rows"]:
            observed.append(inventory_rows(source["rows"], source=source["path"], dataset="ledger_entry_lines_candidate"))
    return {
        "report_version": "fae-task1-inventory-v1",
        "generated_at_utc": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "scope": "FAE uniquement",
        "source_required": "Ledger Entry Lines",
        "endpoint_status": {"ledger_entry_lines": {"declared_in_extractor": False, "endpoint": None}},
        "local_sources": [{"path": s["path"], "size_bytes": s["size_bytes"], "row_count": len(s["rows"])} for s in sources],
        "observed_schemas": observed,
        "business_mapping": FAE_FIELD_MAPPING,
        "accounting_hypotheses": [
            "Le compte produit FAE 706 est le standard demandé ; 7069 reste une exception source à expliquer.",
            "Le compte de créance/FAE 4181 et la TVA 44587 sont observés dans le classeur, mais leur usage doit être confirmé avec les lignes source.",
            "La date de Ledger Entry Lines doit être documentée avant tout contrôle de non-facturation.",
            "IsEOM et le filtre Power BI sont des informations à comparer, pas des règles appliquées automatiquement.",
        ],
        "missing_evidence": [
            "Aucune réponse non vide Ledger Entry Lines locale.",
            "Aucun endpoint Ledger Entry Lines déclaré par PennylaneExtractor.",
            "Aucun champ réel confirmé pour la preuve qu'une ligne n'est pas déjà facturée.",
        ],
        "limitations": [
            "Les champs et types live doivent être confirmés par un export/API sandbox anonymisé.",
            "Aucune ligne FAE n'est retenue ou publiée par cet inventaire.",
        ],
    }


def write_fae_inventory(project_root: Path, output: Path | None = None) -> Path:
    output = output or project_root / "data" / "outputs" / "cutoff_inventory" / "fae_task1_inventory.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(build_fae_inventory(project_root), ensure_ascii=False, indent=2), encoding="utf-8")
    return output


__all__ = ["FAE_FIELD_MAPPING", "build_fae_inventory", "write_fae_inventory"]
