from datetime import date
from pathlib import Path
from unittest.mock import patch

from streamlit.testing.v1 import AppTest
from test_overdue_history import snapshot
from opencell.integrations.overdue_worklist import worklist, visible_ids, propose, merge_manual, ID
from opencell.integrations.pennylane.overdue import EXPECTED
from opencell.integrations.overdue_history import OverdueHistory
import pandas as pd


def test_filters_and_targeting_keep_all_invoice_lines():
    s = snapshot(); frame = s['rows'].copy()
    other = frame.copy(); other[ID] = '2'
    frame = pd.concat([frame, other], ignore_index=True)
    report = pd.DataFrame([{ID: '1', 'Statut': 'À vérifier', 'Motif': 'Solde modifié'}])
    queue = worklist(frame, {'1': 1}, report, date(2027,1,1))
    assert visible_ids(queue, 'À traiter') == {'2'}
    assert visible_ids(queue, 'Déjà traitées') == {'1'}
    assert visible_ids(queue, 'Toutes') == {'1','2'}
    proposed, preview = propose(frame, {'2'}, 90)
    assert proposed.loc[proposed[ID]=='1', EXPECTED].equals(frame.loc[frame[ID]=='1', EXPECTED])
    assert proposed.loc[proposed[ID]=='2', EXPECTED].eq(date(2026,10,30)).all()
    assert len(preview)==1
    # L'index de la vue filtrée ne correspond pas à celui de la grille complète.
    updated, changed = merge_manual(frame, frame[frame[ID]=='2'], {0:{EXPECTED:'2028-01-01'}})
    assert changed=={'2'}
    assert updated.loc[updated[ID]=='2', EXPECTED].eq(date(2028,1,1)).all()
    assert updated.loc[updated[ID]=='1', EXPECTED].equals(frame.loc[frame[ID]=='1', EXPECTED])


def test_ui_saved_dates_require_preview_and_confirmation(tmp_path):
    s=snapshot(); path=tmp_path/'history.sqlite3'
    edited=s['rows'].copy(); edited[EXPECTED]=date(2028,1,1)
    with OverdueHistory(path) as repo:
        repo.save(s['rows'],edited,s,baseline=s['rows'],expected_revisions={})
    script=Path(__file__).resolve().parents[1]/'opencell/ui/pages/overdue.py'
    with patch('opencell.ui.overdue.history_path',return_value=path), patch('opencell.ui.overdue.extract_overdue',return_value=s), patch('opencell.ui.overdue.load_settings') as settings:
        settings.return_value.company_id='1'; settings.return_value.base_url='https://test.invalid'
        app=AppTest.from_file(str(script)).run(timeout=20)
        app.button(key='overdue_extract').click().run(timeout=20)
        assert not app.exception
        assert app.button(key='overdue_formula').disabled
        app.radio(key='overdue_work_view').set_value('Toutes').run(timeout=20)
        app.multiselect(key='overdue_revision_targets').set_value(['1']).run(timeout=20)
        assert app.button(key='overdue_revision_apply').disabled
        confirm=next(c for c in app.checkbox if str(c.key).startswith('overdue_confirm_'))
        confirm.check().run(timeout=20)
        # Un nouveau délai exige une nouvelle confirmation.
        app.selectbox(key='overdue_delay_choice').select('90 jours').run(timeout=20)
        assert app.button(key='overdue_revision_apply').disabled
        next(c for c in app.checkbox if str(c.key).startswith('overdue_confirm_')).check().run(timeout=20)
        app.button(key='overdue_revision_apply').click().run(timeout=20)
        assert not app.exception
        assert app.session_state['overdue_frame'][EXPECTED].eq(date(2026,10,30)).all()
        with OverdueHistory(path) as repo: assert len(repo.history('1'))==1
        app.button(key='overdue_save_dates').click().run(timeout=20)
        assert not app.exception
        with OverdueHistory(path) as repo:
            assert len(repo.history('1'))==2
            assert repo.history('1')[0]['rule_days']==90


def test_manual_callback_preserves_filtered_changes_and_origin():
    from opencell.ui.overdue import commit_manual_dates
    frame=snapshot()['rows']
    state={'overdue_frame':frame.copy(), 'overdue_version':1,
           'editor':{'edited_rows':{0:{EXPECTED:'2028-01-01'}}}}
    with patch('opencell.ui.overdue.st.session_state', state):
        commit_manual_dates('editor',frame)
    assert state['overdue_frame'][EXPECTED].eq(date(2028,1,1)).all()
    assert state['overdue_origins']=={'1':('manual',None)}
    assert state['overdue_version']==2
