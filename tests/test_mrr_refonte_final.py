import pytest
from streamlit.testing.v1 import AppTest
from opencell.billing.mrr_input import MRRInputRow, SQLiteMRRRepository
from opencell.ui import mrr_manager


SCRIPT = '''
import streamlit as st
from opencell.ui import mrr_manager as m
if "mrr_input_result" not in st.session_state:
    option = m._draft_options()[0]
    imported, grids = m._load_draft(option)
    st.session_state.mrr_input_result = imported
    st.session_state.mrr_input_grids = grids
    st.session_state.mrr_input_mrr_id = option["mrr"]["id"]
    st.session_state.mrr_input_version_id = option["version"]["id"]
m.render()
'''


@pytest.mark.parametrize("action,initial,amount,expected", [
    ("Modifier", 120, 30, 130),
    ("Supprimer", 120, None, 100)])
def test_final_page_version_export_and_billing(tmp_path, monkeypatch, action, initial, amount, expected):
    path = tmp_path / "mrr.sqlite3"
    monkeypatch.setattr(mrr_manager, "_database_path", lambda: path)
    with SQLiteMRRRepository(path) as repo:
        mid = repo.create_mrr("Recette")
        old = repo.create_version(mid)
        repo.save_rows(old, [MRRInputRow(s, "Client", "SU-P", "Licence", "Monthly", month, value)
            for s in ("BC", "SF") for month, value in (("2026-01", 100), ("2026-02", initial), ("2026-03", initial))])
        previous = repo.read_rows(old)
    app = AppTest.from_string(SCRIPT).run(timeout=30)
    assert not app.exception
    labels = {e.label for e in app.expander}
    assert {"Historique et Summary", "Clients par mouvement MRR", "Exports MRR Input 3.0"} <= labels
    assert not {"Impact annuel", "Modifier une identité / une période", "Suppression, arrêt et archivage",
                "Assistant — ajouter un projet / produit et des mois"} & labels
    assert len(app.get("download_button")) >= 4
    app.radio(key="mrr_movement_action").set_value(action).run()
    app.selectbox(key="mrr_movement_period").select_index(1).run()
    app.selectbox(key="mrr_movement_type").set_value("Upsell").run()
    app.radio(key="mrr_movement_scope").set_value("Tous les mois suivants").run()
    if amount is not None:
        app.number_input(key="mrr_movement_amount").set_value(amount).run()
    app.button(key="mrr_movement_preview").click().run()
    assert not app.exception
    app.button(key="mrr_movement_confirm").click().run()
    assert not app.exception
    current = app.session_state["mrr_input_version_id"]
    assert current != old
    with SQLiteMRRRepository(path) as repo:
        assert repo.read_rows(old) == previous
        saved = repo.read_rows(current)
        assert len(repo.list_versions(mid)) == 2
    assert [float(r["mrr"]) for r in saved if r["scenario"] == "BC"] == [100, expected, expected]
    app.button(key="mrr_input_use_billing").click().run()
    assert not app.exception
    reader = app.session_state["mrr_input_billing_reader"]
    assert set(reader["data"]["scenario"]) == {"BC", "SF"}
    assert reader["recap"]["available"]
    assert len(app.get("download_button")) >= 4
