"""Publication PCA v2 : références indépendantes, contrôles et reprise sans nouveau POST."""
from collections import defaultdict, Counter
from contextlib import closing
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from hashlib import sha256
from pathlib import Path
import json
import sqlite3

import pandas as pd

from .errors import PennylaneAPIError


def all_pages(client, path, params=None):
    query = {"limit": 100, **(params or {})}
    rows, seen = [], set()
    for _ in range(1000):
        page = client.get(path, params=query)
        if not isinstance(page, dict) or not isinstance(page.get("items"), list):
            raise ValueError(f"Référentiel illisible : {path}")
        if any(not isinstance(r, dict) for r in page['items']):
            raise ValueError(f"Ligne invalide : {path}")
        rows.extend(page['items'])
        more, cursor = page.get('has_more'), page.get('next_cursor')
        if more is False and not cursor:
            return rows
        if more is not True or not cursor or str(cursor) in seen:
            raise ValueError(f"Pagination incomplète : {path}")
        seen.add(str(cursor))
        query['cursor'] = cursor
    raise ValueError(f"Limite de lecture atteinte : {path}")


def references(client):
    company = client.get_current_company()
    journals = all_pages(client, '/journals')
    accounts = all_pages(client, '/ledger_accounts')
    groups = {str(g['id']): g for g in all_pages(client, '/category_groups')}
    categories = all_pages(client, '/categories')
    mapping = defaultdict(list)
    for c in categories:
        group = c.get('category_group') or {}
        group = groups.get(str(group.get('id')), group)
        mapping[(str(group.get('label') or group.get('name') or '').strip(), str(c.get('label') or '').strip())].append(c['id'])
    return {'company_id': str(company.id), 'company_name': company.name, 'journals': journals,
            'accounts': accounts, 'categories': dict(mapping), 'groups': list(groups.values())}


def text(value):
    return '' if value is None or pd.isna(value) else str(value).strip()


def money(value):
    if value is None or text(value) == '':
        return Decimal('0.00')
    try:
        result = Decimal(str(value).replace(',', '.'))
        if not result.is_finite() or result < 0:
            raise ValueError('Montant négatif ou non fini.')
        return result.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    except InvalidOperation as exc:
        raise ValueError('Montant comptable invalide.') from exc


def api_id(value):
    s = str(value).strip()
    if not s.isdigit() or int(s) <= 0:
        raise ValueError(f"Identifiant Pennylane numérique invalide : {s}")
    return int(s)


def plan(journal, closing, refs, journal_id, account_ids, *, cutoff_type='PCA'):
    if cutoff_type not in {'PCA', 'FAE'}:
        raise ValueError('Type de publication non pris en charge.')
    required = {'Date','Code journal','Numéro de compte','Libellé de ligne','Débit','Crédit','Catégorie','Famille de catégories'}
    if journal.empty or not required <= set(journal.columns):
        raise ValueError('Écriture PCA vide ou colonnes comptables manquantes.')
    if closing != (pd.Timestamp(closing) + pd.offsets.MonthEnd(0)).date():
        raise ValueError('La clôture doit être une fin de mois.')
    if not any(str(j['id']) == str(journal_id) and j.get('code') == 'SIT' for j in refs['journals']):
        raise ValueError('Sélectionnez le journal SIT de la société.')
    valid_accounts = {str(a['id']): a for a in refs['accounts'] if a.get('enabled', True)}
    lines, analytics, warnings = [], [], []
    for position, (_, row) in enumerate(journal.iterrows(), 1):
        stamp = pd.to_datetime(row['Date'], errors='coerce')
        if pd.isna(stamp) or stamp.date() != closing or text(row['Code journal']) != 'SIT':
            raise ValueError(f'Ligne {position} : date de clôture ou journal SIT incorrect.')
        number = text(row['Numéro de compte']).removesuffix('.0')
        account_id = str(account_ids.get(number, ''))
        if account_id not in valid_accounts:
            raise ValueError(f'Compte {number} non résolu ou désactivé dans Pennylane.')
        debit, credit = money(row['Débit']), money(row['Crédit'])
        if debit and credit:
            raise ValueError(f'Ligne {position} : débit et crédit simultanés.')
        if not debit and not credit:
            continue
        label = text(row['Libellé de ligne'])
        if not label:
            raise ValueError(f'Ligne {position} : libellé obligatoire.')
        category, family = text(row['Catégorie']), text(row['Famille de catégories'])
        category_id = None
        if category:
            matches = refs['categories'].get((family, category), [])
            if len(matches) != 1:
                raise ValueError(f'Catégorie {family} / {category} absente ou ambiguë dans Pennylane.')
            category_id = api_id(matches[0])
        elif family:
            warnings.append(f'Ligne {position} : code analytique absent, envoi sans catégorie.')
        lines.append({'ledger_account_id': api_id(account_id), 'debit': str(debit), 'credit': str(credit), 'label': label})
        analytics.append(category_id)
    if not 2 <= len(lines) <= 1000:
        raise ValueError('Une écriture doit contenir entre 2 et 1000 lignes non nulles.')
    if sum(Decimal(l['debit']) for l in lines) != sum(Decimal(l['credit']) for l in lines):
        raise ValueError('Écriture PCA déséquilibrée après arrondi au centime.')
    signatures = defaultdict(set)
    for line, category_id in zip(lines, analytics):
        signatures[_signature(line)].add(category_id)
    if any(len(values) > 1 for values in signatures.values()):
        raise ValueError('Lignes comptables identiques avec catégories différentes : distinguez leurs libellés avant publication.')
    payload = {'date': closing.isoformat(), 'journal_id': api_id(journal_id), 'currency': 'EUR',
               'label': f'Opencell {cutoff_type} {closing:%Y-%m}', 'piece_number': f'OPENCELL-{cutoff_type}-{closing:%Y-%m}',
               'ledger_entry_lines': lines}
    return {'company_id': refs['company_id'], 'payload': payload, 'analytics': analytics, 'warnings': warnings}


def _signature(line):
    account = line.get('ledger_account_id') or (line.get('ledger_account') or {}).get('id')
    return (api_id(account), money(line.get('debit')), money(line.get('credit')), text(line.get('label')))


class PcaPublisher:
    cutoff_type = 'PCA'

    def __init__(self, client, path):
        self.client, self.path = client, Path(path)

    def check_before_creation(self, prepared):
        """Contrôle métier supplémentaire, avant toute nouvelle création."""

    def publish(self, prepared, *, approved=False):
        if not approved:
            raise PermissionError(f'Confirmez explicitement la publication {self.cutoff_type}.')
        self.client.settings.validate(for_write=True)
        company = self.client.get_current_company()
        if str(company.id) != prepared['company_id']:
            raise ValueError('Société différente de celle de la préparation.')
        payload = prepared['payload']
        fingerprint = sha256(json.dumps(prepared, sort_keys=True).encode()).hexdigest()
        scope = f"{self.client.settings.base_url}|{company.id}|{self.cutoff_type}|{payload['date']}"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=10)) as db:
            db.execute('CREATE TABLE IF NOT EXISTS publication (scope TEXT PRIMARY KEY, fingerprint TEXT, status TEXT, remote_id TEXT)')
            db.execute('BEGIN IMMEDIATE')
            previous = db.execute('SELECT fingerprint,status,remote_id FROM publication WHERE scope=?', (scope,)).fetchone()
            if previous and previous[0] != fingerprint:
                raise ValueError(f'Une publication {self.cutoff_type} différente existe pour cette clôture. Rapprochez-la avant tout nouvel envoi.')
            if previous and previous[1] == 'pending':
                raise ValueError('Résultat du précédent envoi incertain. Vérifiez Pennylane avant toute nouvelle création.')
            if previous and previous[1] == 'complete':
                return {'status': 'already_published', 'remote_id': previous[2]}
            remote_id = previous[2] if previous else None
            if not remote_id:
                self.check_before_creation(prepared)
                # Vérification distante : les écritures créées hors de cette session ne sont pas dupliquées.
                entries = all_pages(self.client, '/ledger_entries', {'filter': json.dumps([
                    {'field':'date','operator':'eq','value':payload['date']},
                    {'field':'journal_id','operator':'eq','value':payload['journal_id']}])})
                if any(e.get('piece_number') == payload['piece_number'] or e.get('label') == payload['label'] for e in entries):
                    raise ValueError(f'Une écriture {self.cutoff_type} Opencell existe déjà à cette clôture dans Pennylane. Rapprochement requis.')
                db.execute('INSERT OR REPLACE INTO publication VALUES (?,?,?,NULL)', (scope, fingerprint, 'pending'))
            db.commit()
            if not remote_id:
                try:
                    response = self.client.post('/ledger_entries', json=payload)
                except PennylaneAPIError as exc:
                    if exc.status_code in {400,401,403,404,422}:
                        db.execute('DELETE FROM publication WHERE scope=?', (scope,)); db.commit()
                    raise
                remote_id = str(api_id(response.get('id'))) if isinstance(response, dict) else ''
                if not remote_id:
                    raise ValueError('Réponse de création sans identifiant : vérification manuelle requise, ne pas renvoyer.')
                db.execute('UPDATE publication SET status=?,remote_id=? WHERE scope=?', ('created', remote_id, scope)); db.commit()
            try:
                remote = self.client.get(f'/ledger_entries/{remote_id}')
                remote_journal = remote.get('journal_id') or (remote.get('journal') or {}).get('id')
                if remote.get('date') != payload['date'] or str(remote_journal) != str(payload['journal_id']):
                    raise ValueError(f'Écriture {remote_id} créée mais date ou journal non confirmé : rapprochement requis.')
                # Relire les lignes : leur ordre de réponse est indépendant de celui de la requête.
                received = all_pages(self.client, f'/ledger_entries/{remote_id}/ledger_entry_lines')
                if len({api_id(l['id']) for l in received}) != len(received):
                    raise ValueError('Identifiants de lignes distants dupliqués : vérification requise.')
                if Counter(_signature(l) for l in received) != Counter(_signature(l) for l in payload['ledger_entry_lines']):
                    raise ValueError(f'Écriture {remote_id} créée mais lignes non conformes. Ne pas recréer : rapprocher dans Pennylane.')
                grouped, wanted = defaultdict(list), defaultdict(set)
                for line in received:
                    grouped[_signature(line)].append(line)
                for line, category_id in zip(payload['ledger_entry_lines'], prepared['analytics']):
                    wanted[_signature(line)].add(category_id)
                for signature, categories in wanted.items():
                    if len(categories) > 1:
                        raise ValueError(f'Écriture {remote_id} créée : lignes identiques avec catégories différentes, rapprochement requis.')
                    category_id = next(iter(categories))
                    if category_id is None:
                        continue
                    for line in grouped[signature]:
                        line_id = api_id(line['id'])
                        self.client.request('PUT', f'/ledger_entry_lines/{line_id}/categories', json=[{'id':category_id,'weight':'1'}], for_write=True)
                        assigned = all_pages(self.client, f'/ledger_entry_lines/{line_id}/categories')
                        if len(assigned) != 1 or api_id(assigned[0]['id']) != category_id or Decimal(str(assigned[0]['weight'])) != 1:
                            raise ValueError(f'Écriture {remote_id} créée : affectation analytique non confirmée. Reprenez pour compléter.')
            except Exception as exc:
                raise ValueError(f'Écriture Pennylane {remote_id} déjà créée, vérification ou analytique incomplète : {exc}. Reprenez pour compléter sans recréer.') from exc
            db.execute('UPDATE publication SET status=? WHERE scope=?', ('complete', scope)); db.commit()
            return {'status': 'published', 'remote_id': remote_id}
