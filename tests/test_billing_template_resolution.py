"""Les exports de production ne consultent aucun modèle Excel externe."""
from io import BytesIO
import openpyxl
import pytest
from opencell.export import excel
from opencell.billing import resources, workflow
from opencell.billing.mrr_input import MRRInputRow
from opencell.billing.mrr_input.billing_adapter import build_billing_reader_from_rows


@pytest.mark.parametrize('mode',['complet','filtre','scenario'])
def test_export_without_template_or_resource_search(tmp_path,monkeypatch,mode):
    monkeypatch.setenv('OPENCELL_MRR_DIR',str(tmp_path/'absent'))
    def forbidden(*args,**kwargs):
        raise AssertionError('Aucun modèle externe ne doit être recherché ni chargé.')
    monkeypatch.setattr(excel,'_reference_styles',forbidden)
    monkeypatch.setattr(resources,'mrr_directory',forbidden)
    load=openpyxl.load_workbook
    def guarded_load(path,*args,**kwargs):
        assert 'revenue.xlsx' not in str(path).lower()
        return load(path,*args,**kwargs)
    monkeypatch.setattr(openpyxl,'load_workbook',guarded_load)
    reader=build_billing_reader_from_rows([
        MRRInputRow(s,'Client','SU001','Licence','Monthly',m,100)
        for s in ('BC','SF') for m in ('2026-01','2026-02')])
    forecast=workflow.generate(reader,closing='2026-01',delays=({},None),ht_mode=True)
    assert forecast['metadata']['complete']
    if mode=='complet': blob,errors=workflow.create_download(forecast)
    elif mode=='filtre': blob,errors=workflow.create_filtered_download(excel.preview_frames(forecast))
    else: blob,errors=workflow.create_scenario_download(forecast,'SF')
    assert not errors and blob
    book=load(BytesIO(blob))
    try:
        assert book.sheetnames==(['ForecastSF'] if mode=='scenario' else ['ForecastBC','ForecastSF'])
        for sheet in book:
            assert tuple(c.value for c in sheet[1])==excel.EXPORT_COLUMNS
            assert sheet.freeze_panes=='A2'
            assert sheet.auto_filter.ref
            assert sheet['A1'].font.bold
            assert sheet.max_row>1
    finally: book.close()
