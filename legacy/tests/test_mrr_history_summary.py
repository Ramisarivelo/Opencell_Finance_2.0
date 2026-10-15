from decimal import Decimal

from opencell.billing.mrr_input import MRRInputRow, calculate_mrr
from opencell.billing.mrr_input.movements import movement_report
from opencell.billing.mrr_input.summary import build_summary
from opencell.ui.mrr_manager import _summary_movement_detail


def test_detail_reconciles_with_each_month_and_scenario():
    rows = [MRRInputRow(scenario, client, "P", "Licence", "Monthly", period, amount)
            for scenario in ("BC", "SF")
            for client in ("Alpiq", "Babuillo", "Rakoto")
            for period, amount in (("2026-01", 1000), ("2026-02", 2000),
                                   ("2026-03", 1500), ("2026-04", 0))]
    report, issues = movement_report(rows)
    assert not issues
    summary = build_summary(rows, calculate_mrr(rows).rows)
    for _, monthly in summary.monthly.iterrows():
        for movement in ("New", "Upsell", "Downsell", "Churn"):
            detail = _summary_movement_detail(report, monthly["Scénario"], movement, monthly["Mois"])
            assert detail["Montant (€)"].sum() == monthly[movement]
    detail = _summary_movement_detail(report, "BC", "Upsell")
    assert detail.groupby("Client")["Montant (€)"].sum().to_dict() == {
        name: Decimal("1000") for name in ("Alpiq", "Babuillo", "Rakoto")}
    assert detail["Montant (€)"].sum() == Decimal("3000")


def test_summary_ui_and_plus_details(tmp_path, monkeypatch):
    from streamlit.testing.v1 import AppTest
    from opencell.ui import mrr_manager
    monkeypatch.setattr(mrr_manager, "_database_path", lambda: tmp_path / "history.sqlite3")
    script = '''
from pathlib import Path
from opencell.ui import mrr_manager as manager
from opencell.billing.mrr_input import MRRInputRow, ImportResult, SQLiteMRRRepository
manager._database_path = lambda: Path(DB_PATH)
rows = [MRRInputRow("BC", "Alpiq", "P", "Licence", "Monthly", "2026-01", 1000),
        MRRInputRow("BC", "Alpiq", "P", "Licence", "Monthly", "2026-02", 2000)]
with SQLiteMRRRepository(manager._database_path()) as repo:
    if not repo.list_mrrs():
        mid = repo.create_mrr("Test historique")
        vid = repo.create_version(mid)
        repo.save_rows(vid, rows)
grids, _ = manager._grids_from_rows(rows)
manager._render_history_summary(grids, ImportResult("Test", "test"))
'''.replace("DB_PATH", repr(str(tmp_path / "history.sqlite3")))
    app = AppTest.from_string(script).run(timeout=20)
    assert not app.exception
    assert [item.label for item in app.expander] == ["Historique et Summary",
        "Revenus annuels consolidés — MRR + Professional Services", "Correspondance des scénarios PS"]
    assert len(app.get("popover")) == 16  # 4 types x mensuel/cumul x courant/historique
    assert all(not {"Écart pont", "Écart identité", "Observations"} & set(table.value.columns)
               for table in app.dataframe)
    app.selectbox(key="current_monthly_period").select_index(1).run()
    assert not app.exception
    assert any(item.proto.popover.label == "+ Upsell : 1,000.00 €" for item in app.get("popover"))
