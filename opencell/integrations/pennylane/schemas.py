"""Schémas et validations des données extraites de Pennylane."""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any, Mapping


@dataclass(frozen=True)
class ValidationIssue:
    severity: str
    code: str
    message: str
    field: str | None = None
    index: int | None = None


@dataclass(frozen=True)
class PennylaneCompany:
    id: str
    name: str = ""


@dataclass(frozen=True)
class PennylaneJournal:
    id: str
    code: str = ""
    name: str = ""


@dataclass(frozen=True)
class PennylaneAccount:
    id: str
    number: str = ""
    name: str = ""


@dataclass(frozen=True)
class PennylaneDocument:
    id: str
    document_type: str
    date: str | None = None
    amount: Decimal | None = None
    currency: str = "EUR"
    raw: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ExtractionSnapshot:
    company_id: str
    module: str | None = None
    period_start: str | None = None
    period_end: str | None = None
    raw_payload: Mapping[str, Any] = field(default_factory=dict)
    companies: tuple[PennylaneCompany, ...] = ()
    journals: tuple[PennylaneJournal, ...] = ()
    accounts: tuple[PennylaneAccount, ...] = ()
    documents: tuple[PennylaneDocument, ...] = ()
    issues: tuple[ValidationIssue, ...] = ()


def _first(row: Mapping[str, Any], *names: str) -> Any:
    for name in names:
        value = row.get(name)
        if value not in (None, ""):
            return value
    # Tolère les variantes de casse/camelCase utilisées selon la version de
    # l'API Pennylane (par ex. ``documentType`` ou ``invoiceType``).
    wanted = {name.replace("_", "").lower() for name in names}
    for key, value in row.items():
        if str(key).replace("_", "").lower() in wanted and value not in (None, ""):
            return value
    return None


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _amount(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value).replace(" ", "").replace(",", "."))
    except (InvalidOperation, ValueError):
        return None


def _rows(payload: Any) -> list[Mapping[str, Any]]:
    if isinstance(payload, list):
        return [row for row in payload if isinstance(row, Mapping)]
    if isinstance(payload, Mapping):
        return _rows(payload.get("data", payload.get("items", payload.get("results", []))))
    return []


def validate_extraction(raw: Mapping[str, Any], *, company_id: str) -> tuple[ExtractionSnapshot, list[ValidationIssue]]:
    """Normalise les réponses API et signale les incohérences."""
    issues: list[ValidationIssue] = []

    def unique_ids(rows: list[Mapping[str, Any]], section: str) -> list[Mapping[str, Any]]:
        seen: set[str] = set()
        valid: list[Mapping[str, Any]] = []
        for index, row in enumerate(rows):
            identifier = _text(_first(row, "id", "uuid", "external_id"))
            if not identifier:
                issues.append(ValidationIssue("error", "MISSING_ID", f"Identifiant absent dans {section}.", "id", index))
                continue
            if identifier in seen:
                issues.append(ValidationIssue("error", "DUPLICATE_ID", f"Identifiant dupliqué dans {section}: {identifier}.", "id", index))
                continue
            seen.add(identifier)
            valid.append(row)
        return valid

    companies = [PennylaneCompany(_text(_first(row, "id", "uuid", "external_id")), _text(_first(row, "name", "company_name")))
                 for row in unique_ids(_rows(raw.get("companies")), "companies")]
    journals = [PennylaneJournal(_text(_first(row, "id", "uuid")), _text(_first(row, "code")), _text(_first(row, "name", "label")))
                for row in unique_ids(_rows(raw.get("journals")), "journals")]
    accounts = [PennylaneAccount(_text(_first(row, "id", "uuid")), _text(_first(row, "number", "account_number", "code")), _text(_first(row, "name", "label")))
                for row in unique_ids(_rows(raw.get("accounts")), "accounts")]
    documents: list[PennylaneDocument] = []
    for index, row in enumerate(unique_ids(_rows(raw.get("documents")), "documents")):
        raw_amount = _first(row, "amount", "total", "total_amount", "amount_incl_tax")
        amount = _amount(raw_amount)
        if amount is None and raw_amount not in (None, ""):
            issues.append(ValidationIssue("error", "INVALID_AMOUNT", "Montant de document invalide.", "amount", index))
        # Pennylane peut renvoyer des documents génériques (sans champ
        # ``type``).  L'extracteur conserve alors l'endpoint d'origine afin
        # de distinguer les pièces clients (FAE) des pièces fournisseurs
        # (FNP), même lorsque l'API ne fournit pas de type explicite.
        document_type = _first(
            row,
            "document_type",
            "document_kind",
            "invoice_type",
            "invoice_kind",
            "document_type_code",
            "document_nature",
            "type",
            "kind",
            "nature",
            "category",
            "direction",
        )
        endpoint = _text(row.get("_pennylane_endpoint")).lower()
        if document_type in (None, ""):
            if endpoint == "customer_documents":
                document_type = "customer_invoice"
            elif endpoint == "supplier_documents":
                document_type = "supplier_invoice"

        documents.append(PennylaneDocument(
            id=_text(_first(row, "id", "uuid", "external_id")),
            document_type=_text(document_type) or "unknown",
            date=_text(_first(row, "date", "invoice_date", "issued_at")) or None,
            amount=amount,
            currency=_text(_first(row, "currency", "currency_code")) or "EUR",
            raw=dict(row),
        ))
    snapshot = ExtractionSnapshot(company_id=company_id, companies=tuple(companies), journals=tuple(journals), accounts=tuple(accounts), documents=tuple(documents), issues=tuple(issues))
    return snapshot, issues


__all__ = ["ExtractionSnapshot", "PennylaneAccount", "PennylaneCompany", "PennylaneDocument", "PennylaneJournal", "ValidationIssue", "validate_extraction"]
