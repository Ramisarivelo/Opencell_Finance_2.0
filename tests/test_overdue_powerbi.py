from datetime import date
from copy import deepcopy

import pytest
from openpyxl import load_workbook

from test_overdue import Client
from opencell.integrations.pennylane.overdue import extract_overdue, EXPECTED
from opencell.integrations.overdue_powerbi import TABLE, publish_source


def snapshot():
    return extract_overdue(Client(), today=date(2026, 8, 31))


def test_dates_upsert_backup_and_other_invoices(tmp_path):
    s = snapshot()
    path = tmp_path/'source.xlsx'
    f = s['rows'].copy()
    f[EXPECTED] = date(2026, 12, 1)
    publish_source(s['rows'], f, s, path)
    other = s['rows'].copy()
    other['Invoice ID'] = 'OTHER'
    other['Pennylane Invoice ID'] = '2'
    publish_source(other, other, s, path)
    f[EXPECTED] = date(2027, 1, 15)
    result = publish_source(s['rows'], f, s, path)
    assert result['rows'] == 4
    assert path.with_suffix('.previous.xlsx').exists()
    wb = load_workbook(path)
    assert TABLE in wb[TABLE].tables
    values = list(wb[TABLE].values)[1:]
    assert [r[7].date() for r in values if r[0] == 'OPEN-1'] == [date(2027, 1, 15)]*2
    assert all(isinstance(r[1], str) for r in values)
    wb.close()


def test_protect_source_company_and_lock(tmp_path):
    s = snapshot()
    path = tmp_path/'source.xlsx'
    publish_source(s['rows'], s['rows'], s, path)
    before = path.read_bytes()
    other = dict(s, company_id='2')
    with pytest.raises(ValueError, match='société'):
        publish_source(s['rows'], s['rows'], other, path)
    assert path.read_bytes() == before
    lock = path.with_suffix('.xlsx.lock')
    lock.touch()
    with pytest.raises(ValueError, match='en cours'):
        publish_source(s['rows'], s['rows'], s, path)
    assert path.read_bytes() == before


def test_ui_writes_edited_dates_only_to_source(tmp_path, monkeypatch):
    from streamlit.testing.v1 import AppTest
    import opencell.integrations.overdue_powerbi as integration
    path = tmp_path/'source.xlsx'
    monkeypatch.setattr(integration, 'source_path', lambda _: path)
    app = AppTest.from_string('''
from datetime import date
from test_overdue_powerbi import snapshot
from opencell.ui.overdue import render_local_powerbi_loading
from opencell.integrations.pennylane.overdue import EXPECTED
s = snapshot()
edited = s['rows'].copy()
edited[EXPECTED] = date(2027, 1, 15)
render_local_powerbi_loading(edited, s)
''').run(timeout=20)
    assert not path.exists()
    app.button(key='overdue_powerbi_load').click().run()
    assert not app.exception and not app.error
    assert app.success
    wb = load_workbook(path)
    assert wb[TABLE]['H2'].value.date() == date(2027, 1, 15)
    wb.close()


def test_identical_publication_is_noop_and_source_changes_update(tmp_path):
    s=snapshot(); path=tmp_path/'source.xlsx'
    result=publish_source(s['rows'],s['rows'],s,path)
    assert result['added_rows']==2 and result['updated_rows']==0
    before=path.read_bytes(); stamp=path.stat().st_mtime_ns
    result=publish_source(s['rows'],s['rows'],s,path)
    assert result['unchanged_rows']==2 and result['updated_rows']==0
    assert path.read_bytes()==before and path.stat().st_mtime_ns==stamp
    assert not path.with_suffix('.previous.xlsx').exists()
    changed=s['rows'].copy()
    changed.loc[0,'Amount Incl VAT']=72
    changed.loc[0,'Base Amount Ex VAT']=60
    changed['Billable customer']='Nom corrigé'
    changed['Due date']=date(2026,8,2)
    changed[EXPECTED]=date(2028,1,1)
    result=publish_source(changed,changed,s,path)
    assert result['updated_rows']==2 and result['added_rows']==0
    wb=load_workbook(path)
    assert wb[TABLE]['C2'].value==72
    assert wb[TABLE]['G2'].value=='Nom corrigé'
    assert wb[TABLE]['H2'].value.date()==date(2028,1,1)
    wb.close()
    # Une ligne non présente dans le lot est conservée, une nouvelle est ajoutée.
    new=changed.iloc[[0]].copy(); new['Invoice Line ID']='12'
    result=publish_source(new,new,s,path)
    assert result['rows']==3 and result['added_rows']==1


def test_history_ui_displays_only_current_invoice_version(tmp_path):
    from unittest.mock import patch
    from streamlit.testing.v1 import AppTest
    from opencell.integrations.overdue_history import OverdueHistory
    s=snapshot(); path=tmp_path/'history.sqlite3'
    first=s['rows'].copy(); first[EXPECTED]=date(2027,1,1)
    second=first.copy(); second[EXPECTED]=date(2028,1,1)
    with OverdueHistory(path) as repo:
        repo.save(s['rows'],first,s,baseline=s['rows'],expected_revisions={})
        repo.save(s['rows'],second,s,baseline=first,expected_revisions={'1':1})
        assert len(repo.history('1'))==2
    with patch('opencell.ui.overdue.history_path',return_value=path):
        app=AppTest.from_string("from opencell.ui.overdue import render_date_history; render_date_history('1')").run(timeout=20)
        assert not app.exception
        assert len(app.dataframe[0].value)==1
        assert app.dataframe[0].value.iloc[0]['Nouvelle date']=='2028-01-01'
