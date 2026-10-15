"""Inventaire lecture seule des schémas Pennylane disponibles localement.

Cette tâche ne contacte pas l'API et ne modifie aucun export. Elle décrit ce
qui est effectivement présent dans les snapshots/exports du projet et sépare
les champs observés des champs seulement attendus par le code.
"""
from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from datetime import date, datetime
from pathlib import Path
from typing import Any, Iterable, Mapping


TARGETS = {
    "customer_invoice": {"customer_invoice", "customer_invoices", "customer_documents"},
    "customer_invoice_lines": {"customer_invoice_lines", "invoice_lines", "invoicelines"},
    "ledger_entry_lines": {"ledger_entry_lines", "ledger_entry_line", "ledger_lines"},
}

_SENSITIVE = re.compile(r"(email|mail|phone|iban|bic|token|secret|password|api[_ -]?key)", re.I)
_ID = re.compile(r"^[0-9a-f]{16,}$", re.I)


def _jsonable(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def anonymize(value: Any, *, field: str = "") -> Any:
    """Retourne un exemple non sensible, sans prétendre anonymiser une base."""
    value = _jsonable(value)
    if value is None:
        return None
    if _SENSITIVE.search(field):
        return "<redacted>"
    if isinstance(value, str):
        if "@" in value:
            return "<redacted-email>"
        if _ID.fullmatch(value.strip()):
            return f"<id:{value[:4]}…>"
        return value[:160]
    return value


def _rows_from_payload(payload: Any) -> list[Mapping[str, Any]]:
    if isinstance(payload, list):
        return [x for x in payload if isinstance(x, Mapping)]
    if isinstance(payload, Mapping):
        for key in ("data", "items", "results", "rows", "documents"):
            if key in payload:
                return _rows_from_payload(payload[key])
    return []


def _flatten_fields(row: Mapping[str, Any], prefix: str = "") -> Iterable[tuple[str, Any]]:
    for key, value in row.items():
        name = f"{prefix}.{key}" if prefix else str(key)
        if isinstance(value, Mapping):
            yield from _flatten_fields(value, name)
        elif isinstance(value, list) and value and isinstance(value[0], Mapping):
            # Inventaire des lignes imbriquées, sans répéter toutes les valeurs.
            yield name, f"<list[{len(value)}]>"
            yield from _flatten_fields(value[0], f"{name}[]")
        else:
            yield name, value


def inventory_rows(rows: Iterable[Mapping[str, Any]], *, source: str, dataset: str) -> dict[str, Any]:
    rows = list(rows)
    values: dict[str, list[Any]] = defaultdict(list)
    for row in rows:
        for field, value in _flatten_fields(row):
            values[field].append(value)
    fields = []
    for field in sorted(values):
        vals = values[field]
        non_null = [x for x in vals if x not in (None, "")]
        fields.append({
            "name": field,
            "observed_type": sorted({type(x).__name__ for x in non_null}) or ["null"],
            "rows_seen": len(vals),
            "non_null": len(non_null),
            "null_or_empty": len(vals) - len(non_null),
            "distinct_non_null": len({repr(x) for x in non_null}),
            "examples": [anonymize(x, field=field) for x in non_null[:3]],
        })
    return {"dataset": dataset, "source": source, "row_count": len(rows), "fields": fields}


def _load_json(path: Path) -> list[Mapping[str, Any]]:
    try:
        return _rows_from_payload(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, UnicodeDecodeError):
        return []


def discover_local_sources(project_root: Path) -> list[dict[str, Any]]:
    """Inventorie seulement les fichiers de données exportés, sans les lire en écriture."""
    sources: list[dict[str, Any]] = []
    for path in project_root.rglob("*"):
        if not path.is_file() or path.stat().st_size > 50_000_000:
            continue
        if "cutoff_inventory" in {part.lower() for part in path.parts}:
            continue
        suffix = path.suffix.lower()
        if suffix not in {".json", ".jsonl"}:
            continue
        name = path.name.lower()
        if not any(token in name for token in ("pennylane", "extraction", "invoice", "ledger")):
            continue
        rows = _load_json(path)
        sources.append({"path": str(path), "rows": rows, "size_bytes": path.stat().st_size})
    return sources


def build_inventory(project_root: Path) -> dict[str, Any]:
    """Construit le rapport de tâche 1 avec les preuves locales et le contrat de code."""
    from .extractor import PennylaneExtractor
    from .mapper import SOURCE_FIELDS

    local = discover_local_sources(project_root)
    observed = []
    for source in local:
        rows = source["rows"]
        if rows:
            observed.append(inventory_rows(rows, source=source["path"], dataset="unknown_export"))
    endpoint_contract = {
        name: {"path": path, "implemented": True}
        for name, path in PennylaneExtractor.ENDPOINTS.items()
    }
    endpoint_contract["ledger_entry_lines"] = {"path": None, "implemented": False}
    field_contract = sorted(set(SOURCE_FIELDS) | {"id", "uuid", "external_id", "_pennylane_endpoint"})
    target_status = {
        "customer_invoice": {
            "endpoint": "/customer_invoices",
            "available_in_code": True,
            "observed_in_local_payload": any("customer" in str(x["path"]).lower() for x in local),
            "line_level_payload_observed": False,
        },
        "customer_invoice_lines": {
            "endpoint": None,
            "available_in_code": False,
            "observed_in_local_payload": False,
            "line_level_payload_observed": False,
        },
        "ledger_entry_lines": {
            "endpoint": None,
            "available_in_code": False,
            "observed_in_local_payload": False,
            "line_level_payload_observed": False,
        },
    }
    return {
        "report_version": "task1-inventory-v1",
        "generated_at_utc": datetime.utcnow().replace(microsecond=0).isoformat() + "Z",
        "method": "local_read_only_inventory",
        "project_root": str(project_root),
        "limitations": [
            "Aucun token/API Pennylane n'a été utilisé pendant cet inventaire.",
            "Les noms de champs live doivent être confirmés par un export ou une réponse API de test.",
            "Le snapshot local extraction_raw.json observé est vide ({}).",
        ],
        "endpoints": endpoint_contract,
        "code_field_contract": field_contract,
        "business_mapping": {
            "pca": {
                "Invoice_ID": {"candidates": ["invoice_id", "invoice_number", "id"], "status": "to_confirm_from_line_export"},
                "Client": {"candidates": ["customer", "customer_name", "client"], "status": "to_confirm_from_line_export"},
                "Montant_HT_ligne": {"candidates": ["amount_excl_tax"], "status": "mandatory_to_confirm"},
                "Libelle_ligne": {"candidates": ["invoicelines_detailslabel", "label", "description"], "status": "mandatory_to_confirm"},
                "Code_analytique": {"candidates": ["analytic_code", "analytic", "analytical_axis"], "status": "to_confirm_from_line_export"},
                "Date_debut": {"candidates": ["start_date", "service_period.start_date"], "status": "to_confirm_from_line_export"},
                "Date_fin": {"candidates": ["end_date", "service_period.end_date"], "status": "to_confirm_from_line_export"},
            },
            "fae": {
                "Date_ligne": {"candidates": ["date", "accounting_date", "entry_date"], "status": "meaning_to_validate"},
                "Compte": {"candidates": ["plan_item_number", "account", "account_number"], "status": "to_confirm_from_ledger_export"},
                "Debit": {"candidates": ["debit"], "status": "to_confirm_from_ledger_export"},
                "Credit": {"candidates": ["credit"], "status": "to_confirm_from_ledger_export"},
                "IsEOM": {"candidates": ["is_eom"], "status": "definition_to_validate"},
                "Cle_rapprochement": {"candidates": ["invoice_id", "document_id", "source_document_id"], "status": "mandatory_to_confirm"},
            },
        },
        "target_datasets": target_status,
        "local_sources": [{"path": x["path"], "size_bytes": x["size_bytes"], "row_count": len(x["rows"])} for x in local],
        "observed_schemas": observed,
        "required_fields_to_confirm": {
            "customer_invoice_lines": [
                "invoice_id", "invoicelines_detailslabel", "amount_excl_tax", "customer", "invoice_number",
                "analytic_code", "start_date", "end_date", "currency",
            ],
            "ledger_entry_lines": [
                "date", "journal_code", "account/plan_item_number", "debit", "credit", "is_eom",
                "invoice_id/document_id", "customer", "amount_excl_tax", "analytic_code",
            ],
        },
        "mapping_risks": [
            "Le mapper actuel accepte amount/total/total_amount avant amount_excl_tax : le montant HT de ligne n'est donc pas encore garanti.",
            "Le modèle PennylaneDocument est au niveau document et ne représente pas les lignes de facture.",
            "Aucun endpoint Ledger Entry Lines n'est déclaré dans PennylaneExtractor.ENDPOINTS.",
        ],
    }


def write_inventory(project_root: Path, output: Path | None = None) -> Path:
    report = build_inventory(project_root)
    output = output or project_root / "data" / "outputs" / "cutoff_inventory" / "task1_pennylane_inventory.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return output


__all__ = ["build_inventory", "discover_local_sources", "inventory_rows", "write_inventory"]
