"""Rapprochement prudent des Ledger Entry Lines avec Customer invoice."""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable, Mapping


def _first(row: Mapping[str, Any], *names: str) -> Any:
    for name in names:
        value = row.get(name)
        if value not in (None, ""):
            return value
    wanted = {x.replace("_", "").lower() for x in names}
    for key, value in row.items():
        if str(key).replace("_", "").lower() in wanted and value not in (None, ""):
            return value
    return None


def _key(value: Any) -> str:
    return str(value).strip().casefold() if value not in (None, "") else ""


def _amount(value: Any) -> Decimal:
    if value in (None, ""):
        return Decimal("0.00")
    text = str(value).strip().replace(" ", "")
    if "," in text and "." in text:
        text = text.replace(".", "").replace(",", ".")
    else:
        text = text.replace(",", ".")
    try:
        return Decimal(text)
    except (InvalidOperation, ValueError):
        return Decimal("0.00")


@dataclass(frozen=True)
class FaeReconciliationResult:
    rows: tuple[dict[str, Any], ...]
    already_invoiced: tuple[dict[str, Any], ...]
    unmatched: tuple[dict[str, Any], ...]
    missing_key: tuple[dict[str, Any], ...]
    eligible_confirmed: tuple[dict[str, Any], ...]
    source_total_ht: Decimal
    matched_total_ht: Decimal
    unmatched_total_ht: Decimal
    eligible_total_ht: Decimal
    warnings: tuple[str, ...]


def reconcile_fae_lines(
    fae_rows: Iterable[Mapping[str, Any]], customer_invoices: Iterable[Mapping[str, Any]],
) -> FaeReconciliationResult:
    """Rapproche par identifiant de pièce sans considérer l'absence de match comme une preuve."""
    invoice_keys: set[str] = set()
    for invoice in customer_invoices:
        for field in ("id", "invoice_id", "document_id", "source_document_id", "invoice_number"):
            key = _key(invoice.get(field))
            if key:
                invoice_keys.add(key)
    rows: list[dict[str, Any]] = []
    already: list[dict[str, Any]] = []
    unmatched: list[dict[str, Any]] = []
    missing: list[dict[str, Any]] = []
    confirmed: list[dict[str, Any]] = []
    warnings: list[str] = []
    source_total = matched_total = unmatched_total = eligible_total = Decimal("0.00")
    for row in fae_rows:
        item = dict(row)
        amount = _amount(_first(item, "FAE_Amount_HT", "Montant HT", "amount_excl_tax"))
        source_total += amount
        document_id = _key(_first(item, "FAE_Document_ID", "document_id", "invoice_id", "source_document_id"))
        if not document_id:
            item.update({"FAE_Reconciliation_Status": "missing_key", "FAE_Reconciliation_Reason": "identifiant de pièce absent"})
            missing.append(item)
            warnings.append(f"Ligne {item.get('FAE_Line_ID', '?')} sans clé de rapprochement.")
        elif document_id in invoice_keys:
            item.update({"FAE_Reconciliation_Status": "already_invoiced", "FAE_Reconciliation_Reason": "clé de pièce retrouvée dans Customer invoice"})
            already.append(item)
            matched_total += amount
        else:
            item.update({"FAE_Reconciliation_Status": "unmatched_to_validate", "FAE_Reconciliation_Reason": "aucune pièce Customer invoice retrouvée; absence de preuve"})
            unmatched.append(item)
            unmatched_total += amount
        if item.get("FAE_Billing_Status") == "not_invoiced_confirmed":
            if document_id and document_id in invoice_keys:
                item["FAE_Reconciliation_Status"] = "billing_evidence_conflict"
                warnings.append(f"Ligne {item.get('FAE_Line_ID', '?')} : source non facturée contredite par Customer invoice.")
            else:
                item["FAE_Reconciliation_Status"] = "confirmed_not_invoiced"
                confirmed.append(item)
                eligible_total += amount
        rows.append(item)
    return FaeReconciliationResult(tuple(rows), tuple(already), tuple(unmatched), tuple(missing), tuple(confirmed),
                                    source_total, matched_total, unmatched_total, eligible_total, tuple(warnings))


__all__ = ["FaeReconciliationResult", "reconcile_fae_lines"]
