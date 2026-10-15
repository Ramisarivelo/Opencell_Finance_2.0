from dataclasses import asdict
from datetime import date
from decimal import Decimal

import pandas as pd
import pytest

from opencell.billing.mrr_input.schema import MRRInputRow, normalize_vat
from opencell.billing.mrr_input.sqlite_repository import SQLiteMRRRepository
from opencell.billing.mrr_input.export_excel import export_workbook
from opencell.billing.mrr_input.import_excel import import_workbook
from opencell.billing.mrr_input.billing_adapter import build_billing_reader
from opencell.billing.forecast_engine import scenarios_from_reader, generate_scenario
from opencell.billing.referential import Referential
from opencell.ui.mrr_manager import _grids_from_rows, _rows_from_grids, _diff_frame


def rows():
    return [MRRInputRow('BC', 'Client', 'P1', 'Support', 'Monthly',
                        date(2026, month, 1), 100, vat_percent=vat)
            for month, vat in [(1, 0), (2, 20), (3, None)]]


@pytest.mark.parametrize('value', [5, 0.2, 20.001, True, 'inf', 'custom'])
def test_invalid_vat_is_not_rounded_or_inferred(value):
    with pytest.raises(ValueError):
        normalize_vat(value)


def test_draft_restore_preserves_zero_twenty_and_unknown(tmp_path):
    path = tmp_path / 'vat.sqlite'
    with SQLiteMRRRepository(path) as repo:
        version = repo.create_version(repo.create_mrr('TVA'))
        repo.save_rows(version, rows())
        restored = repo.restore_version(version)
    with SQLiteMRRRepository(path) as repo:
        result = [MRRInputRow(**{k: record[k] for k in asdict(rows()[0])})
                  for record in repo.read_rows(restored)]
    assert [r.normalized().vat_percent for r in result] == [0, 20, None]
    assert all(r.normalized().mrr == 100 for r in result)


def test_workbook_grid_round_trip_and_vat_only_preview():
    grids, _ = _grids_from_rows(rows())
    imported = import_workbook(export_workbook(grids))
    assert imported.valid
    assert [r.vat_percent for r in imported.input_rows] == [0, 20, None]
    assert [r.normalized().vat_percent for r in _rows_from_grids(grids)] == [0, 20, None]
    modified = grids['BC'].copy()
    modified.loc[0, 'TVA (%)'] = 20
    changes = _diff_frame(grids['BC'], modified)
    assert changes['Champ'].tolist() == ['TVA (%)']


def test_forecast_applies_explicit_vat_per_month_and_legacy_reference():
    grids, _ = _grids_from_rows(rows())
    reader = build_billing_reader(grids)
    scenario = scenarios_from_reader(reader)['BC']
    ref = Referential(customers={('client', None): {
        'End customer': 'Client', 'Billable customer': 'Client',
        'VAT rate': Decimal('.2'), 'Délai paiement (j)': 30}})
    output, _, _ = generate_scenario(scenario, None, ref)
    frame = pd.DataFrame(output).sort_values('Invoice date')
    assert frame['Base Amount Ex VAT'].tolist() == [100, 100, 100]
    assert frame['Amount Inc VAT'].tolist() == [100, 120, 120]
    assert frame['VAT rate'].tolist() == [0, Decimal('.2'), Decimal('.2')]


def test_legacy_database_migrates_without_assuming_zero(tmp_path):
    import sqlite3
    path = tmp_path / 'legacy.sqlite'
    with SQLiteMRRRepository(path) as repo:
        version = repo.create_version(repo.create_mrr('Ancien'))
        repo.save_rows(version, [rows()[-1]])
    with sqlite3.connect(path) as connection:
        connection.execute('ALTER TABLE mrr_value DROP COLUMN vat_percent')
    with SQLiteMRRRepository(path) as repo:
        assert repo.read_rows(version)[0]['vat_percent'] is None


def test_vat_only_change_is_visible_in_draft_comparison(tmp_path):
    from dataclasses import replace
    with SQLiteMRRRepository(tmp_path / 'compare.sqlite') as repo:
        mrr = repo.create_mrr('TVA')
        first = repo.create_version(mrr)
        repo.save_rows(first, [rows()[0]])
        second = repo.create_version(mrr, parent_version_id=first)
        repo.save_rows(second, [replace(rows()[0], vat_percent=20)])
        changes = repo.compare_versions(first, second)
        assert len(changes) == 1
        assert changes[0]['status'] == 'MODIFIED'
        assert changes[0]['left_mrr'] == changes[0]['right_mrr']
        assert Decimal(changes[0]['left_vat_percent']) == 0
        assert Decimal(changes[0]['right_vat_percent']) == 20
