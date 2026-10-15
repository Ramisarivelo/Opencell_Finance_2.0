from streamlit.testing.v1 import AppTest


def test_unified_workspace_and_frequency_preview():
    app = AppTest.from_string('''
from opencell.ui import mrr_manager as m
from opencell.billing.mrr_input import MRRInputRow
rows = [MRRInputRow("BC", "Alpiq", "SU-ALPIQ", "Licence", "Monthly", month, amount).normalized()
        for month, amount in [("2026-01", 100), ("2026-02", 120), ("2026-03", 120)]]
grids, _ = m._grids_from_rows(rows)
m._render_movement_workspace(grids)
''').run(timeout=20)
    assert not app.exception
    assert [e.label for e in app.expander] == ["Clients par mouvement MRR"]
    assert [tab.label for tab in app.tabs] == ["Consulter les mouvements", "Ajouter / Modifier / Supprimer un mouvement"]
    assert app.text_input(key="mrr_assistant_client")
    assert not any(item.key == "mrr_movement_type" for item in app.selectbox)
    app.radio(key="mrr_movement_action").set_value("Modifier").run()
    app.selectbox(key="mrr_movement_period").select_index(1).run()
    app.selectbox(key="mrr_movement_type").set_value("Upsell").run()
    assert app.number_input(key="mrr_movement_amount").value == 20
    app.selectbox(key="mrr_movement_frequency").set_value("Annual").run()
    app.number_input(key="mrr_movement_amount").set_value(30).run()
    app.button(key="mrr_movement_preview").click().run()
    assert not app.exception
    simulation = app.session_state["mrr_input_pending_movement"]["simulation"]
    assert simulation.operation.frequency == "Annual"
    assert [r.mrr for r in simulation.after_rows] == [100, 130, 120]
    assert all(r.frequency == "Annual" for r in simulation.after_rows)


def test_creation_is_versioned_and_invalidates_billing(tmp_path, monkeypatch):
    from datetime import date
    from opencell.ui import mrr_manager
    from opencell.billing.mrr_input import SQLiteMRRRepository
    path = tmp_path / "mrr.sqlite3"
    monkeypatch.setattr(mrr_manager, "_database_path", lambda: path)
    app = AppTest.from_string('''
import streamlit as st
from opencell.ui import mrr_manager as m
from opencell.billing.mrr_input import ImportResult
if "mrr_input_grids" not in st.session_state:
    st.session_state.mrr_input_grids = m._grids_from_rows([])[0]
    st.session_state.mrr_input_result = ImportResult("test", "test")
    st.session_state.mrr_input_billing_reader = {"old": True}
m._render_movement_workspace(st.session_state.mrr_input_grids)
''').run(timeout=20)
    for field, value in (("client", "Nouveau client"), ("project", "SU2"), ("products", "Licence")):
        app.text_input(key=f"mrr_assistant_{field}").set_value(value)
    app.selectbox(key="mrr_assistant_frequency").set_value("Quarterly")
    app.selectbox(key="mrr_assistant_fill").set_value("Montant mensuel constant")
    app.date_input(key="mrr_assistant_start").set_value(date(2026, 1, 1)).run()
    app.date_input(key="mrr_assistant_end").set_value(date(2026, 3, 1)).run()
    app.number_input(key="mrr_assistant_fixed_BC").set_value(100)
    app.number_input(key="mrr_assistant_fixed_SF").set_value(200).run()
    app.button(key="mrr_assistant_preview").click().run()
    assert not app.exception
    assert app.radio(key="mrr_movement_action").disabled
    assert not app.button(key="mrr_input_confirm_assistant").disabled
    app.button(key="mrr_input_confirm_assistant").click().run()
    assert not app.exception
    assert app.session_state["mrr_input_billing_reader"] is None
    with SQLiteMRRRepository(path) as repo:
        saved = repo.read_rows(app.session_state["mrr_input_version_id"])
    assert len(saved) == 6
    assert all(row["frequency"] == "Quarterly" for row in saved)
    assert {row["mrr"] for row in saved} == {"100.00", "200.00"}
    assert not app.radio(key="mrr_movement_action").disabled
    app.radio(key="mrr_movement_action").set_value("Modifier").run()
    assert not app.exception
    assert not any(item.key == "mrr_assistant_client" for item in app.text_input)
    app.radio(key="mrr_movement_action").set_value("Ajouter").run()
    assert app.text_input(key="mrr_assistant_client")
