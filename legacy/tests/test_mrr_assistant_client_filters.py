import pandas as pd

from opencell.ui.mrr_manager import _assistant_identity_options


def test_options_by_client_and_project():
    rows = pd.DataFrame([[' A ', 'P1', 'Licence'], ['A', 'P2', 'Support'],
                         ['B', 'P1', 'Autre'], ['A', 'P1', 'Licence'],
                         [None, None, None]], columns=['Client', 'Projet (code)', 'Produit'])
    assert _assistant_identity_options(rows) == (['A', 'B'], [], [])
    assert _assistant_identity_options(rows, 'A') == (['A', 'B'], ['P1', 'P2'], ['Licence', 'Support'])
    assert _assistant_identity_options(rows, 'A', 'P1')[2] == ['Licence']
    assert _assistant_identity_options(rows, 'B', 'P1')[2] == ['Autre']
    assert _assistant_identity_options(rows, 'Nouveau…')[1:] == ([], [])


def test_ui_resets_dependent_fields_and_keeps_new_creation():
    from streamlit.testing.v1 import AppTest
    app = AppTest.from_string('''
import pandas as pd
from opencell.ui.mrr_manager import _render_creation_assistant, INPUT_COLUMNS
rows = pd.DataFrame([
    ['A','P1','Licence','Monthly','2026-01',100],
    ['A','P2','Support','Monthly','2026-01',200],
    ['B','P1','Autre','Monthly','2026-01',300],
    ['B','PB','Services','Monthly','2026-01',400]], columns=INPUT_COLUMNS)
_render_creation_assistant({'BC': rows}, embedded=True)
''').run(timeout=20)
    assert not app.exception
    assert app.radio(key='mrr_assistant_vat').value == '20 %'
    app.radio(key='mrr_assistant_vat').set_value('0 % — non appliquée').run()
    assert app.radio(key='mrr_assistant_vat').value == '0 % — non appliquée'
    assert not app.exception
    assert app.selectbox(key='mrr_assistant_project_choice').options == ['Nouveau…']
    app.selectbox(key='mrr_assistant_client_choice').select('A').run()
    assert app.selectbox(key='mrr_assistant_project_choice').options == ['Nouveau…', 'P1', 'P2']
    assert app.selectbox(key='mrr_assistant_product_choice').options == ['Nouveau…', 'Licence', 'Support']
    app.selectbox(key='mrr_assistant_project_choice').select('P1').run()
    app.selectbox(key='mrr_assistant_product_choice').select('Licence').run()
    assert app.text_input(key='mrr_assistant_products').value == 'Licence'
    app.selectbox(key='mrr_assistant_client_choice').select('B').run()
    assert not app.exception
    assert app.text_input(key='mrr_assistant_project').value == ''
    assert app.text_input(key='mrr_assistant_products').value == ''
    assert app.selectbox(key='mrr_assistant_project_choice').options == ['Nouveau…', 'P1', 'PB']
    app.selectbox(key='mrr_assistant_project_choice').select('P1').run()
    assert app.selectbox(key='mrr_assistant_product_choice').options == ['Nouveau…', 'Autre']
    app.selectbox(key='mrr_assistant_product_choice').select('Autre').run()
    app.selectbox(key='mrr_assistant_project_choice').select('PB').run()
    assert app.text_input(key='mrr_assistant_products').value == ''
    app.selectbox(key='mrr_assistant_client_choice').select('Nouveau…').run()
    app.text_input(key='mrr_assistant_client').set_value('Nouveau client').run()
    app.text_input(key='mrr_assistant_project').set_value('SU-NOUVEAU').run()
    assert app.text_input(key='mrr_assistant_project').value == 'SU-NOUVEAU'
    assert not app.exception
