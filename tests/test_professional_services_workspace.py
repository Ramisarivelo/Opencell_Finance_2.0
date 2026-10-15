from datetime import date
from dataclasses import replace

import pytest
from streamlit.testing.v1 import AppTest

from opencell.billing.mrr_input import ProfessionalServiceRow, SQLiteMRRRepository
from opencell.ui.professional_services import simulate, summary, comparison, save_draft, month_range


def sample():
    return ProfessionalServiceRow('BC', 'Alpiq', '2026-01', 100, vat_percent=20).normalized()


def test_crud_and_totals_are_separate_from_mrr_movements():
    first = sample()
    second = replace(first, period=date(2026, 2, 1), amount_ht=200)
    added = simulate([first], 'Ajouter', [second])
    changed = simulate(added, 'Modifier', [replace(first, amount_ht=150, vat_percent=0)], first.key)
    assert summary(changed, annual=True)['Montant HT (€)'].tolist() == [350]
    assert comparison(added, changed)['HT après'].tolist() == [150]
    assert simulate(changed, 'Supprimer', selected=first.key) == [second.normalized()]
    with pytest.raises(ValueError, match='existe déjà'):
        simulate(added, 'Ajouter', [second])
    with pytest.raises(ValueError):
        month_range('2026-02', '2026-01')


def test_many_edits_only_explicit_save_creates_history(tmp_path):
    path = tmp_path / 'ps.sqlite3'
    rows = [sample()]
    for amount in range(101, 111):
        rows = simulate(rows, 'Modifier', [replace(rows[0], amount_ht=amount)], rows[0].key)
    assert not path.exists()
    mrr, first = save_draft(path, 'PS test', rows)
    _, second = save_draft(path, 'PS test', [], mrr_id=mrr, parent=first)
    with SQLiteMRRRepository(path) as repo:
        assert len(repo.list_versions(mrr)) == 2
        repo.delete_draft(second, expected_revision=repo.get_version(second)['revision'])
        assert [v['id'] for v in repo.list_versions(mrr)] == [first]
        assert repo.read_professional_services(first)['rows'][0]['amount_ht'] == '110.00'
        assert repo.read_rows(first) == []


def test_ui_edit_preview_save_load_delete(tmp_path):
    path = tmp_path / 'ps.sqlite3'
    app = AppTest.from_string(f'''
from pathlib import Path
import streamlit as st
from opencell.ui.professional_services import render
from opencell.billing.mrr_input import ProfessionalServiceRow
if 'ps_rows' not in st.session_state:
    st.session_state.ps_rows = [ProfessionalServiceRow('BC','Alpiq','2026-01',100,project_code='PS-ALPIQ',vat_percent=20).normalized(),
                               ProfessionalServiceRow('SF','DEMOCLIENTAB','2026-02',300,project_code='PS-BABILOU',vat_percent=0).normalized()]
render(Path({str(path)!r}))
''').run(timeout=20)
    assert not app.exception
    app.radio(key='ps_action').set_value('Modifier').run()
    assert app.number_input[0].value == 100
    app.selectbox(key='ps_edit_client').set_value('DEMOCLIENTAB').run()
    assert app.number_input[0].value == 300
    app.number_input[0].set_value(450)
    next(b for b in app.button if b.label == 'Prévisualiser les changements PS').click().run()
    assert not app.exception
    assert not path.exists()
    app.button(key='ps_confirm').click().run()
    assert not app.exception
    assert app.session_state['ps_rows'][1].amount_ht == 450
    assert not path.exists()
    app.button(key='ps_save').click().run()
    assert not app.exception
    app.radio(key='ps_action').set_value('Supprimer').run()
    next(b for b in app.button if b.label == 'Prévisualiser les changements PS').click().run()
    app.button(key='ps_confirm').click().run()
    assert len(app.session_state['ps_rows']) == 1
    with SQLiteMRRRepository(path) as repo:
        mrr = repo.list_mrrs()[0]['id']
        assert len(repo.list_versions(mrr)) == 1
    app.button(key='ps_history_load').click().run()
    assert not app.exception
    app.button(key='ps_confirm').click().run()
    assert not app.exception
    assert len(app.session_state['ps_rows']) == 2
    app.checkbox[0].check().run()
    app.button(key='ps_history_delete').click().run()
    assert not app.exception
    assert len(app.session_state['ps_rows']) == 2  # La suppression historique ne détruit pas le travail courant.
    with SQLiteMRRRepository(path) as repo:
        assert repo.list_versions(mrr) == []


def test_ui_creation_over_multiple_months_preserves_zero_vat(tmp_path):
    path = tmp_path / 'ps.sqlite3'
    app = AppTest.from_string(f'''
from pathlib import Path
from opencell.ui.professional_services import render
render(Path({str(path)!r}))
''').run(timeout=20)
    assert not app.exception
    next(x for x in app.text_input if x.label == 'Client PS').set_value('Nouveau client').run()
    next(x for x in app.text_input if x.label == 'Projet PS').set_value('PS-NOUVEAU').run()
    next(x for x in app.date_input if x.label == 'Début de période PS').set_value(date(2027, 1, 1))
    next(x for x in app.date_input if x.label == 'Fin de période PS').set_value(date(2027, 3, 1))
    app.number_input[0].set_value(200)
    next(x for x in app.selectbox if x.label == 'TVA PS').set_value('0 %')
    next(b for b in app.button if b.label == 'Prévisualiser les changements PS').click().run()
    assert not app.exception
    app.button(key='ps_confirm').click().run()
    assert not app.exception
    rows = app.session_state['ps_rows']
    assert len(rows) == 3
    assert all(r.amount_ht == 200 and r.vat_percent == 0 for r in rows)
    assert not path.exists()


def test_invalid_import_cannot_be_saved_as_working_copy(tmp_path):
    with pytest.raises(ValueError, match='anomalies bloquantes'):
        save_draft(tmp_path / 'ps.sqlite3', 'PS', [sample()], source_report={'valid': False})
    assert not (tmp_path / 'ps.sqlite3').exists()
