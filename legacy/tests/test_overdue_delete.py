from datetime import date
from unittest.mock import patch
import pytest
from streamlit.testing.v1 import AppTest
from test_overdue_history import snapshot
from opencell.integrations.overdue_history import OverdueHistory, HistoryConflict
from opencell.integrations.pennylane.overdue import EXPECTED


def seed(path):
    s=snapshot(); changed=s['rows'].copy(); changed[EXPECTED]=date(2028,1,1)
    with OverdueHistory(path) as repo:
        for company in ('1','2'):
            repo.save(s['rows'],changed,dict(s,company_id=company),baseline=s['rows'],expected_revisions={})
    return s


def test_delete_scope_backup_conflict_and_recreate(tmp_path):
    path=tmp_path/'history.sqlite3'; s=seed(path)
    with OverdueHistory(path) as repo:
        with pytest.raises(HistoryConflict): repo.delete('1',{'1':2})
        assert len(repo.history('1'))==1
        assert repo.delete('1',{'1':1})==1
        assert repo.history('1')==[] and repo.corrections('1')==[]
        assert len(repo.history('2'))==1
        changed=s['rows'].copy(); changed[EXPECTED]=date(2029,1,1)
        with pytest.raises(HistoryConflict):
            repo.save(s['rows'],changed,s,baseline=s['rows'],expected_revisions={'1':1})
    # Une sauvegarde de la base existait avant la suppression.
    assert path.with_suffix('.previous.sqlite3').exists()
    with OverdueHistory(path) as repo:
        assert repo.save(s['rows'],changed,s,baseline=s['rows'],expected_revisions={})['saved']==1


def test_ui_delete_confirmation_and_company_isolation(tmp_path):
    path=tmp_path/'history.sqlite3'; seed(path)
    with patch('opencell.ui.overdue.history_path',return_value=path):
        app=AppTest.from_string("from opencell.ui.overdue import render_date_history; render_date_history('1')").run(timeout=20)
        assert app.button(key='overdue_delete_history').disabled
        app.multiselect(key='overdue_delete_targets_1').set_value(['1']).run(timeout=20)
        assert app.button(key='overdue_delete_history').disabled
        next(c for c in app.checkbox if c.key.startswith('overdue_delete_confirm_')).check().run(timeout=20)
        app.button(key='overdue_delete_history').click().run(timeout=20)
        assert not app.exception and app.success
    with OverdueHistory(path) as repo:
        assert repo.history('1')==[] and len(repo.history('2'))==1


def test_reset_only_selected_dates():
    from opencell.ui.overdue import reset_deleted_dates
    s=snapshot(); edited=s['rows'].copy(); edited[EXPECTED]=date(2028,1,1)
    state={'overdue_snapshot':(None,s),'overdue_frame':edited.copy(),
           'overdue_save_baseline':edited.copy(),'overdue_history_revisions':{'1':1},
           'overdue_origins':{'1':('manual',None)},'overdue_version':1}
    with patch('opencell.ui.overdue.st.session_state',state):
        reset_deleted_dates('2',{'1'})
        assert state['overdue_frame'].equals(edited)
        reset_deleted_dates('1',{'1'})
        assert state['overdue_frame'].equals(s['rows'])
        assert state['overdue_save_baseline'].equals(s['rows'])
        assert state['overdue_history_revisions']=={}
