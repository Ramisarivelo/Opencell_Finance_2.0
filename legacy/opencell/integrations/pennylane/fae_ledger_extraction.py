"""Extraction FAE du guide Ledger Entry Lines : GET, audit et sélection atomique.

Ce service ne génère aucune écriture et ne qualifie pas la population comme FAE
métier certaine. La clôture et la restitution UI relèvent des tâches suivantes.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
import calendar
import json
from pathlib import Path
from typing import Any


class ExtractionFailure(Exception):
    pass


@dataclass
class FaeLedgerResult:
    complete: bool = False
    company_id: str = ''
    extracted_at_utc: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    rows: list[dict] = field(default_factory=list)
    raw_pages: list[dict] = field(default_factory=list)
    exclusions: list[dict] = field(default_factory=list)
    warnings: list[dict] = field(default_factory=list)
    errors: list[dict] = field(default_factory=list)
    source_count: int = 0
    scope: dict = field(default_factory=dict)

    def write_audit(self, path: str | Path) -> Path:
        """Écrit hors RAW un audit technique interne contenant les données sources."""
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(asdict(self), ensure_ascii=False, indent=2), encoding='utf-8')
        return target


def _identifier(value: Any) -> str:
    # Les identifiants API sont numériques ; ne jamais suivre une URL arbitraire.
    if isinstance(value, bool) or not str(value).isdigit():
        raise ExtractionFailure('REFERENCE_ID_INVALID')
    return str(value)


def _number(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except InvalidOperation:
        return None


class FaeLedgerExtractor:
    """Cache par extraction/société ; limites et doublons bloquent tout résultat partiel."""

    def __init__(self, client: Any, *, page_size: int = 100, max_pages: int = 500,
                 max_requests: int = 5000):
        if not 1 <= page_size <= 100 or max_pages < 1 or max_requests < 1:
            raise ValueError('Limites de lecture invalides')
        self.client = client
        self.page_size = page_size
        self.max_pages = max_pages
        self.max_requests = max_requests

    def extract(self, *, company_id: str) -> FaeLedgerResult:
        result = FaeLedgerResult(company_id=str(company_id), scope={
            'source': '/ledger_entry_lines', 'journal': 'SIT',
            'accounts': ['706', '44587'], 'debit': '0', 'date_rule': 'end_of_month',
            'period': 'all dates returned by API', 'max_pages_per_resource': self.max_pages,
            'max_requests': self.max_requests})
        cache: dict[str, Any] = {}
        request_count = 0

        def get(path, params=None):
            nonlocal request_count
            if request_count >= self.max_requests:
                raise ExtractionFailure('MAX_REQUESTS_REACHED')
            request_count += 1
            payload = self.client.get(path, params=params)
            result.raw_pages.append({'endpoint': path, 'params': deepcopy(params),
                                     'payload': deepcopy(payload)})
            return payload

        def listing(path, filters=None):
            params = {'limit': self.page_size}
            if filters:
                params['filter'] = json.dumps(filters)
            collected, cursors, ids = [], set(), set()
            for _ in range(self.max_pages):
                payload = get(path, dict(params))
                if (not isinstance(payload, dict) or not isinstance(payload.get('items'), list)
                        or type(payload.get('has_more')) is not bool):
                    raise ExtractionFailure('INVALID_PAGE_SCHEMA')
                for row in payload['items']:
                    if not isinstance(row, dict):
                        raise ExtractionFailure('INVALID_ROW_SCHEMA')
                    identifier = _identifier(row.get('id'))
                    if identifier in ids:
                        raise ExtractionFailure('DUPLICATE_ID')
                    ids.add(identifier)
                    collected.append(row)
                cursor = payload.get('next_cursor')
                if not payload['has_more']:
                    if cursor:
                        raise ExtractionFailure('INCONSISTENT_PAGINATION')
                    return collected
                if not payload['items'] or not isinstance(cursor, str) or not cursor:
                    raise ExtractionFailure('INCOMPLETE_PAGINATION')
                if cursor in cursors:
                    raise ExtractionFailure('REPEATED_CURSOR')
                cursors.add(cursor)
                params['cursor'] = cursor
            raise ExtractionFailure('MAX_PAGES_REACHED')

        def detail(resource, identifier):
            identifier = _identifier(identifier)
            path = f'/{resource}/{identifier}'
            if path not in cache:
                payload = get(path)
                if not isinstance(payload, dict) or str(payload.get('id')) != identifier:
                    raise ExtractionFailure('REFERENCE_MISMATCH')
                cache[path] = payload
            return cache[path]

        selected = []
        try:
            # Contrôle avant les GET métier, sans conserver de secret.
            company = self.client.get_current_company()
            if str(company.id) != str(company_id):
                raise ExtractionFailure('COMPANY_MISMATCH')
            journals = {str(j['id']): j for j in listing('/journals')}
            sit = [j for j in journals.values() if j.get('code') == 'SIT']
            if len(sit) > 1:
                raise ExtractionFailure('AMBIGUOUS_SIT_JOURNAL')
            if not sit:
                result.warnings.append({'code': 'SIT_JOURNAL_ABSENT'})
                result.complete = True
                return result
            groups = {str(g['id']): g for g in listing('/category_groups')}
            if not any(g.get('label') == 'Destination P&L' for g in groups.values()):
                result.warnings.append({'code': 'DESTINATION_PL_GROUP_ABSENT'})
            # Un même numéro peut correspondre à plusieurs IDs : tous sont conservés.
            accounts = listing('/ledger_accounts', [
                {'field': 'number', 'operator': 'in', 'value': ['706', '44587']}])
            account_ids = [a['id'] for a in accounts if str(a.get('number')) in {'706', '44587'}]
            result.scope['server_account_ids_count'] = len(account_ids)
            if not account_ids:
                result.warnings.append({'code': 'ELIGIBLE_ACCOUNTS_ABSENT'})
                result.complete = True
                return result
            source = listing('/ledger_entry_lines', [
                {'field': 'journal_id', 'operator': 'eq', 'value': sit[0]['id']},
                {'field': 'ledger_account_id', 'operator': 'in', 'value': account_ids}])
            result.source_count = len(source)
            for line in source:
                reasons = []
                journal_id = _identifier((line.get('journal') or {}).get('id'))
                journal = journals.get(journal_id)
                if journal is None:
                    journal = detail('journals', journal_id)
                if journal.get('code') != 'SIT':
                    reasons.append('JOURNAL_NOT_SIT')
                account = line.get('ledger_account') or {}
                number = account.get('number')
                if number is None:
                    number = detail('ledger_accounts', account.get('id')).get('number')
                if str(number) not in {'706', '44587'}:
                    reasons.append('ACCOUNT_NOT_ALLOWED')
                debit = _number(line.get('debit'))
                if debit is None:
                    reasons.append('DEBIT_INVALID')
                elif debit != 0:
                    reasons.append('DEBIT_NOT_ZERO')
                try:
                    raw_date = line.get('date')
                    if not isinstance(raw_date, str) or len(raw_date) != 10:
                        raise ValueError()
                    day = date.fromisoformat(raw_date)
                    if day.isoformat() != raw_date:
                        raise ValueError()
                    if day.day != calendar.monthrange(day.year, day.month)[1]:
                        reasons.append('DATE_NOT_END_OF_MONTH')
                except ValueError:
                    reasons.append('DATE_INVALID')
                if reasons:
                    result.exclusions.append({'line_id': line['id'], 'reasons': reasons})
                    continue
                entry = detail('ledger_entries', (line.get('ledger_entry') or {}).get('id'))
                members = entry.get('ledger_entry_lines')
                if not isinstance(members, list) or not any(str(x.get('id')) == str(line['id']) for x in members):
                    raise ExtractionFailure('ENTRY_LINE_JOIN_MISMATCH')
                categories = line.get('categories')
                if categories is None:
                    categories = listing(f"/ledger_entry_lines/{_identifier(line['id'])}/categories")
                if not isinstance(categories, list):
                    raise ExtractionFailure('INVALID_CATEGORIES_SCHEMA')
                labels = []
                for category in categories:
                    if not isinstance(category, dict):
                        raise ExtractionFailure('INVALID_CATEGORY_SCHEMA')
                    if 'label' not in category or 'category_group' not in category:
                        category = detail('categories', category.get('id'))
                    group_id = _identifier((category.get('category_group') or {}).get('id'))
                    group = groups.get(group_id)
                    if group is None:
                        group = detail('category_groups', group_id)
                    if group.get('label') == 'Destination P&L' and category.get('label'):
                        if category['label'] not in labels:
                            labels.append(category['label'])
                warnings = []
                if not labels:
                    warnings.append('DESTINATION_PL_CATEGORY_MISSING')
                if len(labels) > 1:
                    warnings.append('MULTIPLE_DESTINATION_PL_CATEGORIES')
                if not entry.get('label'):
                    warnings.append('ENTRY_LABEL_MISSING')
                if 'PCA' in str(entry.get('label', '')).upper():
                    warnings.append('BUSINESS_CLASSIFICATION_TO_VALIDATE')
                if _number(line.get('balance')) is None:
                    warnings.append('BALANCE_CONVENTION_UNVERIFIED')
                result.warnings.extend({'line_id': line['id'], 'code': w} for w in warnings)
                # Pas de crédit renommé HT/Balance ; aucune explosion des catégories.
                selected.append({'source': deepcopy(line), 'invoice_label': entry.get('label'),
                                 'journal_code': journal.get('code'), 'account_number': str(number),
                                 'destination_pl_labels': labels, 'balance': line.get('balance'),
                                 'warnings': warnings})
            result.rows = selected
            result.complete = True
        except Exception as exc:
            # Une erreur de référence est aussi une extraction incomplète.
            result.rows = []
            result.errors.append({'code': str(exc) if isinstance(exc, ExtractionFailure) else 'API_OR_SCHEMA_ERROR',
                                  'type': type(exc).__name__, 'http_status': getattr(exc, 'status_code', None),
                                  'endpoint': getattr(exc, 'endpoint', None), 'pages_received': len(result.raw_pages)})
        finally:
            result.scope['requests'] = request_count
        return result
