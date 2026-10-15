"""Parcours intégrés : vraie base SQLite temporaire, réponses Pennylane simulées."""
from copy import deepcopy
from datetime import date
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import openpyxl
from streamlit.testing.v1 import AppTest
from test_overdue import Client
from opencell.integrations.pennylane.overdue import EXPECTED, extract_overdue, excel_export
from opencell.integrations.overdue_history import OverdueHistory
from opencell.integrations.overdue_reconciliation import reconcile
from opencell.integrations.overdue_worklist import ID, merge_manual

SCRIPT = Path(__file__).resolve().parents[1]/'opencell/ui/pages/overdue.py'


def test_restart_restores_manual_date_and_exports_full_filtered_grid(tmp_path):
    client=Client()
    client.invoices[0].update(date='2025-01-01', deadline='2025-02-01')
    other=deepcopy(client.invoices[0]); other.update(id=2,invoice_number='OPEN-2')
    client.invoices.append(other)
    source=extract_overdue(client,today=date(2026,10,8))
    path=tmp_path/'history.sqlite3'
    exports=[]
    def capture(frame,snapshot):
        content=excel_export(frame,snapshot)
        exports.append(content)
        return content
    with patch('opencell.ui.overdue.history_path',return_value=path), patch('opencell.ui.overdue.extract_overdue',side_effect=lambda *a,**k:deepcopy(source)), patch('opencell.ui.overdue.load_settings') as settings, patch('opencell.ui.overdue.excel_export',side_effect=capture):
        settings.return_value.company_id='1'; settings.return_value.base_url='https://test.invalid'
        app=AppTest.from_file(str(SCRIPT)).run(timeout=20)
        app.button(key='overdue_extract').click().run(timeout=20)
        # Saisie sur une ligne : propagation aux deux lignes de facture.
        frame=app.session_state['overdue_frame']
        updated,_=merge_manual(frame,frame,{0:{EXPECTED:'2028-01-01'}})
        app.session_state['overdue_frame']=updated
        app.session_state['overdue_origins']={'1':('manual',None)}
        app.session_state['overdue_version']+=1
        app.run(timeout=20)
        app.selectbox(key='overdue_delay_choice').select('90 jours').run(timeout=20)
        app.button(key='overdue_formula').click().run(timeout=20)
        assert app.session_state['overdue_frame'].loc[lambda f:f[ID]=='1',EXPECTED].eq(date(2028,1,1)).all()
        app.button(key='overdue_save_dates').click().run(timeout=20)
        assert not app.exception
        with OverdueHistory(path) as repo:
            assert len(repo.history('1'))==2
            assert {r['origin'] for r in repo.history('1')}=={'manual','rule'}
        # Nouvelle session : aucune dépendance à la grille en mémoire.
        restarted=AppTest.from_file(str(SCRIPT)).run(timeout=20)
        restarted.button(key='overdue_extract').click().run(timeout=20)
        restarted.radio(key='overdue_work_view').set_value('À traiter').run(timeout=20)
        assert not restarted.exception
        assert restarted.button(key='overdue_formula').disabled
        wb=openpyxl.load_workbook(BytesIO(exports[-1]))
        rows=list(wb['Overdue invoices'].values)
        assert len(rows)==5  # Le filtre vide ne supprime aucune ligne exportée.
        values=[dict(zip(rows[0],r)) for r in rows[1:]]
        assert all(r[EXPECTED].date()==date(2028,1,1) for r in values if r[ID]=='1')
        restarted.button(key='overdue_save_dates').click().run(timeout=20)
        with OverdueHistory(path) as repo: assert len(repo.history('1'))==2
        before=restarted.session_state['overdue_frame'].copy()
        with patch('opencell.ui.overdue.extract_overdue',side_effect=RuntimeError('Panne réseau simulée')):
            restarted.button(key='overdue_extract').click().run(timeout=20)
        assert not restarted.exception
        assert restarted.session_state['overdue_frame'].equals(before)
        assert any('Aucun résultat partiel' in e.value for e in restarted.error)


def test_evolution_payment_and_backup_recovery(tmp_path):
    client=Client(); path=tmp_path/'history.sqlite3'
    source=extract_overdue(client,today=date(2026,10,8))
    changed=source['rows'].copy(); changed[EXPECTED]=date(2028,1,1)
    with OverdueHistory(path) as repo:
        repo.save(source['rows'],changed,source,baseline=source['rows'],expected_revisions={})
        repo.backup(tmp_path/'recovery.sqlite3')
    # Relire une copie cohérente après fermeture de la base source.
    with OverdueHistory(tmp_path/'recovery.sqlite3') as recovered:
        assert recovered.connection.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
        corrections=recovered.corrections('1')
        assert len(recovered.history('1'))==1
    client.invoices[0].update(deadline='2026-09-01',remaining_amount_with_tax='10')
    client.lines.append(dict(id=12,currency_amount='0',currency_tax='0'))
    updated=extract_overdue(client,today=date(2027,1,1))
    frame,report,_=reconcile(updated,corrections)
    assert len(frame)==3 and frame[EXPECTED].eq(date(2028,1,1)).all()
    assert report.iloc[0]['Statut']=='À vérifier'
    wb=openpyxl.load_workbook(BytesIO(excel_export(frame,updated)))
    assert wb['Soldes par facture']['E2'].value==10
    client.invoices[0].update(paid=True,remaining_amount_with_tax='0')
    frame,report,_=reconcile(extract_overdue(client,today=date(2027,2,1)),corrections)
    assert frame.empty and report.iloc[0]['Statut']=='Payée confirmée'
    with OverdueHistory(path) as repo:
        assert len(repo.history('1'))==1
        assert repo.corrections('1')[0]['expected_date']=='2028-01-01'


def test_ui_invalid_custom_delay_keeps_grid(tmp_path):
    source=extract_overdue(Client(),today=date(2026,10,8))
    with patch('opencell.ui.overdue.history_path',return_value=tmp_path/'history.sqlite3'), patch('opencell.ui.overdue.extract_overdue',return_value=source), patch('opencell.ui.overdue.load_settings') as settings:
        settings.return_value.company_id='1'; settings.return_value.base_url='https://test.invalid'
        app=AppTest.from_file(str(SCRIPT)).run(timeout=20)
        app.button(key='overdue_extract').click().run(timeout=20)
        before=app.session_state['overdue_frame'].copy()
        app.selectbox(key='overdue_delay_choice').select('Personnalisé').run(timeout=20)
        app.number_input(key='overdue_delay_custom').set_value(10**9).run(timeout=20)
        app.button(key='overdue_formula').click().run(timeout=20)
        assert not app.exception
        assert app.session_state['overdue_frame'].equals(before)
        assert any('plage de dates' in e.value for e in app.error)
