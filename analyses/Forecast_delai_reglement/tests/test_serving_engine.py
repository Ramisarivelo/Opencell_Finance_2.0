"""INT04 synthetic parity; no business approval or real predictions."""
import copy
import json
import pickle
from dataclasses import replace
from pathlib import Path
import numpy as np
import pandas as pd
import pytest
from jsonschema.exceptions import ValidationError
from serving.artifacts import ServingArtifactError, VerifiedEngine, digest, load_engine, required_code_hashes, runtime_environment
from serving.bundle import FrozenClientSelector, FrozenNativeBundle
from serving.feature_adapter import build_event_features
from serving.predictor import predict_request, check_bundle
from opencell_payment.baselines import fit_median_baselines, predict_median_delay
from opencell_payment.survival_models import fit_cox_ph, CoxFeatureSpec
from opencell_payment.rsf import fit_rsf, RSFFeatureSpec
ROOT = Path(__file__).resolve().parents[1]
CORPUS = json.loads((ROOT.parent.parent/'contracts/payment-prediction/cases.json').read_text(encoding='utf8'))

def request_fixture():
    r=copy.deepcopy(next(c['payload'] for c in CORPUS['cases'] if c['kind']=='request' and c['valid']))
    template=r['historicalInvoices'][0]
    r['historicalInvoices']=[dict(template,clientId=client,invoiceId=f'{client}-{i}',invoiceDate='2026-08-01',datePaid=f'2026-08-{d+1:02d}',revenueCategory='License') for client in ('MEDIAN','COX','RSF') for i,d in enumerate((10,20))]
    event=r['forecastEvents'][0]
    r['forecastEvents']=[dict(event,eventId=f'evt-{c}',clientId=c,revenueCategory='License',scenario=s,baseAmountExVat=a) for c in ('MEDIAN','COX','RSF') for s,a in [('Board Forecast','100.00'),('Sales Funnels','999.00')]]
    return r

@pytest.fixture(scope='module')
def bundle():
    rng=np.random.default_rng(148)
    n=100
    t=pd.DataFrame({'duration_days':rng.integers(5,65,n).astype(float),'event':np.ones(n,dtype=int),'invoice_month':np.arange(n)%12+1,'revenue_category':np.where(np.arange(n)%2,'Services','License'),'client_id':np.where(np.arange(n)%2,'OTHER','MEDIAN'),'invoice_date':pd.date_range('2024-01-01',periods=n)})
    mt=pd.DataFrame({'duration_days':[10.,20.],'event':[1,1],'client_id':['MEDIAN']*2,'revenue_category':['License']*2})
    med=fit_median_baselines(mt,min_client_history=2,min_category_history=2,fitted_cutoff=pd.Timestamp('2026-09-30'))
    cox=fit_cox_ph(t,feature_spec=CoxFeatureSpec(numeric_columns=('invoice_month',),categorical_columns=('revenue_category',),min_category_count=1),penalty=.1,fit_cutoff=pd.Timestamp('2025-01-01'))
    assert cox.converged
    rsf=fit_rsf(t,feature_spec=RSFFeatureSpec(numeric_columns=('invoice_month',),categorical_columns=('revenue_category',),min_category_count=1),n_trees=4,max_depth=3,min_leaf=8,min_node_events=2,max_features=2,n_split_points=3,random_seed=94,fit_cutoff=pd.Timestamp('2025-01-01'))
    return FrozenNativeBundle('SYNTHETIC-TEST-model','SYNTHETIC-TEST-rules','SYNTHETIC-TEST-features','2026-09-30',FrozenClientSelector((('MEDIAN','B3_CLIENT_MEDIAN'),('COX','COX_P50'),('RSF','RSF_P50')),None),med,cox,rsf)

def manifest_fixture(b):
    return {'schemaVersion':'opencell-native-serving/1','contractVersion':'payment-prediction/1.0.0','purpose':'SYNTHETIC_TEST_ONLY','modelVersion':b.model_version,'rulesVersion':b.rules_version,'featureVersion':b.feature_version,'trainedThrough':b.trained_through,'identityVersion':'evt-v1','featureBuilderVersion':'asof-closing-native-v1','selectorVersion':'frozen-client-routes-v1','calibrationVersion':'none','codeSha256':required_code_hashes(),'environment':runtime_environment(),'featurePolicy':{'historyOrigin':'closingDate','recentWindowDays':180,'lateThresholdDays':30},'featureColumns':['invoice_month','revenue_category'],'allowedMedianFallbacks':[],'approval':{'status':'APPROVED','approvedBy':'SYNTHETIC TEST HARNESS ONLY','approvedAt':'2026-01-01T00:00:00Z','evidenceRefs':['synthetic-test-not-business-approval']}}

def engine_fixture(b):
    return VerifiedEngine(manifest_fixture(b),b,'synthetic-test')

def save_manifest(directory,m):
    data=json.dumps(m).encode()
    (directory/'manifest.json').write_bytes(data)
    return digest(data)

def assert_native_parity(request,response,b):
    f=build_event_features(request,recent_window_days=180,late_threshold_days=30).set_index('client_id')
    for row in response['rows']:
        client=row['clientId']; frame=f.loc[[client]]
        if client=='MEDIAN':
            delay=float(predict_median_delay(frame.reset_index(),b.median,'B3_CLIENT_MEDIAN')[0].iloc[0])
            date=(pd.Timestamp(frame.iloc[0]['invoice_date'])+pd.to_timedelta(delay,unit='D')).date().isoformat()
            assert delay==15.
        else:
            model,prefix=(b.cox,'cox') if client=='COX' else (b.rsf,'rsf')
            native=model.predict_quantiles(frame,quantiles=(.5,)).iloc[0]
            assert native[f'{prefix}_P50_status']=='ESTIMATED'
            delay,date=float(native[f'{prefix}_P50']),pd.Timestamp(native[f'{prefix}_P50_date']).date().isoformat()
        assert row['predictedDelayDays']==pytest.approx(delay,abs=1e-9)
        assert row['predictedDatePaymentExpected']==date
        assert row['confidence'] is None and row['interval'] is None
        assert row['status']=='ESTIMATED'

def write_artifact(path,b):
    request=request_fixture(); response=predict_request(request,engine_fixture(b))
    assert_native_parity(request,response,b)
    model=pickle.dumps(b); ref=json.dumps({'syntheticTestData':True,'request':request,'response':response}).encode()
    (path/'engine.pkl').write_bytes(model); (path/'reference.json').write_bytes(ref)
    m=manifest_fixture(b)
    m.update(artifact={'path':'engine.pkl','sha256':digest(model)},parityReference={'path':'reference.json','sha256':digest(ref)})
    return save_manifest(path,m),m

def test_native_parity_and_pinned_loader(bundle,tmp_path):
    pin,_=write_artifact(tmp_path,bundle)
    engine=load_engine(tmp_path,pin,mode='synthetic-test')
    result=predict_request(request_fixture(),engine)
    assert_native_parity(request_fixture(),result,bundle)
    assert result['publicationAuthorized'] is False

def test_scenario_invariance_and_single_estimate_per_event(bundle,monkeypatch):
    import serving.predictor as predictor
    request=request_fixture(); original=copy.deepcopy(request)
    calls=[]; native=predictor._estimate
    monkeypatch.setattr(predictor,'_estimate',lambda row,engine:(calls.append(row['event_id']) or native(row,engine)))
    before=predict_request(request,engine_fixture(bundle))
    assert len(calls)==3 and len(before['rows'])==6
    assert request==original
    for event in {r['eventId'] for r in before['rows']}:
        rows=[r for r in before['rows'] if r['eventId']==event]
        assert len({(r['predictedDatePaymentExpected'],r['method'],r['predictedDelayDays']) for r in rows})==1
    changed=copy.deepcopy(request)
    changed['forecastEvents'].reverse()
    for r in changed['forecastEvents']:
        r['baseAmountExVat']='123456.00'
        r['sourceExpectedPaymentDate']='2027-01-02'
    after=predict_request(changed,engine_fixture(bundle))
    keys=('eventId','scenario','predictedDatePaymentExpected','predictedDelayDays','method','status')
    assert [tuple(r[k] for k in keys) for r in before['rows']]==[tuple(r[k] for k in keys) for r in after['rows']]

def test_no_fit_or_model_mutation(bundle,monkeypatch):
    import opencell_payment.baselines as baseline
    import opencell_payment.survival_models as cox
    import opencell_payment.rsf as rsf
    def forbidden(*args,**kwargs): raise AssertionError('SERVING_MUST_NOT_FIT')
    for module,name in [(baseline,'fit_median_baselines'),(cox,'fit_cox_ph'),(rsf,'fit_rsf')]: monkeypatch.setattr(module,name,forbidden)
    before=pickle.dumps(bundle)
    predict_request(request_fixture(),engine_fixture(bundle))
    assert pickle.dumps(bundle)==before

def test_history_at_closing_not_future_forecasts():
    r=request_fixture()
    f=build_event_features(r,recent_window_days=180,late_threshold_days=30)
    assert len(f)==3
    assert set(f['client_n_prior_observed'])=={2}
    assert set(f['client_n_prior_invoices'])=={2}
    assert set(f['client_prior_median_delay'])=={15.}
    assert not {'date_paid','datePaid','scenario','baseAmountExVat','sourceExpectedPaymentDate'} & set(f.columns)
    other=copy.deepcopy(r['forecastEvents'][0]); other.update(eventId='another-event',invoiceDate='2027-03-01')
    r['forecastEvents'].append(other)
    g=build_event_features(r,recent_window_days=180,late_threshold_days=30)
    assert len(g)==4 and set(g['client_n_prior_invoices'])=={2}

@pytest.mark.parametrize('mutation',['forecast-paid','future-history-paid','duplicate-invoice','scenario-conflict'])
def test_contract_rejects_leakage_and_ambiguities(bundle,mutation):
    r=request_fixture()
    if mutation=='forecast-paid': r['forecastEvents'][0]['datePaid']='2026-11-01'
    if mutation=='future-history-paid': r['historicalInvoices'][0]['datePaid']='2026-10-01'
    if mutation=='duplicate-invoice': r['historicalInvoices'].append(copy.deepcopy(r['historicalInvoices'][0]))
    if mutation=='scenario-conflict': r['forecastEvents'][1]['invoiceDate']='2026-11-01'
    with pytest.raises((ValueError,ValidationError)):
        predict_request(r,engine_fixture(bundle))

def test_empty_population_and_missing_history(bundle):
    r=request_fixture(); r['forecastEvents']=[]
    assert predict_request(r,engine_fixture(bundle))['rows']==[]
    r=request_fixture(); r['historicalInvoices']=[]
    f=build_event_features(r,recent_window_days=180,late_threshold_days=30)
    assert set(f['client_n_prior_observed'])=={0}

def test_no_silent_route_or_fallback(bundle):
    r=request_fixture()
    for event in r['forecastEvents']: event['clientId']='UNSEEN'
    response=predict_request(r,engine_fixture(bundle))
    assert {x['status'] for x in response['rows']}=={'REVIEW'}
    assert all(x['predictedDatePaymentExpected'] is None for x in response['rows'])
    routed=replace(bundle,selector=FrozenClientSelector((), 'B3_CLIENT_MEDIAN'))
    response=predict_request(r,engine_fixture(routed))
    assert all(x['reasonCodes']==['MEDIAN_FALLBACK_NOT_APPROVED'] for x in response['rows'])
    engine=engine_fixture(routed); engine.manifest['allowedMedianFallbacks']=['CATEGORY']
    response=predict_request(r,engine)
    assert all(x['method']=='APPROVED_FALLBACK' for x in response['rows'])

@pytest.mark.parametrize('problem',['cox-not-converged','rsf-no-trees','missing-model'])
def test_native_failure_abstains_without_invented_date(bundle,problem):
    if problem=='cox-not-converged': b=replace(bundle,cox=replace(bundle.cox,converged=False)); client='COX'
    elif problem=='rsf-no-trees': b=replace(bundle,rsf=replace(bundle.rsf,trees=())); client='RSF'
    else: b=replace(bundle,median=None); client='MEDIAN'
    response=predict_request(request_fixture(),engine_fixture(b))
    rows=[x for x in response['rows'] if x['clientId']==client]
    assert all(x['status']=='UNAVAILABLE' and x['predictedDatePaymentExpected'] is None for x in rows)

@pytest.mark.parametrize('fault',['approval','purpose','code','environment','model-bytes','reference-bytes','traversal','manifest-pin'])
def test_rejects_before_unpickling(bundle,tmp_path,monkeypatch,fault):
    pin,m=write_artifact(tmp_path,bundle)
    if fault=='approval': m['approval']['status']='PENDING'
    elif fault=='purpose': m['purpose']='PRODUCTION'
    elif fault=='code': m['codeSha256']={}
    elif fault=='environment': m['environment']['python']='0.0.0'
    elif fault=='model-bytes': (tmp_path/'engine.pkl').write_bytes(b'not the pinned artifact')
    elif fault=='reference-bytes': (tmp_path/'reference.json').write_bytes(b'{}')
    elif fault=='traversal': m['artifact']['path']='../engine.pkl'
    pin=save_manifest(tmp_path,m) if fault!='manifest-pin' else '0'*64
    def forbidden(*args,**kwargs): raise AssertionError('UNPICKLE_BEFORE_TRUST_CHECK')
    monkeypatch.setattr(pickle,'loads',forbidden)
    with pytest.raises(ServingArtifactError): load_engine(tmp_path,pin,mode='synthetic-test')

def test_synthetic_artifact_cannot_be_used_in_production(bundle,tmp_path):
    pin,_=write_artifact(tmp_path,bundle)
    with pytest.raises(ServingArtifactError,match='PURPOSE'): load_engine(tmp_path,pin)

def test_reference_parity_mismatch_blocks_engine(bundle,tmp_path):
    _,m=write_artifact(tmp_path,bundle)
    ref=json.loads((tmp_path/'reference.json').read_bytes())
    for r in ref['response']['rows']:
        if r['clientId']=='MEDIAN': r['predictedDelayDays']+=1
    data=json.dumps(ref).encode(); (tmp_path/'reference.json').write_bytes(data)
    m['parityReference']['sha256']=digest(data)
    with pytest.raises(ServingArtifactError,match='REFERENCE_NUMERIC'): load_engine(tmp_path,save_manifest(tmp_path,m),mode='synthetic-test')

@pytest.mark.parametrize('problem',['request-version','trained-after-closing','legacy-bundle','forbidden-variable'])
def test_version_and_feature_guards(bundle,problem):
    r=request_fixture(); e=engine_fixture(bundle)
    if problem=='request-version': r['featureVersion']='another-version'
    elif problem=='trained-after-closing':
        e=engine_fixture(replace(bundle,trained_through='2026-10-01'))
    elif problem=='legacy-bundle':
        with pytest.raises(ServingArtifactError,match='UNSUPPORTED_BUNDLE'): check_bundle(e.manifest,{'delay_by_method':{'COX':15}})
        return
    else:
        spec=replace(bundle.cox.design.feature_spec,numeric_columns=('date_paid',))
        cox=replace(bundle.cox,design=replace(bundle.cox.design,feature_spec=spec))
        e=engine_fixture(replace(bundle,cox=cox))
    with pytest.raises(ServingArtifactError): predict_request(r,e)


def test_cross_source_invoice_is_not_double_counted(bundle):
    r=request_fixture()
    r['historicalInvoices'].append(dict(r['historicalInvoices'][0],source='Pennylane'))
    with pytest.raises(ValueError,match='HISTORY_CROSS_SOURCE_AMBIGUITY'):
        predict_request(r,engine_fixture(bundle))

def test_non_identifiable_quantile_remains_unavailable(bundle,monkeypatch):
    def non_identifiable(self,frame,**kwargs):
        assert not {'datePaid','date_paid','scenario','sourceExpectedPaymentDate'} & set(frame.columns)
        return pd.DataFrame({'cox_P50_status':['NOT_IDENTIFIABLE']},index=frame.index)
    monkeypatch.setattr(type(bundle.cox),'predict_quantiles',non_identifiable)
    result=predict_request(request_fixture(),engine_fixture(bundle))
    assert all(r['status']=='UNAVAILABLE' and r['predictedDatePaymentExpected'] is None for r in result['rows'] if r['clientId']=='COX')

def test_cli_without_approved_engine_is_blocked(monkeypatch,capsys):
    from serving.cli import main
    monkeypatch.delenv('PAYMENT_PREDICTION_ENGINE_DIRECTORY',raising=False)
    monkeypatch.delenv('PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256',raising=False)
    assert main()==2
    captured=capsys.readouterr()
    assert captured.out==''
    assert json.loads(captured.err)=={'status':'BLOCKED','code':'APPROVED_ENGINE_NOT_CONFIGURED','publicationAuthorized':False}

