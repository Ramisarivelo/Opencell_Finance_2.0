from datetime import date
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock, patch
from zipfile import ZipFile
import json
import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.worksheet.table import Table
from test_overdue import Client
from opencell.integrations.pennylane.overdue import extract_overdue, EXPECTED
from opencell.integrations.overdue_cloud_workbook import prepare_workbook, FIELDS
from opencell.integrations.overdue_cloud import prepare, publish, check_publication, CloudClient


def fixture():
    s=extract_overdue(Client(),today=date(2026,10,8))
    wb=Workbook(); ws=wb.active; ws.title='overdue_invoices'; ws.append(FIELDS)
    for row in s['rows'][FIELDS].itertuples(index=False,name=None): ws.append(list(row))
    ws.add_table(Table(displayName='Overdue_invoices_XLS',ref='A1:H3'))
    other=wb.create_sheet('Revenue'); other['A1']='=SUM(1,2)'
    output=BytesIO(); wb.save(output)
    return s,output.getvalue()


def test_workbook_date_only_update_add_preservation_and_noop():
    s,data=fixture(); edited=s['rows'].copy(); edited[EXPECTED]=date(2028,1,1)
    new=edited.iloc[[0]].copy(); new['Invoice Line ID']='12'
    import pandas as pd
    content,counts,preview=prepare_workbook(data,pd.concat([edited,new],ignore_index=True))
    assert counts=={'added_rows':1,'updated_rows':2,'unchanged_rows':0}
    wb=load_workbook(BytesIO(content))
    assert wb['overdue_invoices']['H2'].value==date(2028,1,1)
    assert wb['overdue_invoices']['A4'].value=='OPEN-1'
    assert wb['overdue_invoices'].tables['Overdue_invoices_XLS'].ref=='A1:H4'
    with ZipFile(BytesIO(data)) as old, ZipFile(BytesIO(content)) as changed:
        for name in old.namelist():
            if name not in ('xl/worksheets/sheet1.xml','xl/tables/table1.xml'):
                assert old.read(name)==changed.read(name),name
    result,counts,_=prepare_workbook(content,pd.concat([edited,new],ignore_index=True))
    assert result==content and counts['unchanged_rows']==3


def test_source_conflicts_duplicates_and_blank_date():
    s,data=fixture(); different=s['rows'].copy(); different.loc[0,'Amount Incl VAT']=200
    with pytest.raises(ValueError,match='Conflit'): prepare_workbook(data,different)
    wb=load_workbook(BytesIO(data)); ws=wb['overdue_invoices']; ws['H2']=None
    output=BytesIO(); wb.save(output)
    _,counts,_=prepare_workbook(output.getvalue(),s['rows'])
    assert counts['updated_rows']==1
    ws['B3']=ws['B2'].value; output=BytesIO(); wb.save(output)
    with pytest.raises(ValueError,match='dupliquées'): prepare_workbook(output.getvalue(),s['rows'])
    with pytest.raises(ValueError,match='Feuille absente'): prepare_workbook(data,s['rows'],'missing')


def fake_client(data):
    client=Mock()
    client.config={'PENNYLANE_COMPANY_ID':'1','POWERBI_WORKSPACE_ID':'w','POWERBI_DATASET_ID':'d','sheet':'overdue_invoices'}
    client.source.return_value=('https://example.sharepoint.com/Revenue.xlsx','drive',{'id':'file','eTag':'v1'})
    client.download.return_value=data
    client.graph.return_value.json.return_value={'eTag':'v1'}
    client.start_refresh.return_value='r1'
    client.refresh_status.return_value='Completed'
    return client


def test_publish_refresh_verify_and_recovery_state(tmp_path):
    s,data=fixture(); client=fake_client(data); edited=s['rows'].copy(); edited[EXPECTED]=date(2028,1,1)
    plan=prepare(client,s['rows'],edited,s)
    with patch('opencell.integrations.overdue_cloud.user_data_directory',return_value=tmp_path):
        state=publish(client,plan)
        assert state['status']=='refresh_pending' and client.upload.call_count==1
        assert check_publication(client,'1')['status']=='verified'
        client.verify.assert_called_once()
        assert len(list(tmp_path.rglob('*.xlsx')))==1
        client.start_refresh.side_effect=ValueError('refus')
        with pytest.raises(ValueError,match='refus'): publish(client,plan)
        state=json.loads(next(tmp_path.rglob('last_publication.json')).read_text())
        assert state['status']=='source_saved'
        client.upload.side_effect=ValueError('Source modifiée')
        client.start_refresh.reset_mock()
        with pytest.raises(ValueError,match='Source modifiée'): publish(client,plan)
        client.start_refresh.assert_not_called()


def test_stale_source_and_noop_never_upload(tmp_path):
    s,data=fixture(); client=fake_client(data)
    client.graph.return_value.json.return_value={'eTag':'v2'}
    with pytest.raises(ValueError,match='modifiée'): prepare(client,s['rows'],s['rows'],s)
    client.graph.return_value.json.return_value={'eTag':'v1'}
    plan=prepare(client,s['rows'],s['rows'],s)
    with patch('opencell.integrations.overdue_cloud.user_data_directory',return_value=tmp_path): publish(client,plan)
    client.upload.assert_not_called()


def test_graph_upload_ifmatch_without_bearer_on_upload_url():
    c=CloudClient({'POWERBI_WORKSPACE_ID':'w','POWERBI_DATASET_ID':'d'})
    c.graph=Mock(return_value=SimpleNamespace(json=lambda:{'uploadUrl':'https://example.sharepoint.com/upload'}))
    c.request=Mock(return_value=SimpleNamespace(status_code=200,json=lambda:{}))
    c.upload({'drive':'drive','item':'item','etag':'v1','content':b'abc'})
    assert c.graph.call_args.kwargs['headers']=={'If-Match':'v1'}
    assert 'resource' not in c.request.call_args.kwargs
    assert c.request.call_args.kwargs['headers']['Content-Range']=='bytes 0-2/3'


def test_refresh_matches_exact_request_and_verification_rejects_wrong_dates():
    c=CloudClient({'POWERBI_WORKSPACE_ID':'w','POWERBI_DATASET_ID':'d','verify_table':'Fact_Revenue'})
    c.powerbi=Mock(return_value=SimpleNamespace(json=lambda:{'value':[{'requestId':'other','status':'Completed'}]}))
    assert c.refresh_status('wanted')=='Unknown'
    c.powerbi=Mock(return_value=SimpleNamespace(json=lambda:{'results':[{'tables':[{'rows':[{'[Invoice]':'OPEN-1','[Line]':'10','[Expected]':'2027-01-01'}]}]}]}))
    with pytest.raises(ValueError,match='non confirmée'):
        c.verify([{'Invoice ID':'OPEN-1','Invoice Line ID':'10',EXPECTED:'2028-01-01'}])


def test_cloud_ui_prepare_confirm_publish_and_verify(tmp_path):
    from streamlit.testing.v1 import AppTest
    s,data=fixture(); client=fake_client(data)
    edited=s['rows'].copy(); edited[EXPECTED]=date(2028,1,1)
    with patch('opencell.integrations.overdue_cloud.configuration',return_value=client.config), patch('opencell.integrations.overdue_cloud.CloudClient',return_value=client), patch('opencell.integrations.overdue_cloud.user_data_directory',return_value=tmp_path):
        script="""
from datetime import date
from test_overdue_cloud import fixture
from opencell.ui.overdue import render_powerbi_loading
from opencell.integrations.pennylane.overdue import EXPECTED
s,_=fixture()
f=s['rows'].copy(); f[EXPECTED]=date(2028,1,1)
render_powerbi_loading(f,s)
"""
        app=AppTest.from_string(script).run(timeout=20)
        app.button(key='overdue_powerbi_load').click().run(timeout=20)
        assert not app.exception and not app.error
        client.upload.assert_not_called()
        assert app.button(key='overdue_cloud_publish').disabled
        next(c for c in app.checkbox if c.key.startswith('overdue_cloud_confirm_')).check().run(timeout=20)
        app.button(key='overdue_cloud_publish').click().run(timeout=20)
        assert not app.exception and not app.error
        assert client.upload.call_count==1
        app.button(key='overdue_cloud_check').click().run(timeout=20)
        assert any('dates vérifiées' in message.value for message in app.success)


def test_permission_denial_and_failed_refresh_not_success(tmp_path):
    c=CloudClient({'POWERBI_WORKSPACE_ID':'w','POWERBI_DATASET_ID':'d'})
    c.tokens['https://graph.microsoft.com']='fake-token'
    response=Mock(ok=False,status_code=403)
    with patch('opencell.integrations.overdue_cloud.requests.request',return_value=response):
        with pytest.raises(ValueError,match='403'): c.graph('GET','/sites/site')
    s,data=fixture(); client=fake_client(data); changed=s['rows'].copy(); changed[EXPECTED]=date(2028,1,1)
    plan=prepare(client,s['rows'],changed,s)
    with patch('opencell.integrations.overdue_cloud.user_data_directory',return_value=tmp_path):
        publish(client,plan)
        client.refresh_status.return_value='Failed'
        assert check_publication(client,'1')['status']=='refresh_failed'
        client.verify.assert_not_called()
