"""Normalisation contrôlée des Ledger Entry Lines pour la FAE."""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable, Mapping


def _first(row: Mapping[str, Any], *names: str) -> Any:
    for name in names:
        value = row.get(name)
        if value not in (None, ""):
            return value
    wanted = {name.replace("_", "").lower() for name in names}
    for key, value in row.items():
        if str(key).replace("_", "").lower() in wanted and value not in (None, ""):
            return value
    return None


def _amount(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    text = str(value).strip().replace(" ", "")
    if "," in text and "." in text:
        text = text.replace(".", "").replace(",", ".")
    else:
        text = text.replace(",", ".")
    try:
        return Decimal(text)
    except (InvalidOperation, ValueError):
        return None


@dataclass(frozen=True)
class FaeLineNormalizationResult:
    normalized_rows: tuple[dict[str, Any], ...]
    duplicate_rows: tuple[dict[str, Any], ...]
    excluded_rows: tuple[dict[str, Any], ...]
    validation_rows: tuple[dict[str, Any], ...]
    applied_filters: dict[str, Any]
    warnings: tuple[str, ...]


def normalize_ledger_entry_lines(
    rows: Iterable[Mapping[str, Any]], *, journal_codes: set[str] | None = None,
    account_numbers: set[str] | None = None, debit_equals: Decimal | None = None,
    is_eom: bool | None = None,
) -> FaeLineNormalizationResult:
    """Normalise les lignes sans appliquer de filtre implicite.

    Les paramètres de filtre sont tous optionnels et leur application est
    enregistrée. L'absence d'une preuve explicite de non-facturation produit
    ``FAE_BILLING_STATUS=to_validate``.
    """
    normalized: list[dict[str, Any]] = []
    duplicates: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    validation: list[dict[str, Any]] = []
    warnings: list[str] = []
    seen: set[str] = set()
    journal_codes = {str(x).strip() for x in journal_codes} if journal_codes is not None else None
    account_numbers = {str(x).strip() for x in account_numbers} if account_numbers is not None else None
    applied = {"journal_codes": sorted(journal_codes) if journal_codes is not None else None,
               "account_numbers": sorted(account_numbers) if account_numbers is not None else None,
               "debit_equals": str(debit_equals) if debit_equals is not None else None,
               "is_eom": is_eom}
    for position, raw in enumerate(rows, start=1):
        row = dict(raw)
        line_id = _first(row, "line_id", "ledger_entry_line_id", "id", "uuid")
        line_id = str(line_id).strip() if line_id not in (None, "") else ""
        if not line_id:
            line_id = f"missing-line-id-{position}"
            warnings.append(f"Ligne {position} sans identifiant Ledger Entry Lines.")
        if line_id in seen:
            duplicates.append({**row, "FAE_Line_ID": line_id, "FAE_Exclusion_Reason": "duplicate_line_id"})
            continue
        seen.add(line_id)
        journal = str(_first(row, "journal_code", "journal", "journal_code_name") or "").strip()
        account = str(_first(row, "plan_item_number", "account", "account_number") or "").strip()
        debit = _amount(_first(row, "debit"))
        raw_eom = _first(row, "is_eom", "is_eom_line")
        eom = raw_eom if isinstance(raw_eom, bool) else (str(raw_eom).strip().lower() in {"true", "1", "yes", "oui"} if raw_eom not in (None, "") else None)
        reason = None
        if journal_codes is not None and journal not in journal_codes:
            reason = "journal_filter"
        elif account_numbers is not None and account not in account_numbers:
            reason = "account_filter"
        elif debit_equals is not None and debit != debit_equals:
            reason = "debit_filter"
        elif is_eom is not None and eom is not is_eom:
            reason = "is_eom_filter"
        if reason:
            excluded.append({**row, "FAE_Line_ID": line_id, "FAE_Exclusion_Reason": reason})
            continue
        explicit_not_invoiced = _first(row, "not_invoiced", "is_not_invoiced")
        explicit_invoiced = _first(row, "is_invoiced", "already_invoiced")
        if explicit_not_invoiced is True or str(explicit_not_invoiced).lower() in {"true", "1", "yes"}:
            billing_status = "not_invoiced_confirmed"
        elif explicit_invoiced is True or str(explicit_invoiced).lower() in {"true", "1", "yes"}:
            billing_status = "already_invoiced"
        else:
            billing_status = "to_validate"
        amount_ht = _amount(_first(row, "amount_excl_tax"))
        amount_source = "amount_excl_tax" if amount_ht is not None else ""
        if amount_ht is None:
            credit = _amount(_first(row, "credit"))
            if credit is not None:
                amount_ht, amount_source = credit, "credit_candidate"
                warnings.append(f"Ligne {line_id}: amount_excl_tax absent, credit conservé comme candidat HT.")
        normalized_row = {
            **row, "FAE_Line_ID": line_id,
            "FAE_Document_ID": str(_first(row, "document_id", "invoice_id", "source_document_id") or "").strip(),
            "FAE_Client": _first(row, "customer", "customer_name", "client"),
            "FAE_Label": _first(row, "label", "description", "invoice_label"),
            "FAE_Date": _first(row, "date", "accounting_date", "entry_date"),
            "FAE_Account": account, "FAE_Journal_Code": journal,
            "FAE_Debit": debit, "FAE_Credit": _amount(_first(row, "credit")),
            "FAE_Amount_HT": amount_ht, "FAE_Amount_Source": amount_source,
            "FAE_Analytic_Code": _first(row, "analytic_code", "analytic", "analytical_axis"),
            "FAE_Is_EOM": eom, "FAE_Billing_Status": billing_status,
        }
        normalized.append(normalized_row)
        if billing_status == "to_validate":
            validation.append(normalized_row)
    return FaeLineNormalizationResult(tuple(normalized), tuple(duplicates), tuple(excluded), tuple(validation), applied, tuple(warnings))


__all__ = ["FaeLineNormalizationResult", "normalize_ledger_entry_lines"]
