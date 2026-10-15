"""Validation native pendant la saisie et refus serveur des valeurs non conformes."""
import pytest
from streamlit.testing.v1 import AppTest
from opencell.ui.mrr_form_controls import validate_text, text_rule


@pytest.mark.parametrize('kind,bad', [('client','Client2'),('client',"'')=$*"),
    ('SU','PS001'),('PS','SU001'),('product','=Licence'),('products','Licence, =Support')])
def test_invalid_inputs_are_rejected(kind,bad):
    with pytest.raises(ValueError): validate_text(bad,kind)


@pytest.mark.parametrize('kind,good', [('client','Énergie d’Ici'),('SU','SU-001'),
    ('PS','PS-002'),('product','Licence 2'),('products','Licence 2, Support'),
    ('name','Brouillon 2026')])
def test_valid_inputs_remain_usable(kind,good):
    assert validate_text(good,kind)==good


def test_live_field_rejects_invalid_server_value_without_losing_previous():
    app=AppTest.from_string('''
import streamlit as st
from opencell.ui.mrr_form_controls import live_text
value=live_text(st,'Client',kind='client',key='client')
st.write(value)
''', default_timeout=20).run()
    assert not app.exception
    widget=app.text_input(key='client')
    assert not widget.proto.validate_regex  # Les erreurs doivent atteindre le serveur.
    assert widget.proto.live_debounce_ms==250
    widget.set_value('Alpiq').run()
    assert app.text_input(key='client').value=='Alpiq'
    app.text_input(key='client').set_value('Alpiq2').run()
    assert not app.exception
    assert app.text_input(key='client').value=='Alpiq'
    assert not app.error
    app.text_input(key='client').set_value('DEMOCLIENTAB').run()
    assert not app.error
    app.text_input(key='client').set_value('').run()
    assert app.text_input(key='client').value==''


def test_new_client_cannot_restore_previous_clients_project():
    app=AppTest.from_string('''
import streamlit as st
from opencell.ui.mrr_form_controls import live_text, reset_scope
client=live_text(st,'Client',kind='client',key='client')
reset_scope('scope',client,'project')
live_text(st,'Projet',kind='SU',key='project')
''', default_timeout=20).run()
    app.text_input(key='client').set_value('Alpiq').run()
    app.text_input(key='project').set_value('SU-ALPIQ').run()
    app.text_input(key='client').set_value('DEMOCLIENTAB').run()
    app.text_input(key='project').set_value('PS-ERREUR').run()
    assert not app.exception
    assert app.text_input(key='project').value==''
    assert app.session_state['project_accepted']==''


def test_mrr_add_blocks_missing_amount_and_discards_stale_preview():
    app = AppTest.from_string('''
from opencell.ui.mrr_manager import _render_creation_assistant, _grids_from_rows
_render_creation_assistant(_grids_from_rows([])[0], embedded=True)
''', default_timeout=20).run()
    assert app.button(key='mrr_assistant_preview').disabled
    for name, value in [('client','Alpiq'), ('project','SU001'), ('products','Licence')]:
        app.text_input(key='mrr_assistant_'+name).set_value(value).run()
    app.button(key='mrr_assistant_preview').click().run()
    assert not app.exception
    assert app.button(key='mrr_input_confirm_assistant').disabled
    app.selectbox(key='mrr_assistant_fill').set_value('Montant mensuel constant').run()
    assert 'mrr_input_pending_assistant' not in app.session_state
    app.button(key='mrr_assistant_preview').click().run()
    assert not app.button(key='mrr_input_confirm_assistant').disabled
    app.text_input(key='mrr_assistant_client').set_value('{)=°').run()
    assert app.button(key='mrr_assistant_preview').disabled
    assert 'mrr_input_pending_assistant' not in app.session_state
    assert not app.exception


def test_ps_add_blocks_invalid_field_and_discards_stale_preview(tmp_path):
    app = AppTest.from_string(f'''
from pathlib import Path
from opencell.ui.professional_services import render
render(Path({str(tmp_path/'ps.sqlite3')!r}))
''', default_timeout=20).run()
    preview = lambda: next(b for b in app.button if b.label=='Prévisualiser les changements PS')
    assert preview().disabled
    next(w for w in app.text_input if w.label=='Client PS').set_value('Alpiq').run()
    next(w for w in app.text_input if w.label=='Projet PS').set_value('PS001').run()
    preview().click().run()
    assert 'ps_pending' in app.session_state
    next(w for w in app.text_input if w.label=='Produit PS (facultatif)').set_value('Conseil (').run()
    assert not app.exception
    assert preview().disabled
    assert 'ps_pending' not in app.session_state
    assert not any(b.key=='ps_confirm' for b in app.button)
    next(w for w in app.text_input if w.label=='Produit PS (facultatif)').set_value('Conseil').run()
    assert not preview().disabled
    preview().click().run()
    app.button(key='ps_confirm').click().run()
    assert not app.exception
    assert len(app.session_state['ps_rows']) == 1
    assert app.session_state['ps_rows'][0].product == 'Conseil'
