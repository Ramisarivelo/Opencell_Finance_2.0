"""Calculs reproductibles des notebooks 10–15, hors publication opérationnelle.

La sélection ne voit que S1/S2. La calibration 2025 reste hors sélection.
Les artefacts historiques existants ne sont jamais écrasés par ce module.
"""
from __future__ import annotations

from dataclasses import asdict
from pathlib import Path
from datetime import datetime, timezone
import hashlib
import json
import math
import pickle

import numpy as np
import pandas as pd

from .baselines import fit_median_baselines, predict_median_delay
from .intervals import (get_interval_spec, fit_interval_calibration,
                        apply_interval_calibration, summarize_intervals,
                        history_bucket, horizon_bucket)
from .invoice_attributes import build_invoice_descriptors, anonymize_client
from .metrics import delay_metrics
from .normalize import normalize_payment_status, parse_dates
from .targets import build_survival_targets, resolve_cutoff_date
from .survival_models import fit_hierarchical_km, predict_km_quantiles
from .event_identity import assign_event_identity

VERSION = 'notebooks-10-15-v1'
SEED = 20261026
METHODS = {'B0_THEORETICAL': 'B0_delay', 'B1_GLOBAL_MEDIAN': 'B1_delay',
           'B2_CATEGORY_MEDIAN': 'B2_delay', 'B3_CLIENT_MEDIAN': 'B3_delay',
           'KM_P50': 'km_P50', 'COX_P50': 'cox_P50', 'RSF_P50': 'rsf_P50'}
REFERENCE = 'B3_CLIENT_MEDIAN'
KEYS = ['partition_id', 'canonical_invoice_id']
DATE_COLUMNS = ['Invoice date', 'Date paid', 'Date payment expected', 'Due date',
                'Period start date', 'Period end date']


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''): h.update(chunk)
    return h.hexdigest()


def clean_json(value):
    if isinstance(value, dict): return {str(k): clean_json(v) for k, v in value.items()}
    if isinstance(value, (tuple, list)): return [clean_json(v) for v in value]
    if isinstance(value, (np.integer,)): return int(value)
    if isinstance(value, (np.bool_,)): return bool(value)
    if value is None or value is pd.NA or value is pd.NaT: return None
    if isinstance(value, (float, np.floating)): return float(value) if np.isfinite(value) else None
    if isinstance(value, (pd.Timestamp, datetime)): return value.isoformat()
    if isinstance(value, Path): return str(value)
    return value


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(clean_json(value), indent=2, ensure_ascii=False, allow_nan=False), encoding='utf-8')


def output_dir(root: Path, stage: str) -> Path:
    p = root / 'data' / 'outputs' / 'notebooks_10_15' / stage
    p.mkdir(parents=True, exist_ok=True)
    return p


def save_tables(folder: Path, **tables) -> None:
    for name, frame in tables.items(): frame.to_csv(folder / f'{name}.csv', index=False, encoding='utf-8-sig')


def read_csv(root: Path, relative: str) -> pd.DataFrame:
    p = root / relative
    if not p.is_file(): raise FileNotFoundError(f'Prérequis absent : {relative}. Exécuter le notebook amont correspondant.')
    return pd.read_csv(p, low_memory=False)


def source_data(root: Path) -> pd.DataFrame:
    # T1 est une copie de lecture du classeur brut ; aucune écriture vers data/raw.
    return read_csv(root, 'data/t1/Revenue_database.csv')


def typed_source(raw: pd.DataFrame) -> pd.DataFrame:
    typed = raw.copy()
    for col in DATE_COLUMNS:
        if col in typed: typed[col], _ = parse_dates(typed[col], col)
    return typed


def provenance(root: Path, relative_paths: list[str]) -> dict:
    return {'version': VERSION, 'code_sha256': digest(Path(__file__)), 'inputs': {p: digest(root/p) for p in relative_paths},
            'publication_authorized': False}


def assert_development(frame: pd.DataFrame) -> None:
    if frame.empty: raise ValueError('Aucune prédiction de développement.')
    if not set(frame.block).issubset({'selection', 'calibration'}):
        raise ValueError('Le test final ne doit pas entrer dans le développement.')
    if frame.duplicated(KEYS).any(): raise ValueError('Factures/partitions dupliquées.')
    # Les factures de validation de S1/S2 et de calibration sont distinctes.
    if frame.canonical_invoice_id.duplicated().any(): raise ValueError('Facture répétée entre fenêtres évaluées.')
    if not frame.event.isin([0, 1]).all() or not frame.duration_days.ge(0).all():
        raise ValueError('Cibles de survie invalides.')
    if pd.to_datetime(frame.invoice_date).ge(pd.Timestamp('2026-01-01')).any():
        raise ValueError('Factures du test final détectées.')


def development(root: Path, *, comparators: bool = True) -> pd.DataFrame:
    work = read_csv(root, 'data/t9/t9_rsf_predictions_dev.csv')
    assert_development(work)
    cox = read_csv(root, 'data/t8/t8_cox_predictions_dev.csv')
    assert_development(cox)
    work = work.merge(cox[KEYS+['cox_P10', 'cox_P90', 'cox_linear_predictor']],
                      on=KEYS, validate='one_to_one', how='left')
    km = read_csv(root, 'data/t7/t7_predictions_dev.csv')
    work = work.merge(km[KEYS+['km_selected_group', 'km_selected_support_days']],
                      on=KEYS, validate='one_to_one', how='left')
    fits = read_csv(root, 'data/t9/t9_rsf_fits.csv')
    work = work.merge(fits[['fit_partition_id', 'fit_cutoff']], on='fit_partition_id', validate='many_to_one')
    for c in ['invoice_date', 'cutoff_date', 'fit_cutoff']: work[c] = pd.to_datetime(work[c], errors='raise')
    if not work.invoice_date.gt(work.fit_cutoff).all(): raise ValueError('Origine postérieure à la facture évaluée.')
    work['feature_origin_after_fit'] = pd.to_datetime(work.feature_cutoff).gt(work.fit_cutoff)
    work['history_bucket'] = history_bucket(work.client_n_prior_observed)
    work['horizon_bucket'] = horizon_bucket((work.invoice_date-work.fit_cutoff).dt.days)
    work['invoice_month_group'] = work.invoice_date.dt.to_period('M').astype(str)
    if comparators:
        raw = typed_source(source_data(root))
        descriptors = build_invoice_descriptors(raw)
        work = work.merge(descriptors[['Source', 'Invoice ID', 'date_payment_expected', 'expected_date_conflict']],
                          on=['Source', 'Invoice ID'], how='left', validate='many_to_one')
        work['B0_delay'] = (pd.to_datetime(work.date_payment_expected)-work.invoice_date).dt.days
        work.loc[work.expected_date_conflict.fillna(True), 'B0_delay'] = np.nan
        # Les mêmes trains que T7 fournissent la médiane catégorie manquante des exports.
        features = read_csv(root, 'data/t6/t6_features_by_partition.csv')
        work['B2_delay'] = np.nan
        for pid, part in work.groupby('fit_partition_id'):
            train = features.loc[features.partition_id.eq(pid) & features.model_eligible.astype(str).str.lower().eq('true')].copy()
            model = fit_median_baselines(train)
            work.loc[part.index, 'B2_delay'] = predict_median_delay(part, model, 'B2_CATEGORY_MEDIAN')[0]
    return work


def run_intervals(root: Path):
    frame = development(root, comparators=False)
    selected = frame.loc[frame.block.eq('selection')]
    long, params = [], []
    for method in ['KM', 'COX', 'RSF']:
        spec = get_interval_spec(method)
        cal = fit_interval_calibration(selected, spec, fit_scope='selection', min_observations=100)
        applied = apply_interval_calibration(frame, spec, cal)
        # Le délai ne peut être négatif. Ne pas fabriquer un quantile brut absent.
        applied['cal_P10'] = applied.cal_P10.clip(lower=0)
        applied['cal_P90'] = applied.cal_P90.clip(lower=0)
        for q, col in [('P10', spec.lower_column), ('P50', spec.median_column), ('P90', spec.upper_column)]:
            applied[q] = applied[col]
        applied['cal_width'] = applied.cal_P90-applied.cal_P10
        applied['cal_P10_date'] = applied.invoice_date+pd.to_timedelta(applied.cal_P10, unit='D')
        applied['evaluation_scope'] = np.where(applied.block.eq('selection'), 'IN_SAMPLE_CALIBRATION', 'HELD_OUT_2025')
        valid = applied[['cal_P10', 'cal_P50', 'cal_P90']].dropna()
        assert valid.cal_P10.ge(0).all() and valid.cal_P10.le(valid.cal_P50).all() and valid.cal_P50.le(valid.cal_P90).all()
        assert applied.loc[applied[spec.upper_column].isna(), 'cal_P90'].isna().all()
        long.append(applied); params.append(cal.as_dict())
    long = pd.concat(long, ignore_index=True)
    coverage = summarize_intervals(long, ['block', 'fold_id', 'method'])
    segment = []
    for col in ['history_bucket', 'horizon_bucket', 'revenue_category']:
        t = summarize_intervals(long.loc[long.block.eq('calibration')], ['method', col])
        t = t.rename(columns={col: 'segment'}); t['profile'] = col
        t['support_ok'] = t.n_intervals.ge(20)
        segment.append(t)
    segments = pd.concat(segment, ignore_index=True)
    folder = output_dir(root, '10')
    save_tables(folder, predictions=long, parameters=pd.DataFrame(params), coverage=coverage, segments=segments)
    report = provenance(root, ['data/t9/t9_rsf_predictions_dev.csv', 'data/t8/t8_cox_predictions_dev.csv', 'data/t5/t5_protocol.json'])
    report.update(n_invoices=len(frame), n_observed=int(frame.event.sum()), n_censored=int(frame.event.eq(0).sum()),
                  fit_scope='S1/S2', evaluation_scope='calibration 2025', test_evaluated=False,
                  feature_origin_after_fit=int(frame.feature_origin_after_fit.sum()),
                  limitations=['Couverture sur paiements observés seulement : biais de censure possible.',
                               'Dépendance temporelle : aucune garantie conforme sous échangeabilité.',
                               'Cox/RSF amont : variables recalculées après origine sur certaines lignes ; couverture descriptive, non déployable.',
                               'Bornes calibrées = intervalles empiriques, pas quantiles extrapolés de survie.'])
    write_json(folder/'report.json', report)
    return long, coverage, segments, report


def c_index(duration, event, prediction):
    d, e, p = map(np.asarray, (duration, event, prediction))
    valid = np.isfinite(d) & np.isfinite(p)
    d,e,p = d[valid],e[valid],p[valid]
    num=den=0
    for i in np.flatnonzero(e == 1):
        later = d > d[i]
        den += int(later.sum())
        num += float((p[later] > p[i]).sum()) + .5*float((p[later] == p[i]).sum())
    return (num/den if den else np.nan), den


def scores(frame: pd.DataFrame, methods=METHODS) -> pd.DataFrame:
    observed = frame.event.eq(1)
    common = observed & np.isfinite(frame[list(methods.values())].astype(float)).all(axis=1)
    rows=[]
    for method,col in methods.items():
        for population, mask in [('available', observed & frame[col].notna()), ('paired_all_methods', common)]:
            m=delay_metrics(frame.loc[mask,'duration_days'], frame.loc[mask,col])
            ci, pairs=c_index(frame.duration_days.astype(float), frame.event, frame[col].astype(float))
            rows.append({'method':method,'population':population,**m,'n_total':len(frame),
                         'n_observed':int(observed.sum()),'n_censored':int((~observed).sum()),
                         'coverage':float(frame[col].notna().mean()),'c_index':ci,'comparable_pairs':pairs})
    return pd.DataFrame(rows)


def paired_gain(frame, candidate, reference, *, cluster='client_id', n_boot=1000, seed=SEED):
    sub=frame.loc[frame.event.eq(1)].dropna(subset=[candidate,reference,'duration_days',cluster]).copy()
    if sub.empty: return {'n':0,'n_clients':0,'gain':None,'ci_low':None,'ci_high':None,'cluster':cluster}
    a=(sub[candidate]-sub.duration_days).abs().to_numpy()
    b=(sub[reference]-sub.duration_days).abs().to_numpy()
    codes,groups=pd.factorize(sub[cluster]); sums=np.bincount(codes, weights=b-a); denom=np.bincount(codes, weights=b)
    rng=np.random.default_rng(seed); boot=[]
    for _ in range(n_boot):
        ix=rng.integers(0,len(groups),len(groups)); total=denom[ix].sum()
        if total>0:boot.append(sums[ix].sum()/total)
    lo,hi=np.quantile(boot,[.025,.975]) if len(groups)>1 and boot else (np.nan,np.nan)
    return {'n':len(sub),'n_clients':sub.client_id.nunique(),'gain':float((b-a).sum()/b.sum()) if b.sum() else np.nan,
            'ci_low':lo,'ci_high':hi,'cluster':cluster,'n_clusters':len(groups)}


def step_value(times, values, at, *, left=False, initial=1.):
    times=np.asarray(times,float); values=np.asarray(values,float); at=np.asarray(at,float)
    ix=np.searchsorted(times,at,side='left' if left else 'right')-1
    return np.where(ix>=0,values[np.maximum(ix,0)],initial)


def ipcw_brier(train, evaluation, survival, horizons):
    # G estimé sur le train : événement de la distribution G = censure.
    from .survival_models import fit_kaplan_meier
    g=fit_kaplan_meier(train.duration_days,1-train.event, min_observations=1,min_events=1)
    d=evaluation.duration_days.to_numpy(float); ev=evaluation.event.to_numpy(int)
    rows=[]
    for j,t in enumerate(horizons):
        at_risk=d>t; observed=(d<=t)&(ev==1)
        gt=float(step_value(g.times,g.survival,[t])[0]); gi=step_value(g.times,g.survival,d,left=True)
        ok=(gt>0) and np.all(gi[observed]>0) and t<min(train.duration_days.max(),evaluation.duration_days.max())
        if not ok or not np.isfinite(survival[:,j]).all():
            rows.append({'horizon':t,'brier':np.nan,'reason':'INSUFFICIENT_SUPPORT'});continue
        terms=np.zeros(len(d));terms[observed]=survival[observed,j]**2/gi[observed]
        terms[at_risk]=(1-survival[at_risk,j])**2/gt
        rows.append({'horizon':t,'brier':float(terms.mean()),'reason':'OK'})
    return pd.DataFrame(rows)


def survival_scores(root, frame):
    features=read_csv(root,'data/t6/t6_features_by_partition.csv')
    curves=read_csv(root,'data/t7/t7_curves.csv')
    baseline=read_csv(root,'data/t8/t8_cox_baseline.csv')
    rows=[]
    for pid,part in frame.groupby('partition_id'):
        fit_id=part.fit_partition_id.iloc[0]
        train=features.loc[features.partition_id.eq(fit_id)&features.model_eligible.astype(str).str.lower().eq('true')].copy()
        train['event']=pd.to_numeric(train.event);train['duration_days']=pd.to_numeric(train.duration_days)
        horizons=np.array([15,30,60,90,120,180],float)
        for method in ['KM','COX','RSF']:
            if method=='RSF':
                rows.append({'partition_id':pid,'method':method,'horizon':np.nan,'brier':np.nan,'ibs':np.nan,'reason':'FULL_CURVES_NOT_EXPORTED_T9'});continue
            matrix=[]
            for _,row in part.iterrows():
                if method=='KM':
                    c=curves.loc[curves.fit_partition_id.eq(fit_id)&curves.group_type.eq(row.km_P50_source)&curves.group_value.eq(row.km_selected_group)].sort_values('time')
                    s=step_value(c.time,c.survival,horizons) if len(c) else np.full(len(horizons),np.nan)
                    if len(c): s[horizons>c.max_support_days.iloc[0]]=np.nan
                else:
                    c=baseline.loc[baseline.fit_partition_id.eq(fit_id)].sort_values('time')
                    h=step_value(c.time,c.cumulative_hazard,horizons,initial=0)
                    s=np.exp(-h*np.exp(row.cox_linear_predictor));s[horizons>c.time.max()]=np.nan
                matrix.append(s)
            b=ipcw_brier(train,part,np.array(matrix),horizons)
            valid=b.brier.notna()
            ibs=float(np.trapezoid(b.loc[valid,'brier'],b.loc[valid,'horizon'])/(b.loc[valid,'horizon'].iloc[-1]-b.loc[valid,'horizon'].iloc[0])) if valid.sum()>1 else np.nan
            b['ibs']=ibs;b['integration_range']=','.join(map(str,b.loc[valid,'horizon'].tolist()))
            b['partition_id']=pid;b['method']=method;rows.extend(b.to_dict('records'))
    return pd.DataFrame(rows)


def decision_evidence(frame):
    if not frame.block.eq('selection').all(): raise ValueError('Sélection autorisée uniquement sur S1/S2.')
    records=[]
    for method,col in METHODS.items():
        if method==REFERENCE:continue
        gains=[paired_gain(frame,col,METHODS[REFERENCE],cluster=c) for c in ['client_id','invoice_month_group']]
        windows=[paired_gain(part,col,METHODS[REFERENCE],n_boot=200) for _,part in frame.groupby('fold_id')]
        supported=len(windows)>=2 and all(w['n']>=20 and w['n_clients']>=5 and (w['gain'] or 0)>0 for w in windows)
        g=gains[0]
        passed=(g['n']>=50 and g['n_clients']>=10 and g['gain'] is not None and g['gain']>=.02
                and all(x['ci_low'] is not None and x['ci_low']>0 for x in gains) and supported)
        origin_violations=int(frame.feature_origin_after_fit.sum()) if 'feature_origin_after_fit' in frame and method in {'COX_P50','RSF_P50'} else 0
        passed=passed and origin_violations==0
        records.append({'method':method,'origin_violations':origin_violations,**g,'ci_month_low':gains[1]['ci_low'], 'ci_month_high':gains[1]['ci_high'],
                        'two_windows_positive_supported':supported,'replacement_evidence':bool(passed)})
    return pd.DataFrame(records)


def run_comparison(root):
    frame=development(root)
    tables=[]
    for scope, part in [('selection',frame.loc[frame.block.eq('selection')]),('calibration',frame.loc[frame.block.eq('calibration')])]:
        tables.append(scores(part).assign(scope=scope))
    comparison=pd.concat(tables,ignore_index=True)
    folds=pd.concat([scores(p).assign(partition_id=k) for k,p in frame.groupby('partition_id')],ignore_index=True)
    gains=[]
    for scope,part in frame.groupby('block'):
        for method,col in METHODS.items():
            if method==REFERENCE:continue
            for cluster in ['client_id','invoice_month_group']:
                gains.append({'scope':scope,'method':method,**paired_gain(part,col,METHODS[REFERENCE],cluster=cluster)})
    segments=[]
    for profile in ['history_bucket','horizon_bucket','revenue_category']:
        for (scope,key),part in frame.groupby(['block',profile],dropna=False):
            s=scores(part); s['scope']=scope;s['profile']=profile;s['segment']=key
            s['support_ok']=s.n.ge(20)
            ref=part.loc[part.event.eq(1),'B3_delay']
            for method,col in METHODS.items():
                idx=s.method.eq(method)
                paired=part.loc[part.event.eq(1)].dropna(subset=[col,'B3_delay'])
                harm=((paired[col]-paired.duration_days).abs()-(paired.B3_delay-paired.duration_days).abs()).mean()
                s.loc[idx,'harm_vs_B3_days']=harm
            segments.append(s)
    evidence=decision_evidence(frame.loc[frame.block.eq('selection')])
    surv=survival_scores(root,frame)
    folder=output_dir(root,'11')
    save_tables(folder,origin_audit=frame[KEYS+['block','fit_cutoff','feature_cutoff','feature_origin_after_fit']],predictions=frame,comparison=comparison,folds=folds,gains=pd.DataFrame(gains),segments=pd.concat(segments),selection_evidence=evidence,survival_scores=surv)
    report=provenance(root,['data/t5/t5_protocol.json','data/t9/t9_rsf_predictions_dev.csv','data/t8/t8_cox_predictions_dev.csv'])
    report.update(test_evaluated=False,n_invoices=len(frame),n_observed=int(frame.event.sum()),
                  feature_origin_after_fit=int(frame.feature_origin_after_fit.sum()),
                  origin_warning='Cox/RSF : scores amont descriptifs à la facture, incompatibles avec une prévision entièrement figée à la clôture ; sélection bloquée.',
                  comparison='mêmes factures, calcul depuis les prédictions; aucune moyenne de MAE de tailles différentes',
                  theoretical_limitation='Date théorique extraite après coup; disponibilité historique non certifiée.',
                  survival_limitation='RSF : courbes complètes absentes de T9, Brier/IBS non estimés; ne pas les reconstruire à partir de trois quantiles.')
    write_json(folder/'report.json',report)
    return frame,comparison,pd.DataFrame(gains),evidence,surv,report

def history_asof(root, cutoff, raw=None):
    canonical=read_csv(root,'data/t3/canonical_with_status.csv')
    canonical['payment_status_norm'],_=normalize_payment_status(canonical.payment_status_norm)
    for c in ['canonical_Invoice date','canonical_Date paid']:
        canonical[c]=pd.to_datetime(canonical[c],errors='coerce')
    targets=build_survival_targets(canonical,pd.Timestamp(cutoff))
    descriptors=build_invoice_descriptors(typed_source(source_data(root) if raw is None else raw))
    targets=targets.merge(descriptors,on=['Source','Invoice ID'],how='left',validate='one_to_one')
    train=targets.loc[targets.target_state.isin(['CANDIDATE','CENSORED'])].copy()
    assert not train.canonical_invoice_id.duplicated().any()
    assert train.Source.isin(['Legacy','Pennylane']).all()
    assert train.invoice_date.le(cutoff).all() and train.duration_days.ge(0).all()
    assert train.loc[train.event.eq(1),'date_paid'].le(cutoff).all()
    # La date future éventuellement portée par T3 ne voyage pas dans l'objet entraîné.
    train.loc[train.event.eq(0),'date_paid']=pd.NaT
    return train,targets


def run_final(root, cutoff='2026-09'):
    frame=read_csv(root,'data/outputs/notebooks_10_15/11/predictions.csv')
    assert_development(frame)
    selection=frame.loc[frame.block.eq('selection')].copy()
    evidence=decision_evidence(selection)
    # Les modèles complexes demeurent challengers tant que diagnostics et gain ne passent pas.
    allowed=evidence.loc[evidence.replacement_evidence & evidence.method.isin(['B1_GLOBAL_MEDIAN','B2_CATEGORY_MEDIAN','KM_P50'])]
    chosen=REFERENCE if allowed.empty else str(allowed.sort_values('gain',ascending=False).iloc[0].method)
    routes=[]
    for client,part in selection.groupby('client_id'):
        # Le support par client est souvent trop petit : pas de seuil optimisé sur un client isolé.
        observed=part.loc[part.event.eq(1)]
        routes.append({'client_id':client,'method':chosen,'validation_n':len(observed),
                       'reason':'GLOBAL_VALIDATED_POLICY_NO_RELIABLE_CLIENT_SPECIFIC_GAIN'})
    close=resolve_cutoff_date(cutoff)
    train,targets=history_asof(root,close)
    median=fit_median_baselines(train,fitted_cutoff=close)
    km=fit_hierarchical_km(train,fit_cutoff=close,fit_partition_id=f'forecast|{cutoff}')
    manifest=provenance(root,['data/t5/t5_protocol.json','data/t9/t9_rsf_predictions_dev.csv','data/t3/canonical_with_status.csv','data/t1/Revenue_database.csv'])
    config={'method':chosen,'scope':'selection_S1_S2_only','min_relative_gain':.02,
            'bootstrap':'client et mois, deux analyses de sensibilité séparées',
            'seed':SEED,'cutoff':str(close.date()),'test_used_for_selection':False,
            'rounding':'arrondi au jour le plus proche, demi-jour vers le haut',
            'median_thresholds':{'client':median.min_client_history,'category':median.min_category_history},
            'confidence':'NOT_CALIBRATED','ml_enabled':False}
    stamp=hashlib.sha256(json.dumps(clean_json({**manifest,**config}),sort_keys=True).encode()).hexdigest()[:16]
    bundle={'version':VERSION+'-'+stamp,'config':config,'median':median,'km':km,'routes':pd.DataFrame(routes),
            'provenance':manifest,'publication_authorized':False}
    folder=output_dir(root,'12'); dest=folder/'model_bundle.pkl'
    dest.write_bytes(pickle.dumps(bundle,protocol=5))
    restored=pickle.loads(dest.read_bytes())
    original=predict_median_delay(train.head(10),median,REFERENCE)[0]
    pd.testing.assert_series_equal(original,predict_median_delay(train.head(10),restored['median'],REFERENCE)[0])
    manifest.update(config=config,model_version=bundle['version'],bundle_sha256=digest(dest),
                    n_training=len(train),n_events=int(train.event.sum()),n_censored=int(train.event.eq(0).sum()),
                    n_quarantined=int((~targets.target_state.isin(['CANDIDATE','CENSORED'])).sum()),
                    test_evaluated=False,selection_evidence=evidence.to_dict('records'),
                    limitations=['Test 2026 déjà consulté dans T4 : ne serait plus un test vierge.',
                                 'Modèles Cox/RSF locaux non validés pour activation ; aucun gain stable ne doit être présumé.',
                                 'Refit à la clôture après gel de règle, sans évaluation du test final.',
                                 'Snapshots historiques reconstruits, absence de lettrage confirmé.'])
    save_tables(folder,routes=pd.DataFrame(routes),selection_evidence=evidence,
                training_audit=train[['canonical_invoice_id','invoice_date','date_paid','event','duration_days','client_id']],
                target_states=targets.groupby(['target_state','target_reason'],dropna=False).size().rename('n').reset_index())
    write_json(folder/'manifest.json',manifest)
    (folder/'model_card.md').write_text('# Moteur expérimental de date de paiement\n\n'
        f"Version : {bundle['version']}\n\nMéthode : {chosen}. Entraînement : {len(train)} factures, arrêté {close.date()}.\n\n"
        'La règle est sélectionnée uniquement sur S1/S2. La calibration et le test final ne déterminent pas la méthode. '
        'La médiane observée ignore la censure : KM est conservé comme diagnostic. '
        'Aucune confiance calibrée ni publication opérationnelle. Trois clôtures prospectives réelles restent requises.\n',encoding='utf-8')
    return bundle,manifest,evidence


def load_bundle(root):
    folder=output_dir(root,'12'); manifest=json.loads((folder/'manifest.json').read_text(encoding='utf-8'))
    if digest(folder/'model_bundle.pkl')!=manifest['bundle_sha256']: raise ValueError('Empreinte du modèle différente du manifeste.')
    # Objet créé localement : ne jamais charger un pickle provenant d'un upload non fiable.
    return pickle.loads((folder/'model_bundle.pkl').read_bytes())


def predict_experimental(raw, cutoff, bundle):
    close=resolve_cutoff_date(cutoff)
    if pd.Timestamp(bundle['config']['cutoff'])!=close: raise ValueError('Refaire le notebook 12 pour cette clôture.')
    if not raw.index.is_unique: raise ValueError('Index source non unique.')
    required={'Source','TransType','Payment status','Invoice date','Date paid','Scenario','End customer','Billable customer'}
    if required-set(raw):raise ValueError(f'Colonnes manquantes : {sorted(required-set(raw))}')
    if any(str(c).startswith('pred_') for c in raw):raise ValueError('Source déjà enrichie : utiliser le fichier source initial.')
    work=typed_source(raw)
    status,quality=normalize_payment_status(work['Payment status'])
    norm=work.Source.astype('string').str.strip().str.casefold()
    work['Source']=norm.map({'forecast':'Forecast','legacy':'Legacy','pennylane':'Pennylane'}).fillna(work.Source)
    identified=assign_event_identity(work) if work.Source.eq('Forecast').any() else pd.DataFrame({'event_id':pd.Series(dtype='string')})
    out=raw.copy()
    out['pred_Event_ID']=identified.event_id.reindex(raw.index)
    out['pred_Status']='OUT_OF_SCOPE';out['pred_Reason_Code']='NOT_FORECAST'
    is_forecast=norm.eq('forecast').fillna(False)
    out.loc[is_forecast,'pred_Status']='REVIEW';out.loc[is_forecast,'pred_Reason_Code']='NOT_ELIGIBLE_OR_INVALID_IDENTITY'
    invalid_date=work['Invoice date'].isna() | work['Invoice date'].le(close)
    out.loc[is_forecast&invalid_date,'pred_Reason_Code']='INVOICE_DATE_NOT_FUTURE_OR_MISSING'
    paid_raw=raw['Date paid'].notna() & raw['Date paid'].astype('string').str.strip().ne('')
    eligible=(is_forecast & status.eq(False).fillna(False) & ~invalid_date & ~paid_raw
              & work.TransType.astype('string').str.strip().str.casefold().eq('forecast').fillna(False)
              & out.pred_Event_ID.notna())
    # Si une copie d'événement est incohérente, aucune copie n'est prédite.
    ids_bad=set(out.loc[is_forecast & ~eligible,'pred_Event_ID'].dropna())
    eligible &= ~out.pred_Event_ID.isin(ids_bad)
    out.loc[is_forecast & paid_raw,'pred_Reason_Code']='FORECAST_HAS_RECORDED_PAYMENT'
    client=work['End customer'].fillna(work['Billable customer']).map(anonymize_client)
    cold=work['Long code'].astype('string').str.match(r'^(SU|PS)NB[NI]',case=False,na=False)
    client=client.mask(cold)
    # Contradiction catégorie/code : revue, aucune correction métier implicite.
    code=work['Long code'].astype('string').str.upper()
    category=work['Revenue category'].astype('string').str.casefold()
    conflict=(code.str.startswith('SU',na=False)&~category.eq('license').fillna(False)) | (code.str.startswith('PS',na=False)&~category.isin(['services','professional services']))
    bad=set(out.loc[eligible & conflict,'pred_Event_ID'])
    eligible &= ~out.pred_Event_ID.isin(bad)
    out.loc[out.pred_Event_ID.isin(bad),'pred_Reason_Code']='CATEGORY_CODE_CONFLICT'
    columns=['pred_Delay_P10','pred_Delay_P50','pred_Delay_P90','pred_N_hist','pred_Stability','pred_Theoretical_Gap']
    for c in columns:out[c]=np.nan
    for q in ['P10','P50','P90']:out[f'pred_Date_payment_expected_{q}']=pd.NaT
    for c in ['pred_Method','pred_Method_Reason','pred_Fallback_Level']:out[c]=pd.Series(pd.NA,index=out.index,dtype='string')
    out['pred_Confidence']='NOT_CALIBRATED';out['pred_Drift_flag']='NOT_EVALUATED'
    out['pred_Model_Version']=bundle['version'];out['pred_Cutoff_Date']=close
    out['pred_Mode']='EXPERIMENTAL_NOT_PUBLISHED'
    unique=work.loc[eligible].assign(event_id=out.loc[eligible,'pred_Event_ID'],client_id=client.loc[eligible])
    unique=unique.drop_duplicates('event_id').copy()
    unique['invoice_date']=unique['Invoice date'];unique['revenue_category']=unique['Revenue category']
    if not unique.empty:
        method=bundle['config']['method']
        if method=='KM_P50':
            k=predict_km_quantiles(unique,bundle['km'])
            delay=k.km_P50; fallback=k.km_P50_source
            for q in ['P10','P90']:unique[f'pred_Delay_{q}']=k[f'km_{q}']
            # Quantiles bruts, pas de promesse de couverture transférée à la nouvelle clôture.
        else:
            delay,fallback=predict_median_delay(unique,bundle['median'],method)
            for q in ['P10','P90']:unique[f'pred_Delay_{q}']=np.nan
        unique['pred_Delay_P50']=delay
        unique['pred_N_hist']=unique.client_id.map(bundle['median'].client_counts).fillna(0)
        unique['pred_Fallback_Level']=fallback
        unique['pred_Method']=method
        unique['pred_Method_Reason']='POLITIQUE_GELEE_SUR_SELECTION;REPLI_'+fallback.astype(str)
        pred=unique.set_index('event_id')
        for c in ['pred_Delay_P10','pred_Delay_P50','pred_Delay_P90','pred_N_hist','pred_Fallback_Level','pred_Method','pred_Method_Reason']:
            mapped=out.pred_Event_ID.map(pred[c]);out.loc[eligible,c]=mapped.loc[eligible]
        success=eligible & out.pred_Delay_P50.notna() & np.isfinite(out.pred_Delay_P50) & out.pred_Delay_P50.ge(0)
        out.loc[eligible,'pred_Status']='ABSTAINED';out.loc[eligible,'pred_Reason_Code']='INSUFFICIENT_SUPPORT'
        out.loc[success,'pred_Status']='PREDICTED';out.loc[success,'pred_Reason_Code']='EXPERIMENTAL_ESTIMATE'
        for q in ['P10','P50','P90']:
            rounded=np.floor(out[f'pred_Delay_{q}']+.5)
            out[f'pred_Date_payment_expected_{q}']=work['Invoice date']+pd.to_timedelta(rounded.where(success),unit='D')
        out['pred_Theoretical_Gap']=(out.pred_Date_payment_expected_P50-work['Date payment expected']).dt.days
    # Contrats non négociables : aucune réécriture source, même prédiction par événement.
    pd.testing.assert_frame_equal(out[raw.columns],raw,check_exact=True)
    predicted=out.pred_Date_payment_expected_P50.notna()
    assert (eligible | ~predicted).all()
    assert work.loc[predicted,'Invoice date'].gt(close).all()
    assert not paid_raw.loc[predicted].any()
    for q in ['P10','P50','P90']:
        assert out.loc[predicted].groupby('pred_Event_ID')[f'pred_Date_payment_expected_{q}'].nunique(dropna=False).le(1).all()
    out['pred_Run_ID']=hashlib.sha256((bundle['version']+str(close)+pd.util.hash_pandas_object(raw,index=True).values.tobytes().hex()).encode()).hexdigest()[:20]
    return out


def export_excel_stream(frame, summary, path):
    from openpyxl import Workbook
    book=Workbook(write_only=True)
    ws=book.create_sheet('Predictions');ws.append(list(frame.columns))
    for row in frame.itertuples(index=False,name=None):
        values=[]
        for v in row:
            if pd.isna(v):v=None
            elif isinstance(v,pd.Timestamp):v=v.to_pydatetime()
            elif isinstance(v,str) and v.startswith(('=','+','-','@')):
                # Forcer le type texte, sans changer la valeur source.
                from openpyxl.cell import WriteOnlyCell
                cell=WriteOnlyCell(ws,value=v);cell.data_type='s';v=cell
            values.append(v)
        ws.append(values)
    sheet=book.create_sheet('Synthese');sheet.append(list(summary.columns))
    for row in summary.itertuples(index=False,name=None):sheet.append(list(row))
    book.save(path)


def run_forecast(root,cutoff='2026-09', *, excel=True):
    bundle=load_bundle(root);raw=source_data(root)
    prediction=predict_experimental(raw,cutoff,bundle)
    folder=output_dir(root,'13')
    summary=prediction.groupby(['pred_Status','pred_Reason_Code'],dropna=False).size().rename('n_rows').reset_index()
    pred=prediction.loc[prediction.pred_Status.eq('PREDICTED')]
    event=pred.drop_duplicates('pred_Event_ID')
    save_tables(folder,forecast_enriched=prediction,summary=summary,
                events=event[[c for c in event if c.startswith('pred_')]+['Invoice date','End customer','Billable customer','Revenue category']],
                by_client=pred.groupby(['End customer','pred_Method','pred_Fallback_Level'],dropna=False).agg(n_rows=('pred_Status','size'),n_events=('pred_Event_ID','nunique')).reset_index())
    if excel:export_excel_stream(prediction,summary,folder/'forecast_experimental.xlsx')
    report=provenance(root,['data/t1/Revenue_database.csv','data/outputs/notebooks_10_15/12/model_bundle.pkl'])
    normalized,_=normalize_payment_status(raw['Payment status']);dates=typed_source(raw)['Invoice date']
    eligible=raw.Source.eq('Forecast')&normalized.eq(False).fillna(False)&dates.gt(resolve_cutoff_date(cutoff))
    report.update(n_source=len(raw),n_output=len(prediction),n_predicted_rows=len(pred),n_predicted_events=len(event),
                  n_future_unpaid_rows=int(eligible.sum()),coverage_future_unpaid_rows=len(pred)/max(1,int(eligible.sum())),
                  source_preserved=True,cutoff=cutoff,run_id=prediction.pred_Run_ID.iloc[0],
                  note='Sortie expérimentale. P10/P90 et confiance absents pour la médiane non calibrée.',
                  n_source_columns=len(raw.columns))
    write_json(folder/'report.json',report)
    return prediction,summary,report

def amount_table(raw, keys, *, line_column='Invoice Line ID', amount='Amount Inc VAT'):
    """Hypothèse diagnostique : montant TTC constant par ligne, répété par période.

    Un montant variable, une identité vide ou un taux/devise absent est mis en revue.
    La somme concerne uniquement les lignes de facture distinctes, dans un scénario.
    """
    needed=set(keys+[line_column,amount])
    if needed-set(raw):raise ValueError(f'Champs cash manquants : {sorted(needed-set(raw))}')
    frame=raw.copy();frame[amount]=pd.to_numeric(frame[amount],errors='coerce')
    records=[]
    for key,g in frame.groupby(keys,dropna=False,sort=False):
        if not isinstance(key,tuple):key=(key,)
        row=dict(zip(keys,key));reason=[];values=[]
        if any(pd.isna(v) or not str(v).strip() for v in key):reason.append('MISSING_GROUP_IDENTITY')
        if g[line_column].isna().any():reason.append('MISSING_LINE_ID')
        for _,line in g.groupby(line_column,dropna=False):
            amounts=line[amount].dropna().unique()
            if len(amounts)!=1 or line[amount].isna().any():reason.append('AMOUNT_NOT_CONSTANT_PER_LINE')
            else:values.append(float(amounts[0]))
        total=sum(values) if not reason else np.nan
        if np.isfinite(total) and total<=0:reason.append('NON_POSITIVE_INVOICE_AMOUNT');total=np.nan
        records.append({**row,'cash_amount':total,'n_source_rows':len(g),'n_lines':g[line_column].nunique(),
                        'amount_status':'REVIEW' if reason else 'ASSUMPTION_ONLY',
                        'amount_reason':';'.join(sorted(set(reason))) or 'CONSTANT_TTC_PER_DISTINCT_LINE'})
    return pd.DataFrame(records,columns=keys+['cash_amount','n_source_rows','n_lines','amount_status','amount_reason'])


def monthly_comparison(frame, methods):
    """Compare uniquement les mêmes factures payées, par scénario et devise."""
    rows=[];metrics=[]
    for (scope,scenario,currency),g in frame.groupby(['block','Scenario','Currency'],dropna=False):
        for method,col in methods.items():
            s=g.dropna(subset=['actual_date',col,'cash_amount']).copy()
            if s.empty:continue
            actual=s.groupby(pd.to_datetime(s.actual_date).dt.to_period('M')).cash_amount.sum()
            pred=s.groupby(pd.to_datetime(s[col]).dt.to_period('M')).cash_amount.sum()
            months=pd.period_range(min(actual.index.min(),pred.index.min()),max(actual.index.max(),pred.index.max()),freq='M')
            a=actual.reindex(months,fill_value=0);p=pred.reindex(months,fill_value=0);err=p-a
            for i,m in enumerate(months):
                rows.append({'scope':scope,'Scenario':scenario,'Currency':currency,'method':method,'month':str(m),
                             'actual':a.iloc[i],'predicted':p.iloc[i],'error':err.iloc[i],'cumulative_error':err.cumsum().iloc[i]})
            metrics.append({'scope':scope,'Scenario':scenario,'Currency':currency,'method':method,
                            'n_invoices':s.canonical_invoice_id.nunique(),'n_months':len(months),
                            'wape':err.abs().sum()/a.abs().sum() if a.abs().sum() else np.nan,
                            'bias_total':err.sum(),'monthly_mae':err.abs().mean(),
                            'max_abs_cumulative_error':err.cumsum().abs().max(),
                            'status':'DIAGNOSTIC_AMOUNT_RULE_UNAPPROVED'})
    return pd.DataFrame(rows),pd.DataFrame(metrics)


def run_cash(root):
    raw=source_data(root)
    hist=raw.loc[raw.Source.isin(['Legacy','Pennylane']) & raw.TransType.eq('Invoice')]
    amounts=amount_table(hist,['Source','Invoice ID','Scenario','Currency'])
    prediction=read_csv(root,'data/outputs/notebooks_10_15/11/predictions.csv')
    paired=prediction.loc[prediction.event.eq(1)].dropna(subset=list(METHODS.values())).copy()
    paired['actual_date']=pd.to_datetime(paired.invoice_date)+pd.to_timedelta(paired.duration_days,unit='D')
    for method,col in METHODS.items():paired[method+'_date']=pd.to_datetime(paired.invoice_date)+pd.to_timedelta(np.floor(paired[col]+.5),unit='D')
    cash=paired.merge(amounts,on=['Source','Invoice ID'],how='left',validate='one_to_many')
    good=cash.loc[cash.amount_status.eq('ASSUMPTION_ONLY')].copy()
    monthly,metrics=monthly_comparison(good,{m:m+'_date' for m in METHODS})
    # Sensibilité des sorties Forecast : montant unique par événement/scénario,
    # jamais une somme de lignes de reconnaissance et de scénarios alternatifs.
    future=read_csv(root,'data/outputs/notebooks_10_15/13/forecast_enriched.csv')
    future=future.loc[future.pred_Status.eq('PREDICTED')].copy()
    future['_event_component']=future['pred_Event_ID']
    fa=amount_table(future,['pred_Event_ID','Scenario','Currency'],line_column='_event_component')
    fd=future.groupby(['pred_Event_ID','Scenario','Currency'],dropna=False).agg(
        predicted_date=('pred_Date_payment_expected_P50','first'),
        expected_n=('Date payment expected','nunique'),expected_date=('Date payment expected','first')).reset_index()
    fd.loc[fd.expected_n.ne(1),'expected_date']=pd.NA
    fd=fd.merge(fa,on=['pred_Event_ID','Scenario','Currency'],validate='one_to_one')
    from .cash import monthly_cash
    prospective=[]
    for method,col in [('predicted','predicted_date'),('theoretical','expected_date')]:
        for currency,p in fd.loc[fd.amount_status.eq('ASSUMPTION_ONLY')].groupby('Currency'):
            prospective.append(monthly_cash(p,col,'cash_amount').assign(method=method,Currency=currency))
    future_months=pd.concat(prospective,ignore_index=True) if prospective else pd.DataFrame(columns=['month','Scenario','cash_amount','method','Currency'])
    folder=output_dir(root,'14')
    save_tables(folder,amount_audit=amounts,monthly=monthly,metrics=metrics,
                historical_cash_population=cash[['canonical_invoice_id','block','Scenario','Currency','cash_amount','amount_status']],
                forecast_amount_audit=fd,forecast_monthly=future_months)
    report=provenance(root,['data/t1/Revenue_database.csv','data/outputs/notebooks_10_15/11/predictions.csv','data/outputs/notebooks_10_15/13/forecast_enriched.csv'])
    report.update(status='DIAGNOSTIC_ONLY',amount_rule_approved=False,
                  amount_rule='TTC constant par ligne de facture/scénario/devise ; somme des lignes distinctes. Forecast : TTC constant par événement/scénario/devise.',
                  n_invoice_scenario_amounts=len(amounts),n_amounts_in_review=int(amounts.amount_status.eq('REVIEW').sum()),
                  n_cash_invoices=good.canonical_invoice_id.nunique(),
                  actual_forecast_cash_available=False,
                  limitations=['Cash historique sur paiements observés et population appariée seulement : pas le cash total du portefeuille.',
                               'Comparaison de scénarios séparés, aucune conversion de devise.',
                               'La règle TTC exige validation comptable ; WAPE indicatif, aucune preuve de gain opérationnel.',
                               'Sans règlements futurs rapprochés, aucune précision des encaissements Forecast ne peut être mesurée.',
                               'P10/P90 manquants sur la baseline : pas de bande cash probabiliste inventée.'])
    write_json(folder/'report.json',report)
    return monthly,metrics,amounts,future_months,report


def freeze_register(path, rows, metadata):
    """Premier enregistrement immuable ; rejeu identique idempotent, conflit refusé."""
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    if rows.event_id.isna().any() or rows.event_id.duplicated().any():raise ValueError('Registre : un événement canonique unique est requis.')
    payload={'metadata':clean_json(metadata),'rows':clean_json(rows.to_dict('records'))}
    canonical=json.dumps(payload,sort_keys=True,ensure_ascii=False,allow_nan=False)
    fingerprint=hashlib.sha256(canonical.encode()).hexdigest()
    if path.exists():
        existing=json.loads(path.read_text(encoding='utf-8'))
        content={'metadata':existing['metadata'],'rows':existing['rows']}
        verified=hashlib.sha256(json.dumps(content,sort_keys=True,ensure_ascii=False,allow_nan=False).encode()).hexdigest()
        if verified!=existing['fingerprint'] or verified!=fingerprint:raise ValueError('Registre immuable : modification refusée. Créer une nouvelle version explicite.')
        return existing
    result={**payload,'fingerprint':fingerprint,'recorded_at_utc':datetime.now(timezone.utc).isoformat()}
    with path.open('x',encoding='utf-8') as f:json.dump(result,f,indent=2,ensure_ascii=False,allow_nan=False)
    return result


OBSERVATION_COLUMNS=['event_id','invoice_id','observed_paid_date','observation_date','match_status','match_method','payment_status','source_snapshot','source_sha256']


def evaluate_register(register, observations, *, evaluation_date):
    content={'metadata':register['metadata'],'rows':register['rows']}
    expected=hashlib.sha256(json.dumps(content,sort_keys=True,ensure_ascii=False,allow_nan=False).encode()).hexdigest()
    if register.get('fingerprint')!=expected:raise ValueError('Registre altéré : empreinte invalide.')
    pred=pd.DataFrame(register['rows']); observed=observations.copy()
    if set(OBSERVATION_COLUMNS)-set(observed):raise ValueError('Colonnes de rapprochement manquantes.')
    if observed.event_id.duplicated().any():raise ValueError('Rapprochement ambigu : plusieurs observations par événement.')
    matched=pred.merge(observed,on='event_id',how='left',validate='one_to_one',suffixes=('','_actual'))
    if matched.empty:return matched,{'n_registered':0,'n_observed':0,'mae_days':None}
    paid=pd.to_datetime(matched.observed_paid_date,errors='coerce',utc=True)
    at=pd.to_datetime(matched.observation_date,errors='coerce',utc=True)
    recorded=pd.Timestamp(register['recorded_at_utc'])
    end=pd.Timestamp(evaluation_date,tz='UTC') if pd.Timestamp(evaluation_date).tz is None else pd.Timestamp(evaluation_date)
    inv=pd.to_datetime(matched.invoice_date,errors='coerce',utc=True)
    valid=(matched.match_status.eq('CONFIRMED')&matched.match_method.eq('STABLE_ID')&matched.payment_status.eq('Paid')
           &paid.notna()&paid.ge(inv)&paid.gt(recorded)&paid.le(at)&at.le(end)&at.ge(recorded)
           &matched.invoice_id.notna()&matched.source_sha256.astype('string').str.fullmatch('[0-9a-fA-F]{64}',na=False)
           &matched.source_snapshot.notna())
    matched['evaluation_status']=np.where(valid,'OBSERVED_MATCHED','PENDING_OR_REVIEW')
    actual=(paid-inv).dt.total_seconds()/86400
    prediction=(pd.to_datetime(matched.predicted_payment_date,utc=True)-inv).dt.total_seconds()/86400
    m=delay_metrics(actual.loc[valid],prediction.loc[valid])
    m.update(n_registered=len(pred),n_observed=int(valid.sum()),n_pending_or_review=int((~valid).sum()),
             mode=register['metadata']['mode'],genuine_prospective=False)
    # Une déclaration de mode ne suffit pas : vérifier la chronologie et le fichier preuve.
    meta=register['metadata']
    snapshot=Path(meta.get('source_snapshot',''))
    frozen=pd.to_datetime(meta.get('snapshot_frozen_at_utc'),errors='coerce',utc=True)
    cutoff=resolve_cutoff_date(str(meta['cutoff'])[:7]).tz_localize('UTC')+pd.Timedelta(days=1)
    genuine=(meta.get('mode')=='PROSPECTIVE' and pd.notna(frozen) and frozen<=cutoff
             and recorded<=cutoff and snapshot.is_file()
             and digest(snapshot)==meta.get('source_sha256')
             and inv.gt(recorded).all())
    m['genuine_prospective']=bool(genuine)
    m['n_clients_observed']=int(matched.loc[valid,'client_id'].nunique())
    matched['valid_prospective_observation']=valid & bool(genuine)
    return matched,m


def run_prospective(root, *, evaluation_date='2026-10-26'):
    data=read_csv(root,'data/outputs/notebooks_10_15/13/events.csv')
    report13=json.loads((output_dir(root,'13')/'report.json').read_text(encoding='utf-8'))
    rows=pd.DataFrame({'event_id':data.pred_Event_ID,'client_id':data['End customer'].fillna(data['Billable customer']).map(anonymize_client),
                       'invoice_date':data['Invoice date'],'predicted_payment_date':data.pred_Date_payment_expected_P50,
                       'prediction_cutoff_date':data.pred_Cutoff_Date,'method':data.pred_Method,
                       'model_version':data.pred_Model_Version,'P10':data.pred_Date_payment_expected_P10,
                       'P90':data.pred_Date_payment_expected_P90})
    folder=output_dir(root,'15')
    metadata={'mode':'RETROSPECTIVE_REPLAY','run_id':report13['run_id'],'cutoff':report13['cutoff'],
              'source_sha256':report13['inputs']['data/t1/Revenue_database.csv'],
              'source_snapshot':'data/t1/Revenue_database.csv','code_version':VERSION,
              'source_frozen_before_cutoff_verified':False,'publication_authorized':False}
    register=freeze_register(folder/'registers'/f"{report13['run_id']}.json",rows,metadata)
    template=folder/'observations_template.csv'
    if not template.exists():pd.DataFrame(columns=OBSERVATION_COLUMNS).to_csv(template,index=False)
    obs_path=folder/'observations.csv'
    observed=pd.read_csv(obs_path) if obs_path.exists() else pd.DataFrame(columns=OBSERVATION_COLUMNS)
    matched,metrics=evaluate_register(register,observed,evaluation_date=evaluation_date)
    save_tables(folder,matched=matched,metrics=pd.DataFrame([metrics]))
    monitoring=[]; evidence_frames=[]
    for path in sorted((folder/'registers').glob('*.json')):
        reg=json.loads(path.read_text(encoding='utf-8'))
        mframe, result=evaluate_register(reg,observed,evaluation_date=evaluation_date)
        result.update(run_id=reg['metadata']['run_id'],cutoff=reg['metadata']['cutoff'])
        monitoring.append(result)
        if result.get('genuine_prospective') and not mframe.empty:
            evidence_frames.append(mframe.loc[mframe.valid_prospective_observation].assign(cutoff=reg['metadata']['cutoff']))
    all_evidence=pd.concat(evidence_frames,ignore_index=True) if evidence_frames else pd.DataFrame()
    # Un paiement ne gonfle pas le support total en apparaissant dans plusieurs clôtures.
    first=all_evidence.sort_values('prediction_cutoff_date').drop_duplicates('event_id') if len(all_evidence) else all_evidence
    n_paid=len(first);n_clients=int(first.client_id.nunique()) if len(first) else 0
    n_closures=int(all_evidence.cutoff.nunique()) if len(all_evidence) else 0
    requirements=pd.DataFrame([
        {'controle':'Trois clôtures prospectives avec paiements','minimum':3,'observé':n_closures,'statut':'PASS' if n_closures>=3 else 'EN_ATTENTE'},
        {'controle':'Paiements prospectifs uniques confirmés','minimum':50,'observé':n_paid,'statut':'PASS' if n_paid>=50 else 'EN_ATTENTE'},
        {'controle':'Clients prospectifs distincts','minimum':10,'observé':n_clients,'statut':'PASS' if n_clients>=10 else 'EN_ATTENTE'},
        {'controle':'Validation métier et critères de performance','minimum':1,'observé':0,'statut':'REVUE_HUMAINE_REQUISE'}])
    save_tables(folder,monitoring=pd.DataFrame(monitoring),unique_observed_payments=first)
    # Inventorier les registres externes existants sans convertir leurs replays en preuves.
    files=list((root/'data'/'t15').rglob('*.csv'))
    inventory=pd.DataFrame([{'path':str(p.relative_to(root)),'bytes':p.stat().st_size,'sha256':digest(p)} for p in files])
    save_tables(folder,publication_controls=requirements,existing_register_inventory=inventory)
    report={'status':'PENDING_GENUINE_PROSPECTIVE_DATA','publication_authorized':False,
            'register_file':str((folder/'registers'/f"{report13['run_id']}.json").relative_to(root)),
            'register_fingerprint':register['fingerprint'],'mode':metadata['mode'],
            'n_registered_events':len(rows),'observations_file_present':obs_path.exists(),
            'n_matched_observed':metrics['n_observed'],'genuine_prospective_closures':n_closures,'genuine_unique_payments':n_paid,'genuine_clients':n_clients,
            'evaluation_date':evaluation_date,
            'next_steps':['Geler un snapshot réel et son heure avant chaque nouvelle clôture.',
                          'Enregistrer les prédictions avant émission/règlement, sans réécrire les originaux.',
                          'Fournir un rapprochement confirmé par identifiant stable dans observations.csv.',
                          'Comparer au minimum trois clôtures et mesurer les critères de publication.'],
            'limitations':['Le replay de septembre enregistré aujourd’hui ne constitue pas une validation prospective.',
                           'Les preuves externes ne sont pas auto-approuvées : contrôle humain du snapshot et des signatures requis.',
                           'Sans observations postérieures, ni dérive mesurée ni taux de réussite prospectif ne sont inventés.']}
    write_json(folder/'report.json',report)
    return requirements,matched,metrics,inventory,report
