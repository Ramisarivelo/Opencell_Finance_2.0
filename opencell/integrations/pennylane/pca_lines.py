"""Lignes Customer invoice et mapping PCA en lecture seule.

Le PCA se détermine au niveau de la **ligne de facture**, jamais au niveau du
document. La collection `/customer_invoices` ne contient pas les lignes : il
faut suivre le lien `invoice_lines.url` ou appeler
`/customer_invoices/<id>/invoice_lines`, dont la réponse paginée expose
`items`, `has_more` et `next_cursor`.

Règles appliquées :

- seules les factures client sont traitées ; les pièces fournisseur, les
  brouillons et les factures postérieures à la clôture sont écartés avec motif ;
- le montant ligne est lu dans les champs HT de ligne
  (`currency_amount_before_tax` en tête). `amount` (TTC) et le total du
  document ne sont jamais recopiés ;
- le client et la règle d'abonnement sont résolus par appel dédié avec cache ;
  une périodicité mensuelle exclut la ligne, une période de service lisible
  sur la ligne prime ;
- aucune valeur n'est inventée : client, montant, période ou compte absents
  deviennent une quarantaine ou un avertissement agrégé.
"""
from __future__ import annotations

import time
from collections import Counter
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any
from urllib.parse import urlparse

import pandas as pd

from opencell.cutoff.parsing import parse_amount, parse_date

from .errors import PennylaneAPIError
from .pca_filter import apply_pca_filter
from .pca_period_parser import parse_pca_line

AMOUNT_FIELDS = ("currency_amount_before_tax", "amount_before_tax", "amount_excl_tax",
                 "line_amount_excl_tax", "net_amount")
ANALYTIC_FIELDS = ("analytic_code", "analytic", "analytical_axis", "analytic_axis_id", "axis")
ACCOUNT_FIELDS = ("account_number", "account", "product_account")
INVOICE_FIELDS = ("invoice_number", "number", "invoice_reference")
CUSTOMER_FIELDS = ("customer_name", "client_name", "customer_label")
EMBEDDED_LINE_KEYS = ("invoice_lines", "invoiceLines", "invoicelines", "lines", "items")
PAGE_KEYS = ("items", "data", "results", "lines")
RULE_KEYS = ("recurring_rule", "billing_recurring_rule", "recurrence", "billing_rule")
RULE_TYPE_KEYS = ("rule_type", "frequency", "interval_type")
DEFAULT_ACCOUNT = "706"
MAX_LINE_PAGES = 50


@dataclass(frozen=True)
class PcaMappingResult:
    """Lignes PCA éligibles, avertissements agrégés et pistes d'audit."""

    frame: pd.DataFrame
    warnings: tuple[str, ...] = ()
    counts: dict[str, int] = field(default_factory=dict)
    audit: dict[str, Any] = field(default_factory=dict)


def _text(value: Any) -> str:
    if value in (None, "") or isinstance(value, (Mapping, list)):
        return ""
    return str(value).strip()


def _field(row: Mapping[str, Any], names: Iterable[str]) -> str:
    for name in names:
        value = row.get(name)
        if isinstance(value, Mapping):
            for key in ("number", "code", "value", "label", "name"):
                if value.get(key) not in (None, ""):
                    return str(value[key]).strip()
            continue
        text = _text(value)
        if text:
            return text
    return ""


def _link_id(value: Any) -> str:
    if isinstance(value, Mapping):
        for key in ("id", "uuid"):
            if value.get(key) not in (None, ""):
                return str(value[key]).strip()
        return ""
    return _text(value)


def _items(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [dict(row) for row in payload if isinstance(row, Mapping)]
    if isinstance(payload, Mapping):
        for key in PAGE_KEYS:
            value = payload.get(key)
            if isinstance(value, list):
                return [dict(row) for row in value if isinstance(row, Mapping)]
    return []


def _next_cursor(payload: Any) -> str | None:
    if not isinstance(payload, Mapping):
        return None
    cursor = payload.get("next_cursor")
    if cursor in (None, ""):
        following = payload.get("next")
        if isinstance(following, Mapping):
            cursor = following.get("cursor")
        elif isinstance(following, str):
            cursor = following
    return str(cursor) if cursor not in (None, "") else None


def _endpoint_path(link: Any, base_url: str) -> str:
    """Convertit l'URL absolue de lien Pennylane en chemin interne au client."""
    text = _text(link)
    if not text:
        return ""
    base = (base_url or "").rstrip("/")
    if base and text.startswith(base):
        text = text[len(base):]
    elif "://" in text:
        text = urlparse(text).path
    return text if text.startswith("/") else ""


def _get(client: Any, path: str, *, params: Mapping[str, Any] | None = None,
         retries: int = 3) -> Any:
    """GET avec reprise dédiée sur la limite d'appels (HTTP 429)."""
    delay = 0.5
    for attempt in range(retries + 1):
        try:
            return client.get(path, params=params)
        except PennylaneAPIError as exc:
            if exc.status_code != 429 or attempt >= retries:
                raise
            time.sleep(delay)
            delay *= 2
    return None


def _embedded_lines(raw: Mapping[str, Any]) -> list[dict[str, Any]]:
    for key in EMBEDDED_LINE_KEYS:
        value = raw.get(key)
        if isinstance(value, list):
            return [dict(row) for row in value if isinstance(row, Mapping)]
        if isinstance(value, Mapping):
            for nested in PAGE_KEYS:
                if isinstance(value.get(nested), list):
                    return [dict(row) for row in value[nested] if isinstance(row, Mapping)]
    return []


def _paged_lines(client: Any, path: str, *, retries: int = 3) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    cursor: str | None = None
    seen: set[str] = set()
    for _ in range(MAX_LINE_PAGES):
        payload = _get(client, path, params={"cursor": cursor} if cursor else None, retries=retries)
        page = _items(payload)
        rows.extend(page)
        cursor = _next_cursor(payload)
        if not cursor or not page or cursor in seen:
            break
        seen.add(cursor)
    return rows


def fetch_invoice_lines(client: Any, raw: Mapping[str, Any], *, retries: int = 3) -> tuple[list[dict[str, Any]], str]:
    """Retourne les lignes de facture et un motif d'échec vide en cas de succès."""
    embedded = _embedded_lines(raw)
    if embedded:
        return embedded, ""
    base_url = str(getattr(getattr(client, "settings", None), "base_url", "") or "")
    paths: list[str] = []
    link = raw.get("invoice_lines")
    if isinstance(link, Mapping):
        link = link.get("url")
    path = _endpoint_path(link, base_url)
    if path:
        paths.append(path)
    identifier = _text(raw.get("id"))
    if identifier:
        paths.append(f"/customer_invoices/{identifier}/invoice_lines")
    if not paths:
        return [], "aucun lien de lignes de facture"
    last_failure = "réponse sans ligne"
    for candidate in paths:
        try:
            rows = _paged_lines(client, candidate, retries=retries)
        except PennylaneAPIError as exc:
            last_failure = f"HTTP {exc.status_code}" if exc.status_code else str(exc)
            continue
        if rows:
            return rows, ""
        last_failure = "réponse sans ligne"
    return [], last_failure


def _rule_payload(payload: Any) -> dict[str, Any] | None:
    if not isinstance(payload, Mapping):
        return None
    data = payload.get("data")
    source = data if isinstance(data, Mapping) else payload
    blocks = [source]
    for key in RULE_KEYS:
        value = source.get(key)
        if isinstance(value, Mapping):
            blocks.append(value)
    for block in blocks:
        rule_type = next((_text(block.get(name)) for name in RULE_TYPE_KEYS if _text(block.get(name))), "")
        if not rule_type:
            continue
        interval = block.get("interval")
        if interval in (None, ""):
            interval = 1
        try:
            interval = max(1, int(interval))
        except (TypeError, ValueError):
            return None
        return {"rule_type": rule_type, "interval": interval}
    return None


def _subscription_rule(client: Any, subscription: Any, cache: dict[str, dict[str, Any] | None],
                       failures: Counter) -> dict[str, Any] | None:
    if subscription in (None, ""):
        return None
    if isinstance(subscription, Mapping) and not subscription.get("url"):
        rule = _rule_payload(subscription)
        if rule is not None:
            return rule
    identifier = _link_id(subscription)
    if not identifier:
        return None
    if identifier in cache:
        return cache[identifier]
    rule: dict[str, Any] | None = None
    try:
        rule = _rule_payload(_get(client, f"/billing_subscriptions/{identifier}"))
    except PennylaneAPIError as exc:
        failures[f"abonnement HTTP {exc.status_code}"] += 1
    except Exception:
        failures["abonnement inaccessible"] += 1
    cache[identifier] = rule
    return rule


def _customer_name(client: Any, customer: Any, known: str, cache: dict[str, str],
                   failures: Counter) -> str:
    if known:
        return known
    if _text(customer) and not isinstance(customer, Mapping):
        return _text(customer)
    identifier = _link_id(customer)
    if not identifier:
        return ""
    if identifier in cache:
        return cache[identifier]
    name = ""
    try:
        payload = _get(client, f"/customers/{identifier}")
        name = _field(payload if isinstance(payload, Mapping) else {}, ("name", "label", "company_name"))
    except PennylaneAPIError as exc:
        failures[f"client HTTP {exc.status_code}"] += 1
    except Exception:
        failures["client inaccessible"] += 1
    cache[identifier] = name
    return name


def _is_customer_document(document: Any, raw: Mapping[str, Any]) -> bool:
    endpoint = _text(raw.get("_pennylane_endpoint")).lower()
    if endpoint == "supplier_documents":
        return False
    document_type = _text(getattr(document, "document_type", "") or raw.get("document_type")
                          or raw.get("type") or raw.get("kind")).lower()
    if "supplier" in document_type or document_type in {"expense", "purchase"}:
        return False
    return True


def _scope_reason(raw: Mapping[str, Any], closing_date: date | None) -> str:
    """Motif d'écart d'une facture client au regard de la clôture."""
    if raw.get("draft") is True or _text(raw.get("status")).lower() == "draft":
        return "brouillon"
    if closing_date is None:
        return ""
    try:
        issued = parse_date(raw.get("date") or raw.get("invoice_date") or raw.get("issued_at"))
    except ValueError:
        issued = None
    if issued is not None and issued > closing_date:
        return "postérieure à la clôture"
    return ""


def build_candidate_rows(document: Any, lines: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Construit une candidat par ligne de facture, sans période ni agrégation."""
    raw_document = dict(getattr(document, "raw", None) or {})
    document_id = _text(getattr(document, "id", "")) or _text(raw_document.get("id"))
    account = _field(raw_document, ACCOUNT_FIELDS)
    customer_id = _link_id(raw_document.get("customer"))
    customer_name = _field(raw_document, CUSTOMER_FIELDS)
    subscription = raw_document.get("billing_subscription")
    rows: list[dict[str, Any]] = []
    for index, line in enumerate(lines, 1):
        line_id = _text(line.get("id")) or str(index)
        line_account = _field(line, ACCOUNT_FIELDS) or account
        amount_field = next((name for name in AMOUNT_FIELDS if line.get(name) not in (None, "")), "")
        rows.append({
            "Client": customer_name,
            "N° facture": _field(raw_document, INVOICE_FIELDS) or document_id,
            "Montant HT": None,
            "Code analytique": _field(line, ANALYTIC_FIELDS) or _field(raw_document, ANALYTIC_FIELDS),
            "Date début": None,
            "Date fin": None,
            "Compte": line_account,
            "Source": f"Pennylane : {document_id} / ligne {line_id}",
            "Ligne fichier": index,
            "label": line.get("label"),
            "description": line.get("description"),
            "invoicelines_detailslabel": line.get("invoicelines_detailslabel"),
            "imputation_dates": line.get("imputation_dates"),
            "billing_recurring_rule": None,
            "PCA_Document_ID": document_id,
            "PCA_Line_ID": line_id,
            "PCA_Customer_ID": customer_id,
            "PCA_Subscription_ID": subscription,
            "PCA_Amount_Source_Field": amount_field,
            "PCA_Amount_Raw": line.get(amount_field) if amount_field else None,
            "PCA_Default_Account": not line_account,
        })
    return rows


def _amount_of(row: Mapping[str, Any]) -> Decimal | None:
    try:
        return parse_amount(row.get("PCA_Amount_Raw"))
    except ValueError:
        return None


def _prepare(rows: Iterable[dict[str, Any]]) -> None:
    for row in rows:
        if row.get("Montant HT") in (None, ""):
            row["Montant HT"] = _amount_of(row)
        if not str(row.get("Compte") or "").strip():
            row["Compte"] = DEFAULT_ACCOUNT


def enrich_pca_rows(client: Any, rows: list[dict[str, Any]], *,
                    on_progress: Callable[..., None] | None = None) -> tuple[list[dict[str, Any]], Counter, Counter]:
    """Résout la règle d'abonnement et le client, seulement quand il le faut."""
    failures: Counter = Counter()
    lookups: Counter = Counter()
    rule_cache: dict[str, dict[str, Any] | None] = {}
    name_cache: dict[str, str] = {}

    rules_needed: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if parse_pca_line(row)["PCA_Period_Status"] != "recognized":
            rules_needed.setdefault(str(row.get("PCA_Document_ID") or ""), []).append(row)
    total = len(rules_needed)
    for step, group in enumerate(rules_needed.values(), 1):
        if on_progress is not None:
            on_progress(step, total, "abonnements")
        lookups["abonnements"] += 1
        rule = _subscription_rule(client, group[0].get("PCA_Subscription_ID"), rule_cache, failures)
        if rule is not None:
            for row in group:
                row["billing_recurring_rule"] = dict(rule)

    clients_needed: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        parsed = parse_pca_line(row)
        if parsed["PCA_Period_Status"] == "recognized" and parsed["PCA_Periodicity"] != "monthly" and not row.get("Client"):
            clients_needed.setdefault(str(row.get("PCA_Document_ID") or ""), []).append(row)
    total = len(clients_needed)
    for step, group in enumerate(clients_needed.values(), 1):
        if on_progress is not None:
            on_progress(step, total, "clients")
        lookups["clients"] += 1
        name = _customer_name(client, {"id": group[0].get("PCA_Customer_ID")}, str(group[0].get("Client") or ""),
                              name_cache, failures)
        if name:
            for row in group:
                row["Client"] = name
    return rows, lookups, failures


def _with_period_dates(row: Mapping[str, Any]) -> dict[str, Any]:
    """Reporte les bornes calculées sur les colonnes de la grille PCA."""
    enriched = dict(row)
    if enriched.get("Date début") in (None, ""):
        enriched["Date début"] = enriched.get("PCA_Date_Debut")
    if enriched.get("Date fin") in (None, ""):
        enriched["Date fin"] = enriched.get("PCA_Date_Fin")
    return enriched


def map_pca_invoice_lines(rows: Iterable[Mapping[str, Any]]) -> PcaMappingResult:
    """Classe les lignes et construit la grille PCA éligible."""
    prepared = [dict(row) for row in rows]
    _prepare(prepared)
    filtered = apply_pca_filter(prepared)
    eligible = [_with_period_dates(row) for row in filtered.eligible_rows]
    frame = pd.DataFrame(eligible)
    counts = {
        "lines": len(filtered.all_rows),
        "eligible": len(filtered.eligible_rows),
        "monthly_excluded": len(filtered.excluded_rows),
        "quarantine": len(filtered.quarantine_rows),
    }
    quarantine_reasons = Counter(str(row.get("PCA_Eligibility_Reason") or "") for row in filtered.quarantine_rows)
    period_sources = Counter(str(row.get("PCA_Period_Source") or "") for row in filtered.all_rows)
    custom = sum(1 for row in eligible if row.get("PCA_Periodicity") == "custom")
    without_analytic = sum(1 for row in eligible if not str(row.get("Code analytique") or "").strip())
    default_account = sum(1 for row in filtered.all_rows if row.get("PCA_Default_Account"))
    conflicts = sum(1 for row in filtered.all_rows if row.get("PCA_Period_Conflict"))
    counts.update({"custom": custom, "without_analytic": without_analytic,
                   "default_account": default_account, "conflicts": conflicts})
    warnings: list[str] = []
    if filtered.excluded_rows:
        warnings.append(f"{counts['monthly_excluded']} ligne(s) mensuelle(s) exclue(s) du PCA.")
    if filtered.quarantine_rows:
        detail = ", ".join(f"{reason} ({count})" for reason, count in quarantine_reasons.most_common() if reason)
        warnings.append(f"{counts['quarantine']} ligne(s) PCA en quarantaine"
                        + (f" : {detail}." if detail else "."))
    if custom:
        warnings.append(f"{custom} ligne(s) à période non calendaire (custom) retenue(s) : "
                        "confirmer la durée avec la comptabilité.")
    if default_account:
        warnings.append(f"{default_account} ligne(s) sans compte produit : {DEFAULT_ACCOUNT} retenu par défaut.")
    if conflicts:
        warnings.append(f"{conflicts} ligne(s) où la période de ligne contredit la périodicité "
                        "de l'abonnement facturé.")
    if without_analytic:
        warnings.append(f"{without_analytic} ligne(s) éligible(s) sans code analytique "
                        "(facultatif pour le PCA).")
    return PcaMappingResult(
        frame=frame,
        warnings=tuple(warnings),
        counts=counts,
        audit={"quarantine_reasons": dict(quarantine_reasons), "period_sources": dict(period_sources)},
    )


def extract_pca_rows(client: Any, documents: Iterable[Any], *,
                     closing_date: date | None = None,
                     on_progress: Callable[..., None] | None = None) -> PcaMappingResult:
    """Lit les lignes Customer invoice et retourne la grille PCA éligible."""
    document_list = list(documents)
    counts: Counter = Counter()
    skip_reasons: Counter = Counter()
    line_failures: Counter = Counter()
    ref_failures: Counter = Counter()
    candidates: list[dict[str, Any]] = []
    total = len(document_list)
    for step, document in enumerate(document_list, 1):
        if on_progress is not None:
            on_progress(step, total, "lignes")
        raw = dict(getattr(document, "raw", None) or {})
        if not _is_customer_document(document, raw):
            skip_reasons["pièce non client"] += 1
            continue
        reason = _scope_reason(raw, closing_date)
        if reason:
            skip_reasons[reason] += 1
            continue
        lines, failure = fetch_invoice_lines(client, raw)
        if not lines:
            counts["documents_without_lines"] += 1
            line_failures[failure or "réponse sans ligne"] += 1
            continue
        counts["documents_with_lines"] += 1
        candidates.extend(build_candidate_rows(document, lines))

    rows, lookups, ref_failures = enrich_pca_rows(client, candidates, on_progress=on_progress)
    result = map_pca_invoice_lines(rows)
    counts.update(result.counts)
    counts.update({"documents": total, "skipped": sum(skip_reasons.values()),
                   "skipped_draft": skip_reasons.get("brouillon", 0),
                   "skipped_after_closing": skip_reasons.get("postérieure à la clôture", 0),
                   "customer_lookups": lookups.get("clients", 0),
                   "subscription_lookups": lookups.get("abonnements", 0)})

    warnings: list[str] = []
    if skip_reasons:
        detail = ", ".join(f"{reason} ({count})" for reason, count in skip_reasons.most_common())
        warnings.append(f"{counts['skipped']} facture(s) client(s) écartée(s) avant lecture des lignes : {detail}.")
    if counts.get("documents_without_lines"):
        detail = ", ".join(f"{reason} ({count})" for reason, count in line_failures.most_common())
        warnings.append(f"{counts['documents_without_lines']} facture(s) client(s) sans ligne de facture "
                        "récupérable" + (f" : {detail}." if detail else "."))
    if ref_failures:
        detail = ", ".join(f"{reason} ({count})" for reason, count in ref_failures.most_common())
        warnings.append(f"Référentiels partiellement illisibles : {detail}.")
    warnings.extend(result.warnings)
    return PcaMappingResult(
        frame=result.frame,
        warnings=tuple(warnings),
        counts=dict(counts),
        audit={
            **result.audit,
            "skip_reasons": dict(skip_reasons),
            "line_failures": dict(line_failures),
            "ref_failures": dict(ref_failures),
            "lookups": dict(lookups),
        },
    )


__all__ = ["AMOUNT_FIELDS", "PcaMappingResult", "build_candidate_rows", "enrich_pca_rows",
           "extract_pca_rows", "fetch_invoice_lines", "map_pca_invoice_lines"]
