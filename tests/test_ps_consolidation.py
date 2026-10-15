from datetime import date
from dataclasses import replace
from io import BytesIO

import openpyxl
import pandas as pd
import pytest

from opencell.billing.mrr_input import MRRInputRow, ProfessionalServiceRow, import_professional_services
from opencell.billing.mrr_input.consolidation import consolidate, export_services
from opencell.billing.mrr_input.export_excel import export_workbook
from opencell.ui.mrr_manager import _grids_from_rows
from opencell.ui.professional_services import simulate


def inputs(months=range(1,13), scenario='BC'):
    return ([MRRInputRow('BC','Client','P','Licence','Annual',date(2026,m,1),100) for m in months],
            [ProfessionalServiceRow(scenario,'Client',date(2026,m,1),10) for m in months])


def test_annual_revenue_is_sum_of_months_not_arr_or_movements():
    mrr, ps = inputs()
    report = consolidate(mrr,ps)
    row = report.annual.iloc[0]
    assert row['Revenus récurrents HT (€)'] == 1200
    assert row['Revenus PS HT (€)'] == 120
    assert row['Total combiné HT (€)'] == 1320
    assert row['MRR décembre HT (€)'] == 100
    assert row['ARR décembre HT (€)'] == 1200
    assert row['Couverture'] == 'Année complète'


def test_partial_year_and_missing_month_are_not_imputed():
    mrr,ps = inputs([1,2])
    report=consolidate(mrr,ps)
    assert report.annual.iloc[0]['Total combiné HT (€)'] == 220
    assert report.annual.iloc[0]['MRR décembre HT (€)'] is None
    report=consolidate(mrr,ps[:1])
    assert report.annual.iloc[0]['Total combiné HT (€)'] is None


def test_explicit_mapping_does_not_merge_three_scenarios():
    mrr,ps=inputs([1],scenario='High - Sales')
    assert consolidate(mrr,ps).annual['Total combiné HT (€)'].isna().all()
    assert consolidate(mrr,ps,{'High - Sales':'BC'}).annual.iloc[0]['Total combiné HT (€)']==110
    with pytest.raises(ValueError,match='fusionnés'):
        consolidate(mrr,ps+[replace(ps[0],scenario='Low - Cash')],{'High - Sales':'BC','Low - Cash':'BC'})


def test_exclusion_and_overlap_controls():
    mrr,ps=inputs([1])
    marked=replace(mrr[0],product='Professional services',mrr=10)
    assert consolidate(mrr+[marked],ps).annual.iloc[0]['Total combiné HT (€)']==110
    overlap=replace(ps[0],project_code='P',product='Licence')
    report=consolidate(mrr,[overlap])
    assert report.annual.iloc[0]['Total combiné HT (€)'] is None
    assert 'CHEVAUCHEMENT' in report.controls['Contrôle'].values
    assert consolidate(mrr+mrr,ps).annual.iloc[0]['Total combiné HT (€)'] is None


def test_missing_month_in_one_series_is_not_hidden_by_another_client():
    mrr,ps=inputs([1,2,3])
    mrr += [replace(mrr[0],client='Autre'),replace(mrr[2],client='Autre')]
    report=consolidate(mrr,ps)
    assert report.annual.iloc[0]['Total combiné HT (€)'] is None
    assert 'MOIS_MRR_MANQUANT' in report.controls['Contrôle'].values


def test_ps_crud_recomputes_totals():
    mrr,ps=inputs([1])
    rows=simulate(ps,'Modifier',[replace(ps[0],amount_ht=50)],ps[0].normalized().key)
    assert consolidate(mrr,rows).annual.iloc[0]['Total combiné HT (€)']==150
    rows=simulate(rows,'Ajouter',[replace(ps[0],client='Autre',amount_ht=20)])
    assert consolidate(mrr,rows).annual.iloc[0]['Total combiné HT (€)']==170
    rows=simulate(rows,'Supprimer',selected=rows[0].key)
    assert consolidate(mrr,rows).annual.iloc[0]['Total combiné HT (€)']==120


def test_exports_summary_details_history_and_reimport():
    mrr,ps=inputs([1,2])
    ps=[replace(r,vat_percent=0,client='=Nom littéral') for r in ps]
    grids,_=_grids_from_rows(mrr)
    blob=export_workbook(grids,ps_rows=ps)
    book=openpyxl.load_workbook(BytesIO(blob),data_only=True)
    assert {'Summary','Professional Services','Revenus mensuels','Détail récurrent','Contrôles consolidation'} <= set(book.sheetnames)
    assert any(c.value=='Total combiné HT (€)' for row in book['Summary'] for c in row)
    imported=import_professional_services(blob)
    assert imported.valid and len(imported.rows)==2
    assert all(r.vat_percent==0 and r.client=='=Nom littéral' for r in imported.rows)
    historic=openpyxl.load_workbook(BytesIO(export_services(ps[:1],version_id='version-selected',scope='Historique')),data_only=True)
    assert historic['Professional Services'].max_row==2
    assert any(c.value=='Brouillon PS : version-selected' for row in historic['Summary'] for c in row)


def test_summary_ui_matches_export_values():
    from streamlit.testing.v1 import AppTest
    app=AppTest.from_string('''
import streamlit as st
from opencell.billing.mrr_input import MRRInputRow, ProfessionalServiceRow
from opencell.ui.professional_services import render_consolidation
st.session_state.ps_rows=[ProfessionalServiceRow('High - Sales','Client','2026-01',50)]
render_consolidation([MRRInputRow('BC','Client','P','Licence','Monthly','2026-01',100)])
''').run(timeout=20)
    assert not app.exception
    app.selectbox(key='ps_mapping_High - Sales').set_value('BC').run()
    assert not app.exception
    assert app.dataframe[0].value.iloc[0]['Total combiné HT (€)']==150
