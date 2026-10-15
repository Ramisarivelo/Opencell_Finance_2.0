from streamlit.testing.v1 import AppTest


def test_ps_month_detail_filters_scenario_month_and_preserves_adjustments():
    app=AppTest.from_string('''
from opencell.billing.mrr_input import ProfessionalServiceRow as R
from opencell.ui.professional_services import render_month_detail
render_month_detail([
 R('BC','Alpiq','2026-01',100,'PS-A','Conseil'),
 R('BC','DEMOCLIENTAB','2026-01',-20,'PS-B','Formation'),
 R('BC','Autre','2026-02',500,'PS-C','Conseil'),
 R('SF','Client SF','2026-03',300,'PS-D','Conseil')])
''',default_timeout=20).run()
    assert not app.exception
    assert app.metric[0].value=='80,00 €'
    assert set(app.dataframe[0].value['Client'])=={'Alpiq','DEMOCLIENTAB'}
    assert len(app.selectbox(key='ps_detail_month').options)==2
    app.selectbox(key='ps_detail_scenario').select_index(1).run()
    assert not app.exception
    assert app.selectbox(key='ps_detail_month').options==['03/2026']
    assert app.metric[0].value=='300,00 €'
    assert list(app.dataframe[0].value['Client'])==['Client SF']
    assert not {'New','Upsell','Downsell','Churn'} & set(app.dataframe[0].value.columns)


def test_ps_month_detail_empty_is_safe():
    app=AppTest.from_string('from opencell.ui.professional_services import render_month_detail\nrender_month_detail([])',default_timeout=20).run()
    assert not app.exception
    assert not app.selectbox
