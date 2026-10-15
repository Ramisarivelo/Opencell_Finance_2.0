"""Brouillon FAE local : copie traçable, jamais une écriture Pennylane."""
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import json
from uuid import uuid4

from .fae_closing import select_fae_closing


@dataclass
class FaeDraft:
    draft_id: str
    company_id: str
    source_date: str
    target_date: str
    source_snapshot_json: str
    source_hash: str
    rows: list[dict]
    created_at_utc: str
    warnings: list[dict] = field(default_factory=list)
    revision: int = 0
    validated: bool = False
    changes: list[dict] = field(default_factory=list)


def create_fae_draft(history, closing):
    selection = select_fae_closing(history, closing)
    if selection.status not in {'not_yet_available', 'no_lines_for_month'}:
        raise ValueError('Reprise autorisée uniquement pour une clôture absente après lecture complète.')
    source_date = selection.latest_on_or_before_closing
    if source_date is None:
        raise ValueError('Aucune clôture antérieure disponible : reprise impossible.')
    source = select_fae_closing(history, source_date)
    # La chaîne JSON est une photographie indépendante et immuable de la source reprise.
    payload = {'company_id': history.company_id, 'extracted_at_utc': history.extracted_at_utc,
               'scope': history.scope, 'source_date': source_date, 'rows': source.rows,
               'warnings': source.warnings}
    frozen = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    rows = [{'Invoice label': row.get('invoice_label'), 'Date': selection.closing_date,
             'Plan Item Number': row.get('account_number'),
             'Category: Destination P&L': ' ; '.join(row.get('destination_pl_labels', [])) or None,
             'Balance': row.get('balance')} for row in source.rows]
    return FaeDraft(uuid4().hex, history.company_id, source_date, selection.closing_date,
                    frozen, hashlib.sha256(frozen.encode()).hexdigest(), deepcopy(rows),
                    datetime.now(timezone.utc).isoformat(), deepcopy(source.warnings))


def update_fae_draft(draft, rows):
    """Chaque modification invalide la validation ; aucune validation comptable ici."""
    if hashlib.sha256(draft.source_snapshot_json.encode()).hexdigest() != draft.source_hash:
        raise ValueError('La photographie source a été altérée.')
    if any(row.get('Date') != draft.target_date for row in rows):
        raise ValueError('Chaque ligne du brouillon doit porter la clôture cible.')
    result = deepcopy(draft)
    if result.rows != rows:
        result.changes.append({'revision': result.revision + 1,
                               'at_utc': datetime.now(timezone.utc).isoformat(),
                               'before': deepcopy(result.rows), 'after': deepcopy(rows)})
        result.rows = deepcopy(rows)
        result.revision += 1
        result.validated = False
    return result
