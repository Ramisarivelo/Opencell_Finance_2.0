from copy import deepcopy
from datetime import date
from pathlib import Path
from unittest.mock import patch

import pandas as pd
import pytest
from streamlit.testing.v1 import AppTest

from test_overdue import Client
from opencell.integrations.pennylane.overdue import extract_overdue, EXPECTED
from opencell.integrations.overdue_history import OverdueHistory, HistoryConflict


def snapshot():
    return extract_overdue(Client(), today=date(2026,10,8))


def test_save_is_explicit_persistent_idempotent_and_per_invoice(tmp_path):
    path = tmp_path/'history.sqlite3'
    s=snapshot(); original=s['rows']; edited=original.copy(); edited[EXPECTED]=date(2028,1,1)
    with OverdueHistory(path) as repo:
        assert repo.history('1')==[]
        assert repo.save(original,original,s,baseline=original,expected_revisions={})['saved']==0
        result=repo.save(original,edited,s,baseline=original,expected_revisions={})
        assert result['saved']==1  # Deux lignes, une facture.
        assert repo.save(original,edited,s,baseline=original,expected_revisions={})['saved']==0
    with OverdueHistory(path) as repo:
        journal=repo.history('1')
        assert len(journal)==1
        assert journal[0]['new_date']=='2028-01-01'
        assert journal[0]['actor'] is None
        assert journal[0]['origin']=='manual'
        assert repo.history('2')==[]
        # Une nouvelle extraction non restaurée ne doit pas effacer la correction.
        assert repo.save(original,original,s,baseline=original,expected_revisions=repo.revisions('1'))['saved']==0
        assert repo.corrections('1')[0]['expected_date']=='2028-01-01'
        other=dict(s,company_id='2')
        assert repo.save(original,edited,other,baseline=original,expected_revisions={})['saved']==1
        assert len(repo.history('1'))==len(repo.history('2'))==1
    assert path.with_suffix('.previous.sqlite3').exists()


def test_conflict_and_atomic_batch_rollback(tmp_path):
    client=Client(); second=deepcopy(client.invoices[0]); second['id']=2; client.invoices.append(second)
    s=extract_overdue(client,today=date(2026,10,8)); original=s['rows']
    with OverdueHistory(tmp_path/'history.sqlite3') as repo:
        changed=original.copy(); changed.loc[changed['Pennylane Invoice ID']=='2',EXPECTED]=date(2027,1,1)
        repo.save(original,changed,s,baseline=original,expected_revisions={})
        batch=original.copy(); batch[EXPECTED]=date(2028,1,1)
        with pytest.raises(HistoryConflict):
            repo.save(original,batch,s,baseline=original,expected_revisions={})
        assert len(repo.history('1'))==1
        assert [r['invoice_id'] for r in repo.corrections('1')]==['2']


def test_rule_history_backup_and_reverting_a_date(tmp_path):
    path=tmp_path/'history.sqlite3'; s=snapshot(); original=s['rows']; edited=original.copy()
    edited[EXPECTED]=date(2026,10,30)
    with OverdueHistory(path) as repo:
        repo.save(original,edited,s,baseline=original,expected_revisions={},origins={'1':('rule',90)})
        assert repo.history('1')[0]['rule_days']==90
        repo.backup(tmp_path/'backup.sqlite3')
        repo.save(original,original,s,baseline=edited,expected_revisions={'1':1})
        assert len(repo.history('1'))==2
        assert repo.history('1')[0]['previous_date']=='2026-10-30'
    with OverdueHistory(tmp_path/'backup.sqlite3') as repo:
        assert len(repo.history('1'))==1
        assert repo.corrections('1')[0]['expected_date']=='2026-10-30'


def test_ui_explicit_save_and_history_without_extraction(tmp_path):
    path=tmp_path/'history.sqlite3'; s=snapshot()
    script=Path(__file__).resolve().parents[1]/'opencell/ui/pages/overdue.py'
    with patch('opencell.ui.overdue.history_path', return_value=path), patch('opencell.ui.overdue.extract_overdue',return_value=s):
        app=AppTest.from_file(str(script)).run(timeout=20)
        # Adapter uniquement l'identité de test, sans modifier les réglages du projet.
        with patch('opencell.ui.overdue.load_settings') as settings:
            settings.return_value.company_id='1'; settings.return_value.base_url='https://test.invalid'
            app.run(timeout=20)
            app.button(key='overdue_extract').click().run(timeout=20)
            app.selectbox(key='overdue_delay_choice').select('90 jours').run(timeout=20)
            app.button(key='overdue_formula').click().run(timeout=20)
            assert not path.exists()
            app.button(key='overdue_save_dates').click().run(timeout=20)
            assert not app.exception
            with OverdueHistory(path) as repo: assert len(repo.history('1'))==1
            app.button(key='overdue_save_dates').click().run(timeout=20)
            assert not app.exception
            with OverdueHistory(path) as repo: assert len(repo.history('1'))==1
            app.button(key='overdue_extract').click().run(timeout=20)
            assert not app.exception
            assert app.session_state['overdue_frame'][EXPECTED].eq(date(2026,10,30)).all()
            with patch('opencell.ui.overdue.extract_overdue',side_effect=RuntimeError('Erreur réseau simulée')):
                app.button(key='overdue_extract').click().run(timeout=20)
                assert not app.exception
                assert app.session_state['overdue_frame'][EXPECTED].eq(date(2026,10,30)).all()
                with OverdueHistory(path) as repo: assert len(repo.history('1'))==1
            fresh=AppTest.from_file(str(script)).run(timeout=20)
            assert not fresh.exception
            assert any('Nouvelle date' in table.value.columns for table in fresh.dataframe)


def test_default_date_can_be_explicitly_validated_once(tmp_path):
    s=snapshot(); original=s['rows']
    with OverdueHistory(tmp_path/'history.sqlite3') as repo:
        result=repo.save(original,original,s,baseline=original,expected_revisions={},
                        origins={'1':('rule',60)},confirm_unregistered=True)
        assert result['saved']==1
        assert repo.history('1')[0]['rule_days']==60
        assert repo.history('1')[0]['previous_date']==repo.history('1')[0]['new_date']
        assert repo.save(original,original,s,baseline=original,expected_revisions=result['revisions'],
                         confirm_unregistered=True)['saved']==0
        # Une session ancienne ne doit pas écraser une modification concurrente.
        changed=original.copy(); changed[EXPECTED]=date(2028,1,1)
        repo.save(original,changed,s,baseline=original,expected_revisions=result['revisions'])
        with pytest.raises(HistoryConflict):
            repo.save(original,original,s,baseline=original,expected_revisions={},confirm_unregistered=True)
        assert len(repo.history('1'))==2


def test_ui_default_sixty_days_saved_and_restored(tmp_path):
    from types import SimpleNamespace
    path=tmp_path/'history.sqlite3'; s=snapshot()
    script=Path(__file__).resolve().parents[1]/'opencell/ui/pages/overdue.py'
    with patch('opencell.ui.overdue.history_path',return_value=path), patch('opencell.ui.overdue.extract_overdue',side_effect=lambda *a,**k:deepcopy(s)), patch('opencell.ui.overdue.load_settings',return_value=SimpleNamespace(company_id='1',base_url='https://test.invalid',validate=lambda:None)), patch('opencell.ui.overdue.PennylaneClient'):
        app=AppTest.from_file(str(script)).run(timeout=20)
        app.button(key='overdue_extract').click().run(timeout=20)
        app.button(key='overdue_formula').click().run(timeout=20)
        app.button(key='overdue_save_dates').click().run(timeout=20)
        assert not app.exception and not app.error
        assert app.button(key='overdue_formula').disabled
        with OverdueHistory(path) as repo:
            assert len(repo.history('1'))==1
            assert repo.history('1')[0]['origin']=='rule'
            assert repo.history('1')[0]['rule_days']==60
        app.button(key='overdue_save_dates').click().run(timeout=20)
        app.button(key='overdue_extract').click().run(timeout=20)
        assert not app.exception
        assert app.button(key='overdue_formula').disabled
        app.radio(key='overdue_work_view').set_value('Déjà traitées').run(timeout=20)
        assert app.session_state['overdue_frame'][EXPECTED].equals(s['rows'][EXPECTED])
        with OverdueHistory(path) as repo: assert len(repo.history('1'))==1
