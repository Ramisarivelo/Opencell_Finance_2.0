"""Contrôles du brouillon FAE et export de travail, sans journal inventé."""
from dataclasses import asdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import json

from .fae_closing import select_fae_closing, closing_month_end


COLUMNS = ('Invoice label', 'Date', 'Plan Item Number', 'Category: Destination P&L', 'Balance')


def draft_fingerprint(draft):
    payload = {k: getattr(draft, k) for k in (
        'draft_id', 'company_id', 'source_date', 'target_date', 'source_hash',
        'source_snapshot_json', 'rows', 'revision', 'warnings', 'changes')}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def validate_draft(draft, history):
    """Validation structurelle uniquement. Absence à la cible != preuve de non-facturation."""
    errors, warnings = [], []
    def error(code, message, line=None):
        errors.append({'code': code, 'message': message, 'line': line})
    def warning(code, message, line=None):
        warnings.append({'code': code, 'message': message, 'line': line})
    source = None
    if hashlib.sha256(draft.source_snapshot_json.encode()).hexdigest() != draft.source_hash:
        error('SOURCE_ALTERED', 'La photographie source a été altérée.')
    else:
        try:
            source = json.loads(draft.source_snapshot_json)
            if source['company_id'] != draft.company_id or source['source_date'] != draft.source_date:
                raise ValueError()
            if not source.get('rows'):
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            error('SOURCE_INVALID', 'Métadonnées de la photographie incohérentes.')
    try:
        if closing_month_end(draft.source_date).isoformat() != draft.source_date:
            raise ValueError()
        if closing_month_end(draft.target_date).isoformat() != draft.target_date or draft.source_date >= draft.target_date:
            raise ValueError()
        selection = select_fae_closing(history, draft.target_date)
        if selection.status == 'technical_error':
            error('HISTORY_INCOMPLETE', 'Disponibilité non vérifiée : actualisez Pennylane.')
        elif selection.status == 'available':
            error('TARGET_ALREADY_PRESENT', 'Des lignes existent à la cible : rapprochement requis pour éviter une double comptabilisation.')
        elif selection.status == 'no_history':
            error('SOURCE_NO_LONGER_AVAILABLE', 'Aucune source éligible dans la dernière lecture.')
        if history.company_id != draft.company_id:
            error('COMPANY_MISMATCH', 'Le brouillon et la lecture concernent des sociétés différentes.')
        if history.complete and not history.errors and source is not None:
            current = select_fae_closing(history, draft.source_date)
            if current.rows != source.get('rows'):
                error('SOURCE_CHANGED', 'La source a changé depuis la reprise : rapprochez le brouillon avec la nouvelle lecture.')
    except (TypeError, ValueError):
        error('CLOSING_INVALID', 'Dates source/cible invalides ou ordre des clôtures incorrect.')
    if not draft.rows:
        error('EMPTY_DRAFT', 'Le brouillon est vide.')
    seen = set()
    totals = {'706': Decimal('0'), '44587': Decimal('0')}
    for position, row in enumerate(draft.rows, 1):
        if set(row) != set(COLUMNS):
            error('SCHEMA_INVALID', 'Les cinq colonnes attendues sont obligatoires.', position)
        if row.get('Date') != draft.target_date:
            error('WRONG_DATE', 'La date doit être la clôture cible.', position)
        label = str(row.get('Invoice label') or '').strip()
        account = str(row.get('Plan Item Number') or '').strip()
        category = str(row.get('Category: Destination P&L') or '').strip()
        if not label:
            error('LABEL_MISSING', 'Libellé de pièce absent.', position)
        if account not in totals:
            error('ACCOUNT_INVALID', 'Compte autorisé : exactement 706 ou 44587.', position)
        if not category:
            warning('CATEGORY_MISSING', 'Catégorie Destination P&L absente ; avertissement non bloquant pour le fichier de travail.', position)
        elif ';' in category:
            warning('CATEGORY_MULTIPLE', 'Catégories multiples : affectation à valider, aucun montant dupliqué.', position)
        try:
            raw = row.get('Balance')
            if raw is None or isinstance(raw, bool):
                raise ValueError()
            amount = Decimal(str(raw).strip())
            if not amount.is_finite():
                raise ValueError()
            if amount != amount.quantize(Decimal('0.01')):
                raise ValueError()
            if amount == 0:
                warning('ZERO_AMOUNT', 'Montant nul à vérifier.', position)
            if account in totals:
                totals[account] += amount
            canonical_amount = str(amount.normalize())
        except (InvalidOperation, ValueError):
            canonical_amount = str(row.get('Balance'))
            error('BALANCE_INVALID', 'Balance doit être un montant décimal fini, à deux décimales maximum (point décimal).', position)
        signature = (label, row.get('Date'), account, category, canonical_amount)
        if signature in seen:
            error('DUPLICATE_ROW', 'Ligne métier identique : doublon potentiel à résoudre, non supprimé automatiquement.', position)
        seen.add(signature)
    # La somme des seuls comptes 706/44587 n'est pas le contrôle d'un journal complet.
    journal_blockers = [
        {'code': 'BALANCE_SIGN_NOT_PROVEN', 'message': 'Convention de signe Balance non démontrée par la tâche 1.'},
        {'code': 'FULL_JOURNAL_MAPPING_NOT_PROVEN', 'message': 'Contrepartie et regroupement du journal complet non démontrés ; équilibre non vérifiable.'},
    ]
    if any(w.get('code') == 'BUSINESS_CLASSIFICATION_TO_VALIDATE' for w in draft.warnings):
        journal_blockers.append({'code': 'BUSINESS_CLASSIFICATION_TO_VALIDATE', 'message': 'Qualification FAE de la source à confirmer (mention PCA). '})
    return {'checked_at_utc': datetime.now(timezone.utc).isoformat(),
            'draft_fingerprint': draft_fingerprint(draft), 'revision': draft.revision,
            'work_export_allowed': not errors, 'journal_export_allowed': False,
            'errors': errors, 'warnings': warnings, 'journal_blockers': journal_blockers,
            'signed_totals_by_account': {k: str(v) for k, v in totals.items()},
            'totals_complete': not any(e['code'] in {'BALANCE_INVALID','ACCOUNT_INVALID'} for e in errors),
            'journal_balance_check': 'not_verifiable_missing_complete_journal',
            'history_read_at_utc': history.extracted_at_utc}


def export_work_package(draft, history, validation):
    """Recontrôle à chaque téléchargement : une ancienne validation ne suffit pas."""
    fresh = validate_draft(draft, history)
    if validation.get('draft_fingerprint') != fresh['draft_fingerprint']:
        raise ValueError('Brouillon modifié : relancez le contrôle.')
    if not fresh['work_export_allowed']:
        raise ValueError('Contrôles bloquants : fichier de travail non exportable.')
    return json.dumps({'kind': 'FAE_WORK_PACKAGE_NOT_ACCOUNTING_JOURNAL',
                       'accounting_validated': False, 'draft': asdict(draft),
                       'validation': fresh}, ensure_ascii=False, indent=2)
