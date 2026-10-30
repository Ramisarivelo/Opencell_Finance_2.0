"""Adapt frozen native estimators without fitting or silently replacing a method."""
from __future__ import annotations

from dataclasses import dataclass
import math

import pandas as pd
from opencell_payment.baselines import MedianBaselineModel, predict_median_delay
from opencell_payment.survival_models import CoxPHFit
from opencell_payment.rsf import RSFFit

from .artifacts import VerifiedEngine, ServingArtifactError
from .bundle import FrozenNativeBundle, FrozenClientSelector
from .contracts import validate_request, validate_exchange
from .feature_adapter import build_event_features, SAFE_MODEL_FEATURES


def check_bundle(manifest: dict, bundle: object) -> None:
    if type(bundle) is not FrozenNativeBundle:
        raise ServingArtifactError('UNSUPPORTED_BUNDLE_FORMAT')
    versions = (
        ('model_version', 'modelVersion'), ('rules_version', 'rulesVersion'),
        ('feature_version', 'featureVersion'), ('trained_through', 'trainedThrough'),
    )
    for attr, key in versions:
        if getattr(bundle, attr) != manifest[key]:
            raise ServingArtifactError('BUNDLE_VERSION_MISMATCH')
    if type(bundle.selector) is not FrozenClientSelector:
        raise ServingArtifactError('UNSUPPORTED_SELECTOR_FORMAT')
    bundle.selector.validate()
    declared = set()
    native_models = (
        (bundle.median, MedianBaselineModel, 'fitted_cutoff'),
        (bundle.cox, CoxPHFit, 'fit_cutoff'),
        (bundle.rsf, RSFFit, 'fit_cutoff'),
    )
    for model, expected, cutoff_attr in native_models:
        if model is None:
            continue
        if type(model) is not expected:
            raise ServingArtifactError('UNSUPPORTED_NATIVE_MODEL')
        cutoff = getattr(model, cutoff_attr)
        if (cutoff is None or pd.isna(cutoff)
                or pd.Timestamp(cutoff).date().isoformat() > manifest['trainedThrough']):
            raise ServingArtifactError('MODEL_TRAINING_CUTOFF_INVALID')
        if expected is not MedianBaselineModel:
            columns = set(model.design.feature_spec.required_columns)
            if not columns.issubset(SAFE_MODEL_FEATURES):
                raise ServingArtifactError('FORBIDDEN_MODEL_FEATURE')
            declared.update(columns)
    if declared != set(manifest['featureColumns']):
        raise ServingArtifactError('MODEL_FEATURE_MANIFEST_MISMATCH')


@dataclass(frozen=True)
class EventEstimate:
    date: str | None
    delay: float | None
    method: str | None
    status: str
    reasons: tuple[str, ...]
    history_count: int


def _estimate(row: pd.Series, engine: VerifiedEngine) -> EventEstimate:
    bundle, manifest = engine.bundle, engine.manifest
    count = int(row['client_n_prior_observed'])

    def missing(reason: str, status: str = 'UNAVAILABLE') -> EventEstimate:
        return EventEstimate(None, None, None, status, (reason,), count)

    selected = bundle.selector.method_for(str(row['client_id']))
    if selected is None:
        return missing('SELECTOR_NO_APPROVED_ROUTE', 'REVIEW')
    # AUTO is the approved route: client median at sufficient support, then
    # Cox, then RSF when those native artefacts are present; otherwise median
    # category/global fallback. The model does not fit or select on the test.
    if selected == 'AUTO':
        # T04 : cinq paiements qualifiés ou plus impose toujours la médiane.
        # Une évolution ne doit jamais détourner ce profil vers Cox/RSF.
        if count >= 5 and bundle.median is not None:
            selected = 'B3_CLIENT_MEDIAN'
        else:
            trend = row.get('client_prior_delay_trend')
            evolving = False
            try:
                # Le seuil zéro historique était trop sensible : T02 fixe 7 jours.
                evolving = pd.notna(trend) and math.isfinite(float(trend)) and abs(float(trend)) >= 7.0
            except (TypeError, ValueError):
                evolving = False
            if count < 5 and evolving and bundle.cox is not None:
                selected = 'COX_P50'
            elif count < 5 and evolving and bundle.rsf is not None:
                selected = 'RSF_P50'
            else:
                selected = 'B3_CLIENT_MEDIAN'
    frame = row.to_frame().T
    if selected == 'B3_CLIENT_MEDIAN':
        if bundle.median is None:
            return missing('MEDIAN_ARTIFACT_UNAVAILABLE')
        delays, levels = predict_median_delay(
            frame[['client_id', 'revenue_category']], bundle.median, selected,
        )
        delay, level = float(delays.iloc[0]), str(levels.iloc[0])
        count = int(bundle.median.client_counts.get(str(row['client_id']), 0))
        if level != 'CLIENT' and level not in manifest['allowedMedianFallbacks']:
            return missing('MEDIAN_FALLBACK_NOT_APPROVED', 'REVIEW')
        method = 'CLIENT_MEDIAN' if level == 'CLIENT' else 'APPROVED_FALLBACK'
        reason = 'FROZEN_CLIENT_MEDIAN' if level == 'CLIENT' else 'APPROVED_' + level + '_MEDIAN'
        # Preserve native baseline dating, including fractional-day medians.
        predicted = (
            pd.Timestamp(row['invoice_date']) + pd.to_timedelta(delay, unit='D')
            if math.isfinite(delay) else pd.NaT
        )
    else:
        model, prefix = ((bundle.cox, 'cox') if selected == 'COX_P50'
                         else (bundle.rsf, 'rsf'))
        if model is None:
            return missing('MODEL_ARTIFACT_UNAVAILABLE')
        if prefix == 'cox' and not model.converged:
            return missing('COX_NOT_CONVERGED')
        if prefix == 'rsf' and not model.trees:
            return missing('RSF_NO_TREES')
        columns = list(model.design.feature_spec.required_columns)
        # Estimator sees its frozen design only; no labels or scenario metadata.
        native = model.predict_quantiles(
            frame.loc[:, columns + ['invoice_date']], quantiles=(0.5,),
        ).iloc[0]
        if native[f'{prefix}_P50_status'] != 'ESTIMATED':
            return missing('P50_NOT_IDENTIFIABLE')
        delay = float(native[f'{prefix}_P50'])
        predicted = native[f'{prefix}_P50_date']
        method, reason = prefix.upper(), 'FROZEN_' + prefix.upper() + '_P50'
    if not math.isfinite(delay) or delay < 0 or pd.isna(predicted):
        return missing('INVALID_NATIVE_ESTIMATE')
    return EventEstimate(
        pd.Timestamp(predicted).date().isoformat(), delay, method,
        'ESTIMATED', (reason,), count,
    )

def _predict_verified(request: dict, engine: VerifiedEngine) -> dict:
    validate_request(request)
    check_bundle(engine.manifest, engine.bundle)
    for key in ('modelVersion', 'rulesVersion', 'featureVersion', 'contractVersion'):
        if request[key] != engine.manifest[key]:
            raise ServingArtifactError('REQUEST_ARTIFACT_VERSION_MISMATCH')
    if request['closingDate'] < engine.manifest['trainedThrough']:
        raise ServingArtifactError('MODEL_TRAINED_AFTER_CLOSING')
    policy = engine.manifest['featurePolicy']
    features = build_event_features(
        request, recent_window_days=policy['recentWindowDays'],
        late_threshold_days=policy['lateThresholdDays'],
    )
    # Compute once per event; scenarios only carry separate business amounts.
    estimates = {
        str(row['event_id']): _estimate(row, engine)
        for _, row in features.iterrows()
    }
    rows = []
    interval_by_event = {}
    for _, feature_row in features.iterrows():
        try:
            q25 = float(feature_row.get('client_prior_p25_delay', float('nan')))
            q75 = float(feature_row.get('client_prior_p75_delay', float('nan')))
        except (TypeError, ValueError):
            q25, q75 = float('nan'), float('nan')
        if math.isfinite(q25) and math.isfinite(q75):
            interval_by_event[str(feature_row['event_id'])] = (q25, q75)
    for event in sorted(request['forecastEvents'], key=lambda r: (r['eventId'], r['scenario'])):
        estimate = estimates[event['eventId']]
        rows.append({
            'runId': request['runId'], 'eventId': event['eventId'],
            'scenario': event['scenario'], 'clientId': event['clientId'],
            'invoiceId': event['invoiceId'],
            'sourceExpectedPaymentDate': event['sourceExpectedPaymentDate'],
            'predictedDatePaymentExpected': estimate.date,
            'predictedDelayDays': estimate.delay, 'method': estimate.method,
            'status': estimate.status, 'reasonCodes': list(estimate.reasons),
            'historyInvoiceCount': estimate.history_count,
            # Neither a model probability nor an interval is invented.
            'confidence': None, 'interval': None,
            'modelVersion': request['modelVersion'], 'rulesVersion': request['rulesVersion'],
        })
    context = ('contractVersion', 'runId', 'closingDate', 'modelVersion', 'rulesVersion', 'featureVersion')
    result = {key: request[key] for key in context}
    result.update(publicationAuthorized=False, rows=rows)
    return validate_exchange(request, result)


def predict_request(request: dict, engine: VerifiedEngine) -> dict:
    """Use only an engine returned by the pinned, parity-checked loader."""
    return _predict_verified(request, engine)


def assert_reference_parity(reference: dict, actual: dict) -> None:
    expected = validate_exchange(reference['request'], reference['response'])
    left = {(r['eventId'], r['scenario']): r for r in expected['rows']}
    right = {(r['eventId'], r['scenario']): r for r in actual['rows']}
    if left.keys() != right.keys():
        raise ServingArtifactError('REFERENCE_POPULATION_MISMATCH')
    for key in left:
        for name, value in left[key].items():
            if name == 'predictedDelayDays' and value is not None:
                other = right[key][name]
                if other is None or not math.isclose(value, other, rel_tol=0, abs_tol=1e-9):
                    raise ServingArtifactError('REFERENCE_NUMERIC_MISMATCH')
            elif right[key][name] != value:
                raise ServingArtifactError('REFERENCE_OUTPUT_MISMATCH')
