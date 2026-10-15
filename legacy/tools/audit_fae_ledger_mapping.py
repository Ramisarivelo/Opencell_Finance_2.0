"""Tâche 1 FAE : audit GET borné, sans modification du parcours applicatif.

Exécuter depuis n'importe quel dossier avec le Python du projet.
Les identifiants et libellés métier ne sont pas exportés. Les montants/dates
restent réels pour vérifier le mapping ; le rapport reste interne.
"""
from pathlib import Path
import sys
import json
import calendar
from collections import Counter
from datetime import date, datetime, timezone
from decimal import Decimal

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient


def audit():
    client = PennylaneClient(load_settings(ROOT / '.env'), timeout=15, max_retries=1)
    report = {'observed_at_utc': datetime.now(timezone.utc).isoformat(),
              'scope': 'Tâche 1 seulement : preuve du mapping, pas extraction de production',
              'requests': [], 'errors': [], 'balance_convention': 'non démontrée'}

    def get(path, params=None):
        # Aucun corps d'erreur ni URL de pièce jointe dans le rapport.
        report['requests'].append({'resource': path.split('/')[1], 'method': 'GET'})
        return client.get(path, params=params)

    def collect(path, extra=None):
        rows, seen = [], set()
        params = {'limit': 100, **(extra or {})}
        for _ in range(10):
            payload = get(path, params)
            if not isinstance(payload, dict) or not isinstance(payload.get('items'), list):
                raise ValueError('Schéma de liste inattendu')
            rows.extend(payload['items'])
            if payload.get('has_more') is False:
                return rows
            cursor = payload.get('next_cursor')
            if not cursor or cursor in seen:
                raise ValueError('Pagination incomplète ou curseur répété')
            seen.add(cursor)
            params['cursor'] = cursor
        raise ValueError('Limite audit atteinte : aucune complétude déclarée')

    try:
        client.get_current_company()  # Vérifie la société configurée sans exporter son identité.
        journals = collect('/journals')
        groups = collect('/category_groups')
        report['journal_count'] = len(journals)
        report['category_group_labels'] = [g.get('label') for g in groups]
        report['destination_pl_present'] = any(g.get('label') == 'Destination P&L' for g in groups)
        sit = [j for j in journals if j.get('code') == 'SIT']
        if len(sit) != 1:
            raise ValueError('Journal SIT absent ou ambigu')
        rows = collect('/ledger_entry_lines', {'filter': json.dumps([
            {'field': 'journal_id', 'operator': 'eq', 'value': sit[0]['id']}])})
        if any(x.get('journal', {}).get('id') != sit[0]['id'] for x in rows):
            raise ValueError('Filtre serveur journal non respecté')
        report['sit_complete'] = True
        report['sit_lines'] = len(rows)
        report['account_counts'] = dict(Counter(x.get('ledger_account', {}).get('number') for x in rows))
        report['source_line_fields'] = sorted({k for x in rows for k in x})
        eligible, invalid = [], 0
        for line in rows:
            try:
                dt = date.fromisoformat(line['date'])
                debit = Decimal(line['debit'])
                if not debit.is_finite():
                    raise ValueError('Débit non fini')
            except (ValueError, TypeError, KeyError, ArithmeticError):
                invalid += 1
                continue
            if (line.get('ledger_account', {}).get('number') in ('706', '44587')
                    and debit == 0 and dt.day == calendar.monthrange(dt.year, dt.month)[1]):
                eligible.append(line)
        report['invalid_date_or_debit'] = invalid
        report['criteria_matching_lines'] = len(eligible)
        report['criteria_matching_dates'] = sorted({x['date'] for x in eligible})
        examples = []
        selected = (eligible[:3] + [x for x in rows if x.get('categories')][:1])
        cache = {}
        for i, line in enumerate(selected, 1):
            entry_id = line['ledger_entry']['id']
            if entry_id not in cache:
                cache[entry_id] = get('/ledger_entries/' + str(int(entry_id)))
            entry = cache[entry_id]
            assert entry['id'] == entry_id, 'Jointure pièce incorrecte'
            assert any(x['id'] == line['id'] for x in entry['ledger_entry_lines']), 'Ligne absente de sa pièce'
            label = entry.get('label') or ''
            examples.append({'example': i, 'date': line['date'],
                'account': line['ledger_account']['number'], 'debit': line['debit'], 'credit': line['credit'],
                'line_label_empty': not bool(line.get('label')), 'entry_label_present': bool(label),
                'entry_label_contains_pca': 'PCA' in label.upper(),
                'entry_label_contains_extourne': 'EXTOURNE' in label.upper(),
                'entry_fields': sorted(entry), 'entry_join_verified': True,
                'categories': [{'label': '[catégorie anonymisée]', 'weight': x.get('weight'),
                    'analytical_code_present': bool(x.get('analytical_code')),
                    'group_label': next((g.get('label') for g in groups
                        if g['id'] == x.get('category_group', {}).get('id')), None)} for x in line.get('categories', [])],
                'balance_present': 'balance' in line,
                'debit_minus_credit_candidate': str(Decimal(line['debit']) - Decimal(line['credit'])),
                'credit_minus_debit_candidate': str(Decimal(line['credit']) - Decimal(line['debit']))})
        report['anonymized_examples'] = examples
        report['status'] = 'audit_executed_mapping_not_fully_validated'
    except Exception as exc:
        report['status'] = 'technical_failure_not_business_absence'
        report['errors'].append({'type': type(exc).__name__, 'http_status': getattr(exc, 'status_code', None)})
    target = ROOT / 'data/outputs/cutoff_inventory/fae_task1_ledger_mapping.json'
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, ensure_ascii=True, indent=2))
    return 1 if report['errors'] else 0


if __name__ == '__main__':
    raise SystemExit(audit())
