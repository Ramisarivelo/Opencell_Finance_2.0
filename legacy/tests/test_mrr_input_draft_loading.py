from datetime import date

from opencell.billing.mrr_input import SQLiteMRRRepository
from opencell.ui import mrr_manager


def test_sqlite_draft_is_normalized_before_streamlit_grid(tmp_path, monkeypatch):
    path = tmp_path / "mrr.sqlite3"
    with SQLiteMRRRepository(path) as repository:
        mrr_id = repository.create_mrr("Brouillon")
        version_id = repository.create_version(mrr_id)
        repository.save_rows(version_id, [
            {"scenario": "BC", "client": "Client", "project_code": "P1", "product": "Produit",
             "frequency": "Monthly", "period": "2026-01", "mrr": "100", "opening_mrr": "0"},
            {"scenario": "MC", "client": "Client", "project_code": "P1", "product": "Produit",
             "frequency": "Monthly", "period": "2026-01", "mrr": "100", "opening_mrr": "0"},
        ])
    monkeypatch.setattr(mrr_manager, "_database_path", lambda: path)
    option = mrr_manager._draft_options()[0]
    imported, grids = mrr_manager._load_draft(option)
    assert imported.valid
    assert grids["BC"].iloc[0]["Mois"] == date(2026, 1, 1)
    assert str(grids["BC"].iloc[0]["MRR (€)"]) == "100.00"
