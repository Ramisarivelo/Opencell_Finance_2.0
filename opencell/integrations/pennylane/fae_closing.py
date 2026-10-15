"""Sélection d'une clôture sur l'historique filtré et complet de la tâche 2."""
from __future__ import annotations

import calendar
from copy import deepcopy
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
import json
from pathlib import Path

from .fae_ledger_extraction import FaeLedgerExtractor, FaeLedgerResult


@dataclass
class FaeClosingResult:
    closing_date: str
    status: str
    message: str
    history_complete: bool
    company_id: str
    extracted_at_utc: str
    scope: dict
    last_available_date: str | None = None
    latest_on_or_before_closing: str | None = None
    available_dates: list[str] = field(default_factory=list)
    rows: list[dict] = field(default_factory=list)
    warnings: list[dict] = field(default_factory=list)
    errors: list[dict] = field(default_factory=list)

    def write_audit(self, path: str | Path) -> Path:
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(asdict(self), ensure_ascii=False, indent=2), encoding='utf-8')
        return target


def closing_month_end(value: date | str) -> date:
    """Accepte date ou YYYY-MM / YYYY-MM-DD ; aucun parsing ambigu jour/mois."""
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, str):
        if len(value) == 7:
            value += '-01'
        parsed = date.fromisoformat(value)
        if parsed.isoformat() != value:
            raise ValueError('Clôture attendue au format YYYY-MM ou YYYY-MM-DD')
        value = parsed
    if not isinstance(value, date):
        raise ValueError('Mois de clôture invalide')
    return value.replace(day=calendar.monthrange(value.year, value.month)[1])


def select_fae_closing(history: FaeLedgerResult, closing: date | str) -> FaeClosingResult:
    """Aucun cumul ni repli implicite ; ne modifie jamais le snapshot source.

    Dmax concerne uniquement les lignes ayant passé les quatre critères métier.
    La complétude technique ne vaut pas validation de leur qualification FAE.
    """
    end = closing_month_end(closing).isoformat()
    result = FaeClosingResult(
        closing_date=end, status='technical_error',
        message="Impossible de déterminer la disponibilité FAE : lecture technique incomplète ou invalide.",
        history_complete=False, company_id=history.company_id,
        extracted_at_utc=history.extracted_at_utc, scope=deepcopy(history.scope),
        warnings=deepcopy(history.warnings), errors=deepcopy(history.errors))
    # Une limite/erreur ne devient jamais une clôture indisponible.
    if not history.complete or history.errors:
        if not result.errors:
            result.errors.append({'code': 'HISTORY_INCOMPLETE'})
        return result
    expected = {'source': '/ledger_entry_lines', 'journal': 'SIT',
                'accounts': ['706', '44587'], 'debit': '0',
                'date_rule': 'end_of_month', 'period': 'all dates returned by API'}
    if any(history.scope.get(k) != v for k, v in expected.items()):
        result.errors.append({'code': 'HISTORY_SCOPE_NOT_SUPPORTED'})
        return result
    dates = []
    try:
        for row in history.rows:
            raw = row['source']['date']
            if not isinstance(raw, str) or date.fromisoformat(raw).isoformat() != raw:
                raise ValueError('Date non canonique')
            if closing_month_end(raw).isoformat() != raw:
                raise ValueError('Date hors fin de mois')
            dates.append(raw)
    except (KeyError, TypeError, ValueError):
        result.errors.append({'code': 'FILTERED_HISTORY_DATE_INVALID'})
        return result
    result.history_complete = True
    result.available_dates = sorted(set(dates))
    result.last_available_date = max(dates, default=None)
    result.latest_on_or_before_closing = max((d for d in dates if d <= end), default=None)
    month = date.fromisoformat(end).strftime('%m/%Y')
    if not dates:
        result.status = 'no_history'
        result.message = "Aucune clôture FAE correspondant aux critères n'a été trouvée dans l'historique consulté."
    elif end in result.available_dates:
        result.status = 'available'
        result.rows = deepcopy([r for r in history.rows if r['source']['date'] == end])
        result.message = f"{len(result.rows)} ligne(s) correspondant aux critères FAE pour {month}."
    elif end > result.last_available_date:
        result.status = 'not_yet_available'
        last = date.fromisoformat(result.last_available_date).strftime('%d/%m/%Y')
        result.message = (f"Les FAE de {month} ne sont pas encore disponibles dans Pennylane. "
                          f"Dernière clôture FAE disponible selon les critères : {last}.")
    else:
        result.status = 'no_lines_for_month'
        result.message = f"Aucune ligne FAE correspondant aux critères n'a été trouvée pour {month}."
    # Les réserves restent attachées même à un mois vide ; aucun signal de validation métier.
    if result.warnings:
        result.message += " Réserves de l'audit à consulter avant validation métier."
    return result


def extract_fae_closing(extractor: FaeLedgerExtractor, *, company_id: str,
                        closing: date | str) -> tuple[FaeLedgerResult, FaeClosingResult]:
    """Lecture historique bornée/paginée, puis mois exact, sans requête limitée au mois."""
    closing_month_end(closing)  # Refuse l'entrée invalide avant tout appel API.
    history = extractor.extract(company_id=company_id)
    return history, select_fae_closing(history, closing)
