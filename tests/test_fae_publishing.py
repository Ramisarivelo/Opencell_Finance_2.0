from copy import deepcopy
from datetime import date
from unittest.mock import patch

import pandas as pd
import pytest

from test_pca_publishing import Client as PcaClient
from opencell.integrations.pennylane.fae_publishing import prepare_fae, FaePublisher
from opencell.integrations.pennylane.errors import PennylaneAPIError


def refs():
    return {'company_id': '1', 'company_name': 'Test', 'journals': [{'id': 10, 'code': 'SIT'}],
            'accounts': [{'id': 20, 'number': '706'}, {'id': 21, 'number': '4181'},
                         {'id': 22, 'number': '44587'}],
            'categories': {('Destination P&L', 'CODE'): [30]}}


def journal():
    return pd.DataFrame([{'Date': date(2026, 9, 30), 'Code journal': 'SIT',
        'Numéro de compte': account, 'Libellé de ligne': 'Prestation septembre',
        'Débit': debit, 'Crédit': credit, 'Famille de catégories': family, 'Catégorie': category}
        for account, debit, credit, family, category in [
            ('706', 0, 100, 'Destination P&L', 'CODE'),
            ('4181', 120, 0, '', ''), ('44587', 0, 20, '', '')]])


def prepared(frame=None):
    return prepare_fae(journal() if frame is None else frame, date(2026, 9, 30), refs(), 10,
                       {'706': '20', '4181': '21', '44587': '22'})


class Client(PcaClient):
    def __init__(self):
        super().__init__()
        self.paths = []
        self.incomplete = False

    def get(self, path, params=None):
        self.paths.append(path)
        if path == '/ledger_entry_lines':
            import json
            filters = json.loads(params['filter'])
            assert {'field': 'date', 'operator': 'eq', 'value': '2026-09-30'} in filters
            items = [{'debit': '0', 'credit': '100'}] if self.existing else []
            return {'items': items, 'has_more': self.incomplete, 'next_cursor': None}
        if path == '/ledger_entries':
            return {'items': [], 'has_more': False, 'next_cursor': None}
        if path == '/ledger_entries/100':
            return {'date': '2026-09-30', 'journal': {'id': 10}}
        if path == '/ledger_entries/100/ledger_entry_lines':
            return {'items': [{**line, 'id': i+101} for i, line in enumerate(
                prepared()['payload']['ledger_entry_lines'])][::-1], 'has_more': False, 'next_cursor': None}
        return super().get(path, params)


def test_contract_and_resume(tmp_path):
    c = Client()
    p = prepared()
    assert p['payload']['piece_number'] == 'OPENCELL-FAE-2026-09'
    assert p['payload']['date'] == '2026-09-30'
    assert p['analytics'] == [30, None, None]
    c.fail_category = True
    sender = FaePublisher(c, tmp_path/'send.sqlite3')
    with pytest.raises(ValueError, match='déjà créée'):
        sender.publish(p, approved=True)
    c.fail_category = False
    c.existing = True  # Reprise de l'écriture créée, sans nouveau contrôle bloquant.
    assert sender.publish(p, approved=True)['status'] == 'published'
    assert FaePublisher(c, tmp_path/'send.sqlite3').publish(p, approved=True)['status'] == 'already_published'
    assert c.posts == 1
    changed = deepcopy(p)
    changed['payload']['label'] = 'Autre'
    with pytest.raises(ValueError, match='différente'):
        sender.publish(changed, approved=True)


@pytest.mark.parametrize('case', ['existing', 'incomplete', 'approval', 'company', 'readonly', 'network'])
def test_publication_guards(tmp_path, case):
    c = Client()
    p = prepared()
    if case == 'existing': c.existing = True
    if case == 'incomplete': c.incomplete = True
    if case == 'company': p['company_id'] = '2'
    if case == 'readonly':
        from opencell.integrations.pennylane.auth import PennylaneSettings
        c.settings = PennylaneSettings(api_token='test', company_id='1')
    if case == 'network': c.fail_post = True
    sender = FaePublisher(c, tmp_path/'send.sqlite3')
    with pytest.raises((ValueError, PermissionError, PennylaneAPIError)):
        sender.publish(p, approved=case != 'approval')
    if case == 'network':
        with pytest.raises(ValueError, match='incertain'):
            sender.publish(p, approved=True)
        assert c.posts == 1
    else:
        assert c.posts == 0


@pytest.mark.parametrize('column,value', [('Date', date(2026, 9, 1)), ('Crédit', 99),
    ('Catégorie', 'UNKNOWN'), ('Numéro de compte', '7069')])
def test_invalid_journal(column, value):
    frame = journal()
    frame.loc[0, column] = value
    with pytest.raises(ValueError): prepared(frame)


@pytest.mark.parametrize('source', ['upload', 'future', 'same_month'])
def test_ui_prepare_confirm_send(tmp_path, monkeypatch, source):
    from streamlit.testing.v1 import AppTest
    from opencell.ui import fae_publish
    c = Client()
    monkeypatch.setenv('OPENCELL_PUBLICATION_DIR', str(tmp_path))
    monkeypatch.setattr(fae_publish, 'load_settings', lambda **_: c.settings)
    monkeypatch.setattr(fae_publish, 'PennylaneClient', lambda *a, **k: c)
    monkeypatch.setattr(fae_publish, 'references', lambda _: refs())
    origin = {} if source == 'upload' else {'company_id': '1', 'closing_date': '2026-09-30',
        'source_date': '2026-08-31' if source == 'future' else '2026-09-30',
        'future_draft': source == 'future'}
    script = f'''
import streamlit as st
from datetime import date
from test_fae_publishing import journal
from opencell.ui.pennylane_publish import render_publish_panel
st.session_state['cutoff_fae_journal'] = journal()
st.session_state['cutoff_fae_export_allowed'] = True
st.session_state['cutoff_fae_ledger_origin'] = {origin!r}
render_publish_panel('FAE', date(2026, 9, 30))
'''
    app = AppTest.from_string(script).run(timeout=20)
    app.button(key='fae_publish_prepare').click().run()
    assert not app.exception and not app.error
    assert c.posts == 0
    if source == 'same_month':
        assert app.warning
        assert not any(b.key == 'pennylane_publish_FAE' for b in app.button)
        return
    assert app.button(key='pennylane_publish_FAE').disabled
    app.checkbox[0].check().run()
    app.button(key='pennylane_publish_FAE').click().run()
    assert not app.exception and not app.error
    assert app.success and c.posts == 1
    app.button(key='pennylane_publish_FAE').click().run()
    assert c.posts == 1
