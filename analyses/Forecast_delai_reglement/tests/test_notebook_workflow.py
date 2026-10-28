"""Tests des garde-fous des notebooks 10–15 sur données synthétiques."""
from pathlib import Path
import json
import numpy as np
import pandas as pd
import pytest
from opencell_payment import notebook_workflow as w


def training():
    return pd.DataFrame({'client_id':['CL-X']*10,'revenue_category':['License']*10,
                         'event':[1]*9+[0],'duration_days':[10,20,30,40,50,60,70,80,90,100]})


def bundle():
    return {'version':'test','config':{'cutoff':'2026-09-30','method':'B3_CLIENT_MEDIAN'},
            'median':w.fit_median_baselines(training()),'publication_authorized':False}


def raw():
    base={'Source':'Forecast','TransType':'Forecast','Payment status':'Unpaid',
          'Invoice date':'2026-10-10','Date paid':None,'Date payment expected':'2026-12-10',
          'Scenario':'BC','End customer':'Alpha','Billable customer':'Alpha',
          'Short code':'SUALQ','Long code':'SUALQ-FR-X','Project':'X','Revenue category':'License',
          'Revenue sub-category':'SaaS','Period start date':'2026-10-01','Period end date':'2026-10-31',
          'Amount Inc VAT':120,'Invoice Line ID':'L1','Invoice ID':'F1','Currency':'EUR'}
    return pd.DataFrame([base,{**base,'Scenario':'SF','Amount Inc VAT':240}])


def test_forecast_preserves_source_and_invariant_scenarios():
    source=raw();out=w.predict_experimental(source,'2026-09',bundle())
    pd.testing.assert_frame_equal(source,out[source.columns])
    assert out.pred_Status.eq('PREDICTED').all()
    assert out.pred_Date_payment_expected_P50.nunique()==1
    assert out.pred_Delay_P10.isna().all()
    assert out.pred_Confidence.eq('NOT_CALIBRATED').all()
    pd.testing.assert_frame_equal(out,w.predict_experimental(source,'2026-09',bundle()))


@pytest.mark.parametrize('changes',[
    {'Invoice date':'2026-09-30'}, {'Invoice date':None}, {'Payment status':'Paid'},
    {'Payment status':'unknown'}, {'Date paid':'invalid'}, {'Date paid':'2026-11-01'},
    {'Source':'Legacy'}, {'TransType':'Accrual'}, {'Long code':None},
    {'Revenue category':'Services'},
])
def test_ineligible_rows_are_not_predicted(changes):
    source=raw().iloc[:1].copy()
    for k,v in changes.items():source[k]=v
    out=w.predict_experimental(source,'2026-09',bundle())
    assert out.pred_Date_payment_expected_P50.isna().all()
    pd.testing.assert_frame_equal(source,out[source.columns])


def test_one_contradictory_copy_quarantines_whole_event():
    source=raw();source.loc[1,'Date paid']='2026-11-01'
    assert w.predict_experimental(source,'2026-09',bundle()).pred_Date_payment_expected_P50.isna().all()


def test_wrong_cutoff_rejected():
    with pytest.raises(ValueError,match='clôture'):
        w.predict_experimental(raw(),'2026-08',bundle())


def test_selection_rejects_calibration_and_final_test():
    for block in ['calibration','test']:
        with pytest.raises(ValueError,match='S1/S2'):w.decision_evidence(pd.DataFrame({'block':[block]}))


def test_paired_gain_ignores_censored_and_bootstrap_is_reproducible():
    frame=pd.DataFrame({'event':[1]*20+[0], 'duration_days':[10]*20+[999],
                        'a':[10]*20+[0], 'b':[20]*20+[999],
                        'client_id':[f'C{x%5}' for x in range(21)]})
    a=w.paired_gain(frame,'a','b',n_boot=100)
    assert a['n']==20 and a['gain']==1
    assert a==w.paired_gain(frame,'a','b',n_boot=100)


def test_cindex_orientation_and_censoring():
    assert w.c_index([10,20,30],[1,0,1],[10,20,30])==(1.,2)
    assert np.isnan(w.c_index([1,2],[0,0],[1,2])[0])


def test_brier_without_censoring_matches_direct_squared_error():
    train=pd.DataFrame({'duration_days':[10.,20.,40.],'event':[1,1,1]})
    evaluated=pd.DataFrame({'duration_days':[10.,30.],'event':[1,1]})
    b=w.ipcw_brier(train,evaluated,np.array([[.2],[.8]]),[15.])
    assert b.brier.iloc[0]==pytest.approx(.04)


def test_amount_repetition_not_summed_and_scenarios_separate():
    f=pd.concat([raw(),raw()],ignore_index=True)
    a=w.amount_table(f,['Invoice ID','Scenario','Currency'])
    assert dict(zip(a.Scenario,a.cash_amount))=={'BC':120.,'SF':240.}
    f.loc[2,'Amount Inc VAT']=999
    assert w.amount_table(f,['Invoice ID','Scenario','Currency']).query("Scenario=='BC'").cash_amount.isna().all()


def test_cash_calendar_keeps_zero_months():
    f=pd.DataFrame({'block':['selection'],'Scenario':['BC'],'Currency':['EUR'],
                    'canonical_invoice_id':['I1'],'actual_date':['2026-01-01'],
                    'prediction':['2026-03-01'],'cash_amount':[100.]})
    m,s=w.monthly_comparison(f,{'B3':'prediction'})
    assert len(m)==3 and m.loc[m.month.eq('2026-02'),'actual'].iloc[0]==0
    assert s.wape.iloc[0]==2 and s.bias_total.iloc[0]==0


def test_register_reexecution_idempotent_and_modification_refused(tmp_path):
    frame=pd.DataFrame({'event_id':['E1'],'predicted_payment_date':['2026-12-01']})
    path=tmp_path/'register.json';meta={'mode':'RETROSPECTIVE_REPLAY'}
    w.freeze_register(path,frame,meta);before=path.read_bytes()
    w.freeze_register(path,frame,meta);assert before==path.read_bytes()
    with pytest.raises(ValueError,match='immuable'):
        w.freeze_register(path,frame.assign(predicted_payment_date='2027-01-01'),meta)
    assert before==path.read_bytes()


def test_retrospective_register_never_counts_as_prospective(tmp_path):
    frame=pd.DataFrame({'event_id':['E1'],'client_id':['C1'],'invoice_date':['2026-11-01'],
                        'prediction_cutoff_date':['2026-09-30'],'predicted_payment_date':['2026-12-01']})
    r=w.freeze_register(tmp_path/'r.json',frame,{'mode':'RETROSPECTIVE_REPLAY','cutoff':'2026-09'})
    matched,metrics=w.evaluate_register(r,pd.DataFrame(columns=w.OBSERVATION_COLUMNS),evaluation_date='2026-10-26')
    assert metrics['n_observed']==0 and not metrics['genuine_prospective']
    assert not matched.valid_prospective_observation.any()


def test_excel_preserves_formula_like_source_as_literal(tmp_path):
    from openpyxl import load_workbook
    source=pd.DataFrame({'source':['=1+1','-private'],'amount':[1,2]})
    p=tmp_path/'export.xlsx';w.export_excel_stream(source,pd.DataFrame({'n':[2]}),p)
    book=load_workbook(p,data_only=False)
    assert book['Predictions']['A2'].value=='=1+1' and book['Predictions']['A2'].data_type=='s'
    assert book.sheetnames==['Predictions','Synthese'];book.close()
