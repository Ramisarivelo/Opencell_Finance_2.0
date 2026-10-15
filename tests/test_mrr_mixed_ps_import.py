from io import BytesIO
from datetime import datetime
from decimal import Decimal
import openpyxl
import pytest
from streamlit.testing.v1 import AppTest
from opencell.billing.mrr_input import import_workbook, import_professional_services


def mixed(amount=250, duplicate=False):
    book=openpyxl.Workbook();book.remove(book.active)
    for title in ('Board - Forecast','Sales - Funnel'):
        s=book.create_sheet(title)
        s.append(['Client','Projet (code)','Produit','Fréquence','Mois','MRR (€)'])
        s.append(['Alpiq','SU001','Licence','Monthly',datetime(2026,1,1),1000])
        ps=['Alpiq','PS001','Conseil',None,datetime(2026,1,1),amount]
        s.append(ps)
        if duplicate:s.append(ps)
    out=BytesIO();book.save(out);book.close();return out.getvalue()


def test_mixed_file_separates_ps_without_inventing_frequency():
    raw=mixed(-25)
    result=import_workbook(raw);ps=import_professional_services(raw)
    assert result.valid and ps.valid
    assert len(result.input_rows)==2 and len(result.ps_import.rows)==2
    assert result.ps_import.rows==ps.rows
    assert {r.scenario for r in ps.rows}=={'BC','SF'}
    assert all(r.project_code=='SU001' for r in result.input_rows)
    assert all(r.amount_ht==Decimal('-25') for r in ps.rows)
    assert {i.code for i in result.issues}=={'NEGATIVE_PS_AMOUNT'}


@pytest.mark.parametrize('amount,duplicate',[(None,False),('=1+2',False),(100,True)])
def test_invalid_ps_blocks_both_readers(amount,duplicate):
    raw=mixed(amount,duplicate)
    assert not import_professional_services(raw).valid
    assert not import_workbook(raw).valid


def test_main_upload_loads_ps_once_and_preserves_manual_changes(tmp_path):
    path=tmp_path/'mixed.xlsx';path.write_bytes(mixed())
    script=f'''
import streamlit as st
from pathlib import Path
from unittest.mock import patch
from io import BytesIO
from opencell.ui import mrr_manager as m
upload=BytesIO(Path({str(path)!r}).read_bytes());upload.name='mixed.xlsx'
def uploader(*args,**kwargs):
    return upload if kwargs.get('key')=='mrr_input_upload' else None
with patch.object(st,'file_uploader',uploader), patch.object(m,'_database_path',lambda:Path({str(tmp_path/'mrr.sqlite')!r})):
    m.render()
'''
    app=AppTest.from_string(script,default_timeout=30).run()
    assert not app.exception
    assert len(app.session_state['ps_rows'])==2
    assert len(app.session_state['mrr_input_result'].input_rows)==2
    app.session_state['ps_rows']=[]
    app.run()
    assert not app.exception
    assert app.session_state['ps_rows']==[]  # Pas de réimport automatique à chaque interaction.


def test_ps_upload_same_mixed_file_uses_dedicated_section(tmp_path):
    path=tmp_path/'mixed.xlsx';path.write_bytes(mixed())
    script=f'''
import streamlit as st
from pathlib import Path
from unittest.mock import patch
from io import BytesIO
from opencell.ui.professional_services import render
upload=BytesIO(Path({str(path)!r}).read_bytes());upload.name='mixed.xlsx'
with patch.object(st,'file_uploader',lambda *a,**k:upload):
    render(Path({str(tmp_path/'ps.sqlite')!r}))
'''
    app=AppTest.from_string(script,default_timeout=30).run()
    app.button(key='ps_import_analyze').click().run()
    assert not app.exception
    app.button(key='ps_import_preview').click().run()
    app.button(key='ps_confirm').click().run()
    assert not app.exception
    assert len(app.session_state['ps_rows'])==2
    assert all(r.project_code=='PS001' for r in app.session_state['ps_rows'])


def test_existing_ps_requires_confirmation(tmp_path):
    path=tmp_path/'mixed.xlsx';path.write_bytes(mixed())
    app=AppTest.from_string(f'''
import streamlit as st
from pathlib import Path
from opencell.billing.mrr_input import import_workbook,ProfessionalServiceRow
from opencell.ui.professional_services import load_mrr_services
st.session_state.ps_rows=[ProfessionalServiceRow('BC','Autre','2026-01',50,'PS-A','Conseil').normalized()]
load_mrr_services(import_workbook(Path({str(path)!r})))
''',default_timeout=30).run()
    assert not app.exception
    assert app.session_state['ps_rows'][0].client=='Autre'
    assert len(app.session_state['ps_pending']['after'])==2
