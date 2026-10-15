from datetime import date
from opencell.billing.mrr_input.schema import MRRInputRow
from opencell.billing.mrr_input.impact import annual_impact

def rows(values, scenario='BC', client='Client', product='Licence'):
    return [MRRInputRow(scenario, client, 'P', product, 'Monthly', date(2026,m,1), value) for m,value in enumerate(values,1)]

def test_full_year_stock_cumulative_arr_and_movements():
    before=rows([100]*12)
    after=rows([120]+[100]*11)
    result=annual_impact(before, after)
    assert result.valid
    row=result.frame.iloc[0]
    assert bool(row['Année complète']) is True
    assert row['MRR décembre avant (€)']==100
    assert row['Variation MRR décembre (€)']==0
    assert row['Variation MRR mensuelle cumulée (€)']==20
    assert row['Variation ARR (€)']==0
    assert row['Impact New (€)'] == 20
    assert row['Impact Downsell (€)'] == -20

def test_new_series_and_removed_series_are_explicit():
    result=annual_impact([], rows([100]*12))
    row=result.frame.iloc[0]
    assert row['Statut'].startswith('Nouvelle série')
    assert row['MRR décembre avant (€)']==0
    assert row['Variation MRR décembre (€)']==100
    removed=annual_impact(rows([100]*12), [])
    assert removed.frame.iloc[0]['Statut'].startswith('Série supprimée')
    assert removed.frame.iloc[0]['Variation ARR (€)']==-1200

def test_partial_year_does_not_invent_december_or_zero():
    result=annual_impact(rows([100,100,100]), rows([100,120,100]))
    row=result.frame.iloc[0]
    assert result.valid
    assert bool(row['Année complète']) is False
    assert row['MRR décembre avant (€)'] is None
    assert row['MRR décembre après (€)'] is None
    assert row['Variation ARR (€)'] is None
    assert '04' in row['Mois manquants']
    assert any(issue['code']=='PARTIAL_YEAR' for issue in result.issues)

def test_scenarios_and_products_are_separated():
    result=annual_impact(rows([100]*12), rows([120]*12, scenario='SF', product='Other'))
    assert len(result.frame)==2
    assert set(result.frame['Scénario'])=={'BC','SF'}


def test_invalid_duplicate_is_blocking_and_frame_empty():
    source=rows([100]*12)
    result=annual_impact(source+source, source)
    assert not result.valid
    assert result.frame.empty
    assert any(issue['blocking'] for issue in result.issues)





def test_impact_result_can_be_exported_with_metadata():
    from opencell.ui.mrr_manager import _impact_workbook
    from openpyxl import load_workbook
    from io import BytesIO
    result = annual_impact(rows([100] * 12), rows([100] * 11 + [120]))
    payload = _impact_workbook(result.frame, result.issues, reference_label='MRR v1', current_version='v2')
    book = load_workbook(BytesIO(payload), read_only=True, data_only=True)
    assert book.sheetnames == ['Impact annuel', 'Hypothèses', 'Contrôles']
    assert book['Hypothèses']['B2'].value == 'MRR v1'
    book.close()
