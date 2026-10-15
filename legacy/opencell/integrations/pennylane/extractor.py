"""Extraction Pennylane en lecture seule."""
from __future__ import annotations

from typing import Any, Mapping
from datetime import date
import json
import re


def filter_invoice_month(rows, month):
    """Préfiltre des en-têtes, sans lire les lignes ni déduire le mois d'une autre date."""
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
        raise ValueError("Mois du numéro de facture attendu au format AAAA-MM.")
    target = month.replace("-", "")
    retained, unrecognized = [], []
    outside = 0
    for row in rows:
        number = str(row.get("invoice_number") or row.get("number") or "").strip()
        tokens = re.findall(r"(?:^|[-_/])((?:19|20)\d{2}(?:0[1-9]|1[0-2]))(?=[-_/]|$)", number)
        if len(tokens) != 1:
            unrecognized.append({"id": str(row.get("id") or ""), "numero": number,
                                 "motif": "Numéro absent, mois non reconnu ou ambigu"})
        elif tokens[0] == target:
            retained.append(row)
        else:
            outside += 1
    return retained, {"month": month, "examined": len(rows), "retained": len(retained),
                      "outside_month": outside, "unrecognized": unrecognized}

from .client import PennylaneClient
from .cutoff_config import CUTOFF_MODULES, CutoffPennylaneConfig
from .errors import PennylaneAPIError
from .schemas import ExtractionSnapshot, ValidationIssue, validate_extraction


class PennylaneExtractor:
    """Récupère les référentiels et pièces nécessaires au cut-off."""

    ENDPOINTS = {
        "journals": "/journals",
        "accounts": "/ledger_accounts",
        "supplier_documents": "/supplier_invoices",
        "customer_documents": "/customer_invoices",
    }

    def __init__(self, client: PennylaneClient, *, page_size: int = 100, max_pages: int = 100) -> None:
        if page_size <= 0 or max_pages <= 0:
            raise ValueError("page_size et max_pages doivent être positifs.")
        self.client = client
        self.page_size = page_size
        self.max_pages = max_pages

    def _all(self, path: str, *, params: Mapping[str, Any] | None = None) -> list[Mapping[str, Any]]:
        """Récupère toutes les pages sans modifier Pennylane.

        Les réponses Pennylane peuvent exposer ``data``, ``items`` ou
        ``results`` et un curseur dans ``next_cursor`` ou ``next.cursor``.
        Une page vide termine toujours la boucle pour éviter une répétition.
        """
        query = dict(params or {})
        query.setdefault("limit", self.page_size)
        result: list[Mapping[str, Any]] = []
        seen_cursors: set[str] = set()
        for _ in range(self.max_pages):
            payload = self.client.get(path, params=query)
            if isinstance(payload, list):
                page = [row for row in payload if isinstance(row, Mapping)]
                result.extend(page)
                break
            if not isinstance(payload, Mapping):
                break
            items = payload.get("data", payload.get("items", payload.get("results", [])))
            page = [row for row in items if isinstance(row, Mapping)] if isinstance(items, list) else []
            result.extend(page)
            next_cursor = payload.get("next_cursor")
            next_data = payload.get("next")
            if isinstance(next_data, Mapping):
                next_cursor = next_cursor or next_data.get("cursor")
            if isinstance(next_data, str) and next_data:
                next_cursor = next_cursor or next_data
            if not next_cursor or not page or str(next_cursor) in seen_cursors:
                break
            seen_cursors.add(str(next_cursor))
            query["cursor"] = str(next_cursor)
        return result

    @staticmethod
    def _filter_module(rows: list[Mapping[str, Any]], module: str | None) -> tuple[list[Mapping[str, Any]], bool]:
        """Filtre localement quand les données portent une indication de module.

        Si Pennylane ne fournit pas ce champ, les lignes sont conservées et le
        booléen indique que le filtre ne pouvait pas être appliqué sans
        inventer une règle de mapping (celle-ci relève de la tâche 5).
        """
        if not module:
            return rows, True
        normalized = module.strip().upper()
        if normalized not in CUTOFF_MODULES:
            raise ValueError(f"Module de cut-off inconnu : {module!r}.")
        candidates = ("module", "cutoff_module", "source_module")
        present = next((name for name in candidates if any(row.get(name) not in (None, "") for row in rows)), None)
        if present is None:
            return rows, False
        filtered = [row for row in rows if str(row.get(present, "")).strip().upper() in {normalized, normalized.lower()}]
        return filtered, True

    def extract(self, *, company_id: str | None = None, period_start: str | None = None,
                period_end: str | None = None, module: str | None = None,
                config: CutoffPennylaneConfig | None = None,
                customer_invoice_start_date: str | None = None, customers_only: bool = False,
                customer_invoice_number_month: str | None = None) -> tuple[ExtractionSnapshot, list[ValidationIssue]]:
        """Extrait les quatre collections et les valide sans modifier Pennylane."""
        if config is not None:
            config.validate_for_extraction()
            if company_id and str(company_id) != config.company_id:
                raise ValueError("company_id ne correspond pas à la configuration du cut-off.")
            company_id = config.company_id
            period_start = period_start or (config.search_start.isoformat() if config.search_start else None)
            period_end = period_end or (config.search_end.isoformat() if config.search_end else None)
            module = module or config.module
        start = date.fromisoformat(customer_invoice_start_date) if customer_invoice_start_date else None
        if customer_invoice_number_month:
            filter_invoice_month([], customer_invoice_number_month)
        company = company_id or self.client.settings.company_id
        if not company:
            raise ValueError("company_id est requis pour l'extraction Pennylane.")
        # Un Company token est déjà borné à ``company``. Le paramètre
        # company_id est réservé aux contextes qui le documentent et peut
        # provoquer HTTP 400 sur les endpoints de ledger.
        params: dict[str, Any] = {}
        if period_start:
            params["start_date"] = period_start
        if period_end:
            params["end_date"] = period_end
        # Un Company token est déjà lié à une seule société : /companies peut
        # donc répondre 404. /me donne le contexte de la société du token.
        profile = self.client.get("/me")
        company_row = profile.get("company", profile) if isinstance(profile, Mapping) else {}
        raw = {"companies": [company_row]}
        raw_metadata = {"company": company_row, "period_start": period_start, "period_end": period_end, "module": module}
        api_issues: list[ValidationIssue] = []
        raw_metadata['customer_invoice_start_date'] = customer_invoice_start_date
        for name, path in self.ENDPOINTS.items():
            if customers_only and name != 'customer_documents':
                raw[name] = []
                continue
            try:
                query = params
                if name == 'customer_documents' and customer_invoice_number_month:
                    # Le numéro fait foi pour ce périmètre. Aucun filtre sur la date
                    # d'émission : elle peut différer du mois encodé dans le numéro.
                    query = {}
                elif name == 'customer_documents' and start:
                    # Filtre serveur avant toute lecture des lignes et catégories.
                    query = {'filter': json.dumps([{'field': 'date', 'operator': 'gteq',
                                                   'value': start.isoformat()}])}
                rows = self._all(path, params=query)
                if name == 'customer_documents' and customer_invoice_number_month:
                    rows, report = filter_invoice_month(rows, customer_invoice_number_month)
                    raw_metadata['invoice_number_filter'] = report
                    if report['unrecognized']:
                        api_issues.append(ValidationIssue('warning', 'INVOICE_NUMBER_UNRECOGNIZED',
                            f"{len(report['unrecognized'])} numéro(s) non reconnu(s), exclus avant lecture des détails ; consulter le rapport.", field=name))
                elif name == 'customer_documents' and start:
                    retained, rejected = [], 0
                    for row in rows:
                        try:
                            issued = date.fromisoformat(str(row.get('date') or ''))
                        except ValueError:
                            rejected += 1
                            continue
                        if issued >= start:
                            retained.append(row)
                        else:
                            rejected += 1
                    rows = retained
                    if rejected:
                        api_issues.append(ValidationIssue('warning', 'INVOICE_YEAR_FILTER',
                            f'{rejected} facture(s) hors période ou sans date valide exclue(s) avant lecture des détails.',
                            field=name))
                # Les endpoints fournisseur/client peuvent renvoyer un type
                # générique ``invoice``. On conserve l'origine pour que le
                # mapping FAE/FNP ne dépende pas d'un libellé instable.
                endpoint_rows = []
                for row in rows:
                    enriched = dict(row)
                    enriched.setdefault("_pennylane_endpoint", name)
                    endpoint_rows.append(enriched)
                rows = endpoint_rows
                if name in {"supplier_documents", "customer_documents"} and module:
                    rows, module_known = self._filter_module(rows, module)
                    if not module_known:
                        api_issues.append(ValidationIssue(
                            "warning", "MODULE_FILTER_UNAVAILABLE",
                            f"Le module {module} n’est pas porté par les données de {path}; lignes conservées.",
                            field=name,
                        ))
                raw[name] = rows
            except PennylaneAPIError as exc:
                raw[name] = []
                code = "API_FORBIDDEN" if exc.status_code == 403 else "API_ERROR"
                api_issues.append(ValidationIssue(
                    "error", code, f"Endpoint {path} inaccessible (HTTP {exc.status_code}).",
                    field=name,
                ))
        raw["documents"] = [*raw.pop("supplier_documents", []), *raw.pop("customer_documents", [])]
        snapshot, issues = validate_extraction(raw, company_id=company)
        all_issues = [*api_issues, *issues]
        return ExtractionSnapshot(
            company_id=snapshot.company_id, module=module,
            period_start=period_start, period_end=period_end, raw_payload={**raw_metadata, **raw},
            companies=snapshot.companies, journals=snapshot.journals,
            accounts=snapshot.accounts, documents=snapshot.documents, issues=tuple(all_issues),
        ), all_issues


__all__ = ["PennylaneExtractor"]

