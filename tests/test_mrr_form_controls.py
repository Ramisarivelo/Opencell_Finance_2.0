from pathlib import Path
import pytest
from streamlit.testing.v1 import AppTest
from opencell.ui.mrr_form_controls import project_code


@pytest.mark.parametrize('value,prefix', [('PS001','SU'),('SU001','PS'),('', 'SU'),('ALPIQ','PS')])
def test_reject_wrong_project_prefix(value,prefix):
    with pytest.raises(ValueError,match=prefix): project_code(value,prefix)


def test_valid_trimmed_codes():
    assert project_code(' SU-001 ', 'SU')=='SU-001'
    assert project_code('PS2026','PS')=='PS2026'


def test_mrr_consult_filters_cascade_and_reset():
    app=AppTest.from_string("""
from opencell.ui.mrr_manager import _render_movements,_grids_from_rows
from opencell.billing.mrr_input import MRRInputRow
rows=[MRRInputRow('BC',c,p,product,'Monthly','2026-01',100) for c,p,product in
      [('Alpiq','SU-A','Licence A'),('DEMOCLIENTAB','SU-B','Licence B')]]
grids,_=_grids_from_rows(rows)
_render_movements(grids,embedded=True)
""").run(timeout=20)
    assert not app.exception
    app.multiselect(key='mrr_movements_filter_Client').set_value(['Alpiq']).run()
    assert app.multiselect(key='mrr_movements_filter_Projet (code)').options==['SU-A']
    app.multiselect(key='mrr_movements_filter_Projet (code)').set_value(['SU-A']).run()
    app.multiselect(key='mrr_movements_filter_Client').set_value(['DEMOCLIENTAB']).run()
    assert not app.exception
    assert app.multiselect(key='mrr_movements_filter_Projet (code)').value==[]
    assert app.multiselect(key='mrr_movements_filter_Projet (code)').options==['SU-B']
    assert app.multiselect(key='mrr_movements_filter_Produit').options==['Licence B']


def test_mrr_creation_blocks_ps_project():
    app=AppTest.from_string("""
from opencell.ui.mrr_manager import _render_creation_assistant,_grids_from_rows
_render_creation_assistant(_grids_from_rows([])[0],embedded=True)
""").run(timeout=20)
    for name,value in [('client','Alpiq'),('project','PS001'),('products','Licence')]:
        app.text_input(key='mrr_assistant_'+name).set_value(value)
    assert app.button(key='mrr_assistant_preview').disabled
    assert not app.exception
    assert any('SU' in e for e in app.session_state['mrr_input_assistant_errors'])
    assert 'mrr_input_pending_assistant' not in app.session_state


def test_ps_suggestions_and_prefix_guard(tmp_path):
    app=AppTest.from_string(f"""
from pathlib import Path
import streamlit as st
from opencell.ui.professional_services import render
from opencell.billing.mrr_input import ProfessionalServiceRow
st.session_state.setdefault('ps_rows', [ProfessionalServiceRow('BC',c,'2026-01',100,p,product).normalized()
    for c,p,product in [('Alpiq','PS-A','Conseil'),('DEMOCLIENTAB','PS-B','Formation')]])
render(Path({str(tmp_path/'ps.sqlite3')!r}))
""").run(timeout=20)
    next(w for w in app.selectbox if w.label=='Client PS existant').set_value('Alpiq').run()
    assert next(w for w in app.selectbox if w.label=='Projet PS existant').options==['Nouveau…','PS-A']
    next(w for w in app.selectbox if w.label=='Projet PS existant').set_value('PS-A').run()
    assert next(w for w in app.selectbox if w.label=='Produit PS (facultatif) existant').options==['Nouveau…','Conseil']
    next(w for w in app.selectbox if w.label=='Client PS existant').set_value('DEMOCLIENTAB').run()
    assert next(w for w in app.text_input if w.label=='Projet PS').value==''
    next(w for w in app.text_input if w.label=='Projet PS').set_value('SU-INVALIDE').run()
    assert next(w for w in app.button if w.label=='Prévisualiser les changements PS').disabled
    assert not app.exception
    assert any('Complétez' in e.value for e in app.caption)
    assert 'ps_pending' not in app.session_state


def test_full_page_grid_filters_are_scoped(tmp_path,monkeypatch):
    from opencell.ui import mrr_manager as m
    from opencell.billing.mrr_input import SQLiteMRRRepository, MRRInputRow
    from test_mrr_refonte_final import SCRIPT
    path=tmp_path/'mrr.sqlite3'; monkeypatch.setattr(m,'_database_path',lambda:path)
    with SQLiteMRRRepository(path) as repo:
        mid=repo.create_mrr('Filtres'); version=repo.create_version(mid)
        repo.save_rows(version,[MRRInputRow(s,c,p,'Licence','Monthly','2026-01',100)
            for s in ('BC','SF') for c,p in [('Alpiq','SU-A'),('DEMOCLIENTAB','SU-B')]])
    app=AppTest.from_string(SCRIPT).run(timeout=30)
    assert not app.exception
    app.multiselect(key='mrr_filter_BC_Client').set_value(['Alpiq']).run(timeout=30)
    assert app.multiselect(key='mrr_filter_BC_Projet (code)').options==['SU-A']
    app.multiselect(key='mrr_filter_BC_Projet (code)').set_value(['SU-A']).run(timeout=30)
    app.multiselect(key='mrr_filter_BC_Client').set_value(['DEMOCLIENTAB']).run(timeout=30)
    assert not app.exception
    assert app.multiselect(key='mrr_filter_BC_Projet (code)').options==['SU-B']
    assert app.multiselect(key='mrr_filter_BC_Projet (code)').value==[]
    with SQLiteMRRRepository(path) as repo: assert len(repo.read_rows(version))==4


@pytest.mark.parametrize('value', ["'')=$*", '12345', 'Alpiq2', '=Alpiq', 'Alpiq*', 'Alpiq\nTest', 'Alpiq)', 'Alpiq (Test'])
def test_invalid_client_names(value):
    from opencell.ui.mrr_form_controls import business_name
    with pytest.raises(ValueError): business_name(value, 'Client')


@pytest.mark.parametrize('value', ["Energie d’Ici", "L'Oréal", 'DEMOCLIENTAJ', 'Société (France)', 'AT&T'])
def test_valid_client_names(value):
    from opencell.ui.mrr_form_controls import business_name
    assert business_name(value, 'Client') == value


@pytest.mark.parametrize('value', ['SU', 'SU=$*', 'SU A', 'SU-ABC/', 'PS=123'])
def test_invalid_project_characters(value):
    with pytest.raises(ValueError): project_code(value, value[:2])


def test_products_allow_versions_and_optional_ps():
    from opencell.ui.mrr_form_controls import validate_identity
    assert validate_identity('Alpiq', 'SUALQ-FR-B2C', 'License On-Premises 2', 'SU')[2]=='License On-Premises 2'
    assert validate_identity('Alpiq', 'PS-A', '', 'PS', optional_product=True)[2]==''
    with pytest.raises(ValueError): validate_identity('Alpiq','SU-A','123','SU')
    with pytest.raises(ValueError): validate_identity('Alpiq','SU-A','Licence*','SU')


@pytest.mark.parametrize('field,value', [('client','123'),('client',"'')=$*"),('products','{)=°')])
def test_invalid_assistant_identity_cannot_be_staged(field,value):
    app=AppTest.from_string("""
from opencell.ui.mrr_manager import _render_creation_assistant,_grids_from_rows
_render_creation_assistant(_grids_from_rows([])[0],embedded=True)
""").run(timeout=20)
    for name,valid in [('client','Alpiq'),('project','SU001'),('products','Licence')]:
        app.text_input(key='mrr_assistant_'+name).set_value(value if name==field else valid)
    assert app.button(key='mrr_assistant_preview').disabled
    assert not app.exception
    assert app.session_state['mrr_input_assistant_errors']
    assert 'mrr_input_pending_assistant' not in app.session_state
