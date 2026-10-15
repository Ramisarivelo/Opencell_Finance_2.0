"""Mapping explicite des pièces Pennylane vers les grilles Opencell."""
from __future__ import annotations

from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable, Mapping

import pandas as pd

from .schemas import PennylaneDocument


MODULE_COLUMNS = {
    "FAE": ("Client", "Libellé facture", "Montant HT", "Code analytique", "TVA %", "N° compte", "Date début", "Date fin", "Source", "Ligne fichier"),
    "AAE": ("Client", "Libellé facture", "Montant HT", "Code analytique", "TVA %", "N° compte", "Date début", "Date fin", "Source", "Ligne fichier"),
    "PCA": ("Client", "N° facture", "Montant HT", "Code analytique", "Date début", "Date fin", "Compte", "Source", "Ligne fichier"),
    "CCA": ("Date facture", "Fournisseur", "Date début", "Date fin", "N° compte", "Montant HT", "Analytique", "Source", "Ligne fichier"),
    "FNP": ("Description", "N° compte", "Code analytique", "Montant HT", "Taux TVA (%)", "Source", "Ligne fichier"),
}

# Noms lus par le mapping. Les champs inconnus sont signalés au lieu d'être
# perdus silencieusement.
SOURCE_FIELDS = frozenset({
    "id", "uuid", "external_id", "type", "kind", "document_type", "date",
    "invoice_date", "issued_at", "start_date", "end_date", "amount", "total",
    "total_amount", "amount_incl_tax", "amount_excl_tax", "currency",
    "currency_code", "customer_name", "customer", "client", "supplier_name",
    "supplier", "vendor", "label", "description", "invoice_number", "number",
    "analytic_code", "analytical_axis", "analytic", "account_number", "account",
    "vat_rate", "tax_rate", "journal_code", "journal", "debit", "credit",
    "module", "cutoff_module", "source_module", "invoice_type", "document_kind",
    "nature", "category", "direction",
    "billing_mode", "billing_frequency", "frequency", "periodicity", "recurrence",
    "billing_period", "invoice_period", "service_period",
    "invoicelines_detailslabel", "invoice_lines_detailslabel", "details_label",
    "_pennylane_endpoint",
})


def _as_amount(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    text = str(value).strip().replace(" ", "")
    # Accepte 1 234,50 et 1234.50 sans transformer les deux séparateurs.
    if "," in text and "." in text:
        text = text.replace(".", "").replace(",", ".")
    else:
        text = text.replace(",", ".")
    try:
        return Decimal(text)
    except (InvalidOperation, ValueError):
        return None


def _as_date(value: Any) -> pd.Timestamp | None:
    if value in (None, ""):
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=False)
    return None if pd.isna(parsed) else pd.Timestamp(parsed).normalize()


TYPE_ALIASES = {
    "supplier_invoice": "FNP", "purchase_invoice": "FNP", "fnp": "FNP",
    "customer_invoice": "FAE", "sales_invoice": "FAE", "outgoing_invoice": "FAE",
    "client_invoice": "FAE", "invoice_customer": "FAE", "customer_bill": "FAE",
    "fae": "FAE",
    "credit_note": "AAE", "customer_credit_note": "AAE", "aae": "AAE",
    "prepaid_expense": "CCA", "cca": "CCA",
    "deferred_revenue": "PCA", "pca": "PCA",
}


def _get(raw: Mapping[str, Any], *names: str, default: Any = "") -> Any:
    for name in names:
        value = raw.get(name)
        if value not in (None, ""):
            return value
    return default


def _normal_token(value: Any) -> str:
    return str(value or "").strip().lower().replace("_", "-").replace(" ", "-")


_MONTHLY_TOKENS = {"monthly", "month", "mensuel", "mensuelle", "mois", "m"}


def is_pca_candidate(document: PennylaneDocument | Mapping[str, Any]) -> bool:
    """Retourne vrai pour une facture client explicitement non mensuelle.

    Une PCA ne doit pas être déduite de toute facture client. La règle métier
    utilise donc uniquement la périodicité fournie par Pennylane (annual,
    semi-annual, quarterly, etc.) ou un type explicitement différé.
    """
    raw = dict(document.raw) if isinstance(document, PennylaneDocument) else dict(document)
    endpoint = str(raw.get("_pennylane_endpoint", "")).strip().lower().lstrip("/")
    value = document.document_type if isinstance(document, PennylaneDocument) else _get(
        raw, "document_type", "document_kind", "invoice_type", "type", "kind", "nature", "category"
    )
    normalized = _normal_token(value)
    if TYPE_ALIASES.get(normalized) == "PCA":
        return True
    customer = endpoint in {"customer_documents", "customer_invoices", "customer_invoice"}
    customer = customer or TYPE_ALIASES.get(normalized) == "FAE"
    if not customer:
        return False
    periodicity = _get(raw, "billing_mode", "billing_frequency", "frequency", "periodicity", "recurrence",
                        "billing_period", "invoice_period", "service_period")
    if isinstance(periodicity, Mapping):
        periodicity = _get(periodicity, "code", "name", "frequency", "periodicity")
    token = _normal_token(periodicity)
    return bool(token) and token not in _MONTHLY_TOKENS


def target_type(document: PennylaneDocument | Mapping[str, Any]) -> str | None:
    raw = dict(document.raw) if isinstance(document, PennylaneDocument) else dict(document)
    endpoint = str(raw.get("_pennylane_endpoint", "")).strip().lower()
    endpoint = endpoint.lstrip("/").replace("-", "_")
    value = document.document_type if isinstance(document, PennylaneDocument) else _get(
        raw, "document_type", "document_kind", "invoice_type", "type", "kind", "nature", "category"
    )
    normalized = str(value).strip().lower().replace("-", "_").replace(" ", "_")
    mapped = TYPE_ALIASES.get(normalized)
    if mapped:
        return mapped
    if endpoint in {"customer_documents", "customer_invoices", "customer_invoice"}:
        return "FAE"
    if endpoint in {"supplier_documents", "supplier_invoices", "supplier_invoice"}:
        return "FNP"
    # Certaines réponses Pennylane utilisent le type générique ``invoice``.
    # La présence d'un client ou d'un fournisseur permet alors de déterminer
    # le sens sans classer arbitrairement la pièce.
    if normalized in {"invoice", "bill", "document"}:
        customer = _get(raw, "customer_name", "customer", "client")
        supplier = _get(raw, "supplier_name", "supplier", "vendor")
        if customer not in (None, "") and supplier in (None, ""):
            return "FAE"
        if supplier not in (None, "") and customer in (None, ""):
            return "FNP"
    return None


def map_documents(documents: Iterable[PennylaneDocument | Mapping[str, Any]], cutoff_type: str,
                  *, closing_date: date | None = None, known_accounts: Iterable[str] | None = None) -> tuple[pd.DataFrame, list[str]]:
    """Retourne les lignes compatibles avec une grille et les avertissements."""
    cutoff_type = cutoff_type.upper()
    if cutoff_type not in {"PCA", "FAE", "AAE", "CCA", "FNP"}:
        raise ValueError(f"Type de cut-off inconnu : {cutoff_type}.")
    rows: list[dict[str, Any]] = []
    warnings: list[str] = []
    allowed_accounts = {str(value).strip() for value in (known_accounts or ()) if str(value).strip()}
    for number, document in enumerate(documents, start=1):
        raw = dict(document.raw) if isinstance(document, PennylaneDocument) else dict(document)
        kind = target_type(document)
        # Les PCA sont repérées à partir de la périodicité de facturation
        # Pennylane. Les FAE restent disponibles dans leur module manuel.
        if cutoff_type == "PCA" and is_pca_candidate(document):
            kind = "PCA"
        if kind != cutoff_type:
            continue
        source_id = _get(raw, "id", "uuid", default=getattr(document, "id", number))
        source = f"Pennylane : {source_id}"
        unknown = sorted(set(raw) - SOURCE_FIELDS)
        if unknown:
            warnings.append(f"Document {source} : champs source non mappés : {', '.join(unknown)}.")
        amount = document.amount if isinstance(document, PennylaneDocument) else _get(raw, "amount", "total", "total_amount")
        common = {"Source": source, "Ligne fichier": number}
        amount_check = _as_amount(amount)
        if amount in (None, "") or amount_check is None:
            warnings.append(f"Document {source} sans montant HT exploitable.")
        else:
            amount = amount_check
        account = _get(raw, "account_number", "account")
        if allowed_accounts and account not in allowed_accounts:
            warnings.append(f"Document {source} : compte {account or '(vide)'} absent du référentiel autorisé.")
        invoice_date = _as_date(_get(raw, "invoice_date", "date", "issued_at"))
        if _get(raw, "invoice_date", "date", "issued_at") not in (None, "") and invoice_date is None:
            warnings.append(f"Document {source} : date invalide.")
        if closing_date is not None and invoice_date is not None and invoice_date.date() > closing_date:
            warnings.append(f"Document {source} : date postérieure à la clôture {closing_date.isoformat()}.")
        if cutoff_type in {"FAE", "AAE"}:
            rows.append({**common, "Client": _get(raw, "customer_name", "client", "customer"),
                "Libellé facture": _get(raw, "label", "description", "invoice_number", default=source),
                "Montant HT": amount, "Code analytique": _get(raw, "analytic_code", "analytical_axis", "analytic"),
                "TVA %": _get(raw, "vat_rate", "tax_rate", default=20), "N° compte": _get(raw, "account_number", "account", default="706"),
                "Date début": _get(raw, "start_date", "date"), "Date fin": _get(raw, "end_date", "date"),
                "Raisons": "Import Pennylane", "Actions": ""})
        elif cutoff_type == "PCA":
            rows.append({**common, "Client": _get(raw, "customer_name", "client", "customer"),
                "N° facture": _get(raw, "invoice_number", "number", default=source), "Montant HT": amount,
                "Code analytique": _get(raw, "analytic_code", "analytical_axis", "analytic"),
                "Date début": _get(raw, "start_date", "date"), "Date fin": _get(raw, "end_date", "date"),
                "Compte": _get(raw, "account_number", "account", default="706")})
        elif cutoff_type == "CCA":
            rows.append({**common, "Date facture": _get(raw, "invoice_date", "date"),
                "Fournisseur": _get(raw, "supplier_name", "supplier", "vendor"), "Date début": _get(raw, "start_date", "date"),
                "Date fin": _get(raw, "end_date", "date"), "N° compte": _get(raw, "account_number", "account", default=""),
                "Montant HT": amount, "Analytique": _get(raw, "analytic_code", "analytical_axis", "analytic"), "Note": "Import Pennylane"})
        else:
            rows.append({**common, "Description": _get(raw, "description", "label", default=source),
                "N° compte": _get(raw, "account_number", "account", default=""),
                "Code analytique": _get(raw, "analytic_code", "analytical_axis", "analytic"), "Calcul HT": "",
                "Montant HT": amount, "Taux TVA (%)": _get(raw, "vat_rate", "tax_rate", default=20),
                "TVA forcée": "", "TVA": "", "TTC": "", "Note": "Import Pennylane"})
    frame = pd.DataFrame(rows)
    columns = list(MODULE_COLUMNS[cutoff_type])
    if not frame.empty:
        frame = frame.reindex(columns=list(dict.fromkeys([*columns, *frame.columns])))
    else:
        frame = pd.DataFrame(columns=columns)
    return frame, warnings


__all__ = ["MODULE_COLUMNS", "TYPE_ALIASES", "is_pca_candidate", "map_documents", "target_type"]
