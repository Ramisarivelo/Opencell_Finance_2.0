"""Corrections locales par facture et journal append-only, indépendants de Power BI."""
from datetime import datetime, timezone
from pathlib import Path
import json
import sqlite3

from .pennylane.overdue import EXPECTED, validate_edits, business_date


class HistoryConflict(ValueError):
    pass


def history_path():
    from opencell.billing.resources import user_data_directory
    return user_data_directory() / 'overdue' / 'payment_dates.sqlite3'


class OverdueHistory:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute('PRAGMA journal_mode=WAL')
        self.connection.execute('PRAGMA busy_timeout=15000')
        self.connection.executescript('''
            CREATE TABLE IF NOT EXISTS correction (
                company_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
                expected_date TEXT NOT NULL, revision INTEGER NOT NULL,
                updated_at TEXT NOT NULL, source_json TEXT NOT NULL,
                PRIMARY KEY(company_id,invoice_id));
            CREATE TABLE IF NOT EXISTS date_change (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                company_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
                invoice_number TEXT NOT NULL, previous_date TEXT NOT NULL,
                new_date TEXT NOT NULL, origin TEXT NOT NULL,
                rule_days INTEGER, actor TEXT, changed_at TEXT NOT NULL,
                revision INTEGER NOT NULL, source_json TEXT NOT NULL,
                UNIQUE(company_id,invoice_id,revision));
        ''')

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.connection.close()

    def revisions(self, company):
        return {r['invoice_id']: r['revision'] for r in self.connection.execute(
            'SELECT invoice_id,revision FROM correction WHERE company_id=?', (str(company),))}

    def history(self, company):
        return [dict(r) for r in self.connection.execute(
            'SELECT * FROM date_change WHERE company_id=? ORDER BY id DESC', (str(company),))]

    def corrections(self, company):
        return [dict(r) for r in self.connection.execute(
            'SELECT * FROM correction WHERE company_id=? ORDER BY invoice_id', (str(company),))]

    def backup(self, destination):
        destination = Path(destination)
        if destination.resolve() == self.path.resolve():
            raise ValueError('La sauvegarde doit être distincte de la base active.')
        destination.parent.mkdir(parents=True, exist_ok=True)
        target = sqlite3.connect(destination)
        try:
            self.connection.backup(target)
        finally:
            target.close()
        return destination

    def delete(self, company, expected_revisions):
        """Supprime uniquement les factures explicitement sélectionnées de cette société."""
        company = str(company)
        selected = {str(k): v for k, v in expected_revisions.items()}
        if not company.isdigit() or any(not k.isdigit() for k in selected):
            raise ValueError('Identifiants invalides.')
        if not selected:
            return 0
        self.backup(self.path.with_suffix('.previous.sqlite3'))
        self.connection.execute('BEGIN IMMEDIATE')
        try:
            for invoice, expected in selected.items():
                row = self.connection.execute(
                    'SELECT revision FROM correction WHERE company_id=? AND invoice_id=?',
                    (company, invoice)).fetchone()
                if row is None or row['revision'] != expected:
                    raise HistoryConflict('Historique modifié depuis la sélection : actualisez avant de supprimer.')
            for invoice in selected:
                self.connection.execute('DELETE FROM date_change WHERE company_id=? AND invoice_id=?', (company, invoice))
                self.connection.execute('DELETE FROM correction WHERE company_id=? AND invoice_id=?', (company, invoice))
            self.connection.commit()
        except Exception:
            self.connection.rollback()
            raise
        return len(selected)

    def save(self, original, edited, snapshot, *, baseline, expected_revisions, origins=None, actor=None, confirm_unregistered=False):
        """Une transaction par enregistrement ; changements ou premières validations explicites.

        confirm_unregistered permet de valider une proposition inchangée une première fois.
        baseline est la dernière grille extraite ou enregistrée dans cette session.
        Elle empêche une réextraction non restaurée d'écraser les anciennes corrections.
        """
        frame = validate_edits(original, edited)
        # Une date restaurée peut être devenue antérieure à une facture corrigée.
        # Autoriser sa correction sans modifier ni perdre la valeur historique.
        check = baseline.copy()
        check[EXPECTED] = original[EXPECTED]
        validate_edits(original, check)
        baseline = baseline.copy()
        baseline[EXPECTED] = baseline[EXPECTED].map(business_date)
        if baseline[EXPECTED].isna().any() or baseline.groupby('Pennylane Invoice ID')[EXPECTED].nunique().gt(1).any():
            raise ValueError('Dates de référence de sauvegarde incohérentes.')
        company = str(snapshot['company_id'])
        if not company.isdigit():
            raise ValueError('Identifiant société invalide.')
        ids = frame['Pennylane Invoice ID'].astype(str)
        line_ids = frame['Invoice Line ID'].astype(str)
        if not ids.str.fullmatch(r'\d+').all() or not line_ids.str.fullmatch(r'\d+').all():
            raise ValueError('Identifiants facture/ligne invalides.')
        if frame.duplicated(['Pennylane Invoice ID','Invoice Line ID']).any():
            raise ValueError('Lignes de facture dupliquées.')
        previous = baseline.groupby('Pennylane Invoice ID')[EXPECTED].first().to_dict()
        candidates = [(str(invoice), group) for invoice,group in frame.groupby('Pennylane Invoice ID')
                      if group.iloc[0][EXPECTED] != previous[invoice]
                      or (confirm_unregistered and str(invoice) not in expected_revisions)]
        if not candidates:
            return {'saved': 0, 'revisions': {}}
        # Copie cohérente SQLite avant le lot, y compris lorsque le WAL est actif.
        self.backup(self.path.with_suffix('.previous.sqlite3'))
        revised = {}
        saved = 0
        self.connection.execute('BEGIN IMMEDIATE')
        try:
            for invoice,group in candidates:
                row = group.iloc[0]
                new = row[EXPECTED].isoformat()
                existing = self.connection.execute('SELECT * FROM correction WHERE company_id=? AND invoice_id=?',
                                                   (company,invoice)).fetchone()
                revision = existing['revision'] if existing else 0
                if existing and existing['expected_date'] == new:
                    revised[invoice] = revision
                    continue
                if revision != expected_revisions.get(invoice,0):
                    raise HistoryConflict('Une autre session a modifié une facture. Nouvelle extraction et vérification nécessaires avant enregistrement.')
                old = existing['expected_date'] if existing else previous[row['Pennylane Invoice ID']].isoformat()
                origin,days = (origins or {}).get(invoice, ('manual',None))
                if origin not in ('manual','rule') or (origin == 'rule' and (type(days) is not int or days < 0)):
                    raise ValueError('Origine ou délai de prévision invalide.')
                if origin == 'manual': days = None
                source = json.dumps({'lines': group.to_dict(orient='records'),
                    'read_at': snapshot.get('read_at'), 'as_of_date': snapshot.get('as_of_date'),
                    'balance': snapshot['balances'][snapshot['balances']['Pennylane Invoice ID'].astype(str)==invoice].to_dict(orient='records')},
                    default=str, ensure_ascii=False)
                now = datetime.now(timezone.utc).isoformat()
                revision += 1
                self.connection.execute('INSERT OR REPLACE INTO correction VALUES(?,?,?,?,?,?)',
                    (company,invoice,new,revision,now,source))
                self.connection.execute('''INSERT INTO date_change(company_id,invoice_id,invoice_number,
                    previous_date,new_date,origin,rule_days,actor,changed_at,revision,source_json)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
                    (company,invoice,str(row['Invoice ID']),old,new,origin,days,actor,now,revision,source))
                revised[invoice] = revision
                saved += 1
            self.connection.commit()
        except Exception:
            self.connection.rollback()
            raise
        return {'saved': saved, 'revisions': revised}
