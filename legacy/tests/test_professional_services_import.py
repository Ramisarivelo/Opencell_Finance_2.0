from io import BytesIO
from datetime import datetime
from decimal import Decimal
from zipfile import ZipFile
import xml.etree.ElementTree as ET

import openpyxl
import pytest

from opencell.billing.mrr_input.import_professional_services import import_professional_services
from opencell.billing.mrr_input.professional_services import ProfessionalServiceRow
from opencell.billing.mrr_input.sqlite_repository import SQLiteMRRRepository
from opencell.billing.mrr_input.repository import ImmutableVersionError, RepositoryConflict


def workbook(*, total=75, duplicate=False, bounds=False, missing_cache=False):
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = 'High - Sales '
    sheet['D1'] = 'Project Code'
    sheet['F1'] = 'Revenue sub-category'
    sheet['I1'] = datetime(2026, 1, 1)
    sheet['J1'] = datetime(2026, 2, 1)
    sheet['L1'] = 'FY26'
    sheet['C3'] = 'Professional services'
    sheet['I3'] = '=SUM(I4:I5)'
    sheet['J3'] = '=SUM(J4:J6)' if bounds else '=SUM(J4:J5)'
    sheet['L3'] = '=SUM(I3:J3)'
    sheet['C4'], sheet['C5'] = 'Client A', 'Client A' if duplicate else 'Client B'
    sheet['I4'], sheet['I5'], sheet['J4'] = 100, -25, 0
    sheet['C7'], sheet['I7'] = 'Hors PS', 99999
    summary = book.create_sheet('Summary')
    summary['C1'] = 'Professional services'
    summary['D1'] = "='High - Sales '!L3/1000"
    output = BytesIO()
    book.save(output)
    book.close()
    # Simule les caches Excel réels sans moteur de recalcul pour ces fixtures.
    result = BytesIO()
    namespace = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    with ZipFile(BytesIO(output.getvalue())) as archive, ZipFile(result, 'w') as target:
        for name in archive.namelist():
            raw = archive.read(name)
            if name == 'xl/worksheets/sheet1.xml' and not missing_cache:
                root = ET.fromstring(raw)
                for cell in root.findall('.//s:c', namespace):
                    if cell.attrib['r'] in ('I3', 'J3', 'L3'):
                        cell.find('s:v', namespace).text = str(0 if cell.attrib['r'] == 'J3' else total)
                raw = ET.tostring(root)
            target.writestr(name, raw)
    return result.getvalue()


def test_monthly_detail_is_distinct_from_totals_summary_and_outside_block():
    result = import_professional_services(workbook())
    assert result.valid
    assert len(result.rows) == 3  # blanc != zéro ; montants négatifs conservés
    assert [r.amount_ht for r in result.rows] == [100, 0, -25]
    assert all(r.project_code is None and r.product is None for r in result.rows)
    assert {r.scenario for r in result.rows} == {'High - Sales'}
    assert result.scenario_mapping == {'High - Sales': None}
    assert len(result.summary_references) == 1
    assert all(t['matched'] for t in result.totals)
    assert result.blocks[0]['aggregates'][0]['cell'] == 'L3'


@pytest.mark.parametrize('options,code', [
    ({'duplicate': True}, 'INVALID_PS_VALUE'),
    ({'bounds': True}, 'AMBIGUOUS_PS_BOUNDS'),
    ({'missing_cache': True}, 'MISSING_FORMULA_CACHE'),
    ({'total': 999}, 'PS_TOTAL_NOT_RECONCILED'),
])
def test_incomplete_or_inconsistent_import_is_blocked(options, code):
    result = import_professional_services(workbook(**options))
    assert not result.valid
    assert code in {i.code for i in result.issues}


def test_scenario_mapping_is_explicit_and_cannot_merge_scenarios():
    result = import_professional_services(workbook(), scenario_mapping={'High - Sales': 'SF'})
    assert all(r.scenario == 'High - Sales' and r.target_scenario == 'SF' for r in result.rows)
    with pytest.raises(ValueError):
        import_professional_services(workbook(), scenario_mapping={'High - Sales': 'BC', 'Low - Cash': 'BC'})


def test_separate_persistence_restore_and_validation(tmp_path):
    result = import_professional_services(workbook())
    with SQLiteMRRRepository(tmp_path / 'mrr.sqlite') as repo:
        version = repo.create_version(repo.create_mrr('PS'))
        repo.save_rows(version, [dict(scenario='BC', client='MRR', project_code='P', product='Licence',
                                     frequency='Monthly', period='2026-01', mrr=1000)])
        before = repo.read_rows(version)
        revision = repo.save_professional_services(version, result.rows, report=result.report(), expected_revision=1)
        assert repo.read_rows(version) == before
        restored = repo.restore_version(version)
        assert repo.read_professional_services(restored) == repo.read_professional_services(version)
        assert repo.read_rows(restored) == before
        with pytest.raises(RepositoryConflict):
            repo.save_professional_services(version, [], expected_revision=0)
        repo.set_status(version, 'VALIDATED', expected_revision=revision)
        with pytest.raises(ImmutableVersionError):
            repo.save_professional_services(version, [])


def test_invalid_report_cannot_be_persisted(tmp_path):
    result = import_professional_services(workbook(total=999))
    with SQLiteMRRRepository(tmp_path / 'mrr.sqlite') as repo:
        version = repo.create_version(repo.create_mrr('PS'))
        with pytest.raises(ValueError):
            repo.save_professional_services(version, result.rows, report=result.report())
        assert repo.read_professional_services(version) is None


def test_optional_fields_and_vat_are_preserved():
    row = ProfessionalServiceRow('BC', 'Client', '2026-01', '-10.50',
                                 project_code='P1', product='Installation', vat_percent=20).normalized()
    assert row.amount_ht == Decimal('-10.50')
    assert row.vat_percent == 20 and row.project_code == 'P1'
