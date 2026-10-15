from io import BytesIO
from decimal import Decimal
import openpyxl
import pytest
from opencell.billing.mrr_input import MRRInputRow,ProfessionalServiceRow
from opencell.billing.mrr_input.billing_adapter import build_billing_reader_from_rows
from opencell.billing.workflow import generate,create_download,create_filtered_download,create_scenario_download
from opencell.export.excel import preview_frames


def fixture():
    mrr=[MRRInputRow(s,'Client','SU001','Licence','Monthly',m,100) for s in ('BC','SF') for m in ('2026-01','2026-02','2026-03')]
    ps=[ProfessionalServiceRow('BC','Client','2026-02',200,'PS001','Conseil',20),
        ProfessionalServiceRow('BC','Client','2026-03',-25,'PS001','Conseil',0),
        ProfessionalServiceRow('SF','Client','2026-02',350,'PS001','Conseil',20)]
    return mrr,ps


def test_ps_transfer_amounts_vat_and_all_forecast_exports():
    mrr,ps=fixture();reader=build_billing_reader_from_rows(mrr,ps_rows=ps)
    assert reader['metadata']['ps_observations']==3
    forecast=generate(reader,closing='2026-01',delays=({},None),ht_mode=True)
    service=forecast['forecast_bc'].query("`Revenue category` == 'Services'")
    assert list(service['Base Amount Ex VAT'])==[Decimal('200'),Decimal('-25')]
    assert list(service['Amount VAT'])==[Decimal('40'),Decimal('0')]
    assert list(service['Amount Inc VAT'])==[Decimal('240'),Decimal('-25')]
    for blob,errors in [create_download(forecast),create_filtered_download(preview_frames(forecast)),create_scenario_download(forecast,'SF')]:
        assert not errors
        book=openpyxl.load_workbook(BytesIO(blob),data_only=True)
        for sheet in book:
            headers=[c.value for c in sheet[1]]
            rows=[dict(zip(headers,r)) for r in sheet.iter_rows(min_row=2,values_only=True)]
            psrows=[r for r in rows if r['Revenue category']=='Services']
            assert sum(r['Base Amount Ex VAT'] for r in psrows)==(175 if sheet.title=='ForecastBC' else 350)
        book.close()


@pytest.mark.parametrize('problem',['duplicate','unmapped','collision','missing_project'])
def test_ps_ambiguities_are_not_silently_exported(problem):
    mrr,ps=fixture()
    if problem=='duplicate':ps.append(ps[0])
    if problem=='unmapped':ps=[ProfessionalServiceRow('Ancien','Client','2026-02',50,'PS-A','Conseil')]
    if problem=='collision':ps=[ProfessionalServiceRow('BC','Client','2026-02',50,'SU001','Licence')]
    if problem=='missing_project':ps=[ProfessionalServiceRow('BC','Client','2026-02',50,None,'Conseil')]
    with pytest.raises(ValueError):build_billing_reader_from_rows(mrr,ps_rows=ps)


def test_explicit_scenario_mapping():
    mrr,_=fixture()
    ps=[ProfessionalServiceRow('Historique','Client','2026-02',50,'PS-A','Conseil')]
    reader=build_billing_reader_from_rows(mrr,ps_rows=ps,ps_mapping={'Historique':'SF'})
    services=reader['data'].query("revenue_category == 'Professional Services'")
    assert list(services.scenario)==['SF']


def test_recap_excel_keeps_ps_by_scenario():
    from opencell.billing.workflow import create_recap_download
    mrr,ps=fixture()
    reader=build_billing_reader_from_rows(mrr,ps_rows=ps)
    blob,errors=create_recap_download(reader['recap'])
    assert not errors
    book=openpyxl.load_workbook(BytesIO(blob),data_only=True)
    try:
        for code,total in [('BC',175),('SF',350)]:
            sheet=book['Recap'+code]
            rows=list(sheet.values)
            assert any('Professional services' in row and total in row for row in rows)
    finally:book.close()


def test_transfer_button_includes_ps_and_invalidates_stale_snapshot():
    from streamlit.testing.v1 import AppTest
    app=AppTest.from_string('''
import streamlit as st
from opencell.billing.mrr_input import MRRInputRow,ProfessionalServiceRow,ImportResult
from opencell.ui.mrr_manager import _render_billing_transfer,_grids_from_rows
rows=[MRRInputRow('BC','Client','SU001','Licence','Monthly','2026-01',100)]
st.session_state.setdefault('ps_rows',[ProfessionalServiceRow('BC','Client','2026-01',25,'PS001','Conseil')])
_render_billing_transfer(_grids_from_rows(rows)[0],ImportResult('test','hash'))
''',default_timeout=20).run()
    app.button(key='mrr_input_use_billing').click().run()
    assert not app.exception
    assert app.session_state['mrr_input_billing_reader']['metadata']['ps_observations']==1
    app.session_state['ps_rows']=[ProfessionalServiceRow('BC','Client','2026-01',50,'PS001','Conseil')]
    app.run()
    assert 'mrr_input_billing_reader' not in app.session_state
    app.button(key='mrr_input_use_billing').click().run()
    data=app.session_state['mrr_input_billing_reader']['data']
    assert data.loc[data.source_block=='Professional Services','amount'].tolist()==[50]
