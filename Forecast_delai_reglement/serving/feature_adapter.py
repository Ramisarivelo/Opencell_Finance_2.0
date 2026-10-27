"""Build native features at closing, with no Forecast rows in real history."""
from __future__ import annotations

import json

import pandas as pd
from opencell_payment.features import (
    build_history_features, add_calendar_features,
    HISTORY_FEATURE_COLUMNS, CALENDAR_FEATURE_COLUMNS,
)

from .contracts import validate_request

BUILDER_VERSION = 'asof-closing-native-v1'
SAFE_MODEL_FEATURES = frozenset((
    *HISTORY_FEATURE_COLUMNS, *CALENDAR_FEATURE_COLUMNS, 'revenue_category', 'project',
))


def build_event_features(request: dict, *, recent_window_days: int,
                         late_threshold_days: int) -> pd.DataFrame:
    validate_request(request)
    if recent_window_days < 1 or late_threshold_days < 0:
        raise ValueError('FEATURE_POLICY_INVALID')
    cutoff = pd.Timestamp(request['closingDate'])
    # Contract validation guarantees identity equality within an event.
    events = {}
    for row in sorted(request['forecastEvents'], key=lambda r: (r['eventId'], r['scenario'])):
        events.setdefault(row['eventId'], row)
    columns = [
        'event_id', 'client_id', 'invoice_date', 'revenue_category', 'project',
        *HISTORY_FEATURE_COLUMNS, *CALENDAR_FEATURE_COLUMNS,
    ]
    if not events:
        return pd.DataFrame(columns=columns)
    invoices = []
    invoice_sources = {}
    for row in request['historicalInvoices']:
        previous = invoice_sources.setdefault(row['invoiceId'], row['source'])
        if previous != row['source']:
            # INT02 quarantines these too; never double-count ambiguous invoices.
            raise ValueError('HISTORY_CROSS_SOURCE_AMBIGUITY')
        invoices.append({
            'canonical_invoice_id': 'history:' + json.dumps([row['source'], row['invoiceId']]),
            'client_id': row['clientId'], 'revenue_category': row['revenueCategory'],
            'invoice_date': row['invoiceDate'], 'date_paid': row['datePaid'],
        })
    # Internal query markers are not business invoices or invented targets.
    # Their native feature cutoff is C; no marker can count another as history.
    for event, row in events.items():
        invoices.append({
            'canonical_invoice_id': 'query:' + event,
            'client_id': row['clientId'], 'revenue_category': row['revenueCategory'],
            'invoice_date': cutoff + pd.Timedelta(days=1), 'date_paid': None,
        })
    history = build_history_features(
        pd.DataFrame(invoices), recent_window_days=recent_window_days,
        late_threshold_days=late_threshold_days,
    ).set_index('canonical_invoice_id')
    records = []
    for event, row in events.items():
        values = history.loc['query:' + event]
        if values['feature_cutoff'] != cutoff:
            raise ValueError('FEATURE_CUTOFF_MISMATCH')
        records.append({
            'event_id': event, 'client_id': row['clientId'],
            'invoice_date': pd.Timestamp(row['invoiceDate']),
            'revenue_category': row['revenueCategory'], 'project': row['project'],
            **{column: values[column] for column in HISTORY_FEATURE_COLUMNS},
        })
    result = add_calendar_features(pd.DataFrame(records))
    if not set(result.columns).issubset(SAFE_MODEL_FEATURES | {'event_id', 'client_id', 'invoice_date'}):
        raise ValueError('UNAPPROVED_FEATURE_COLUMN')
    return result.loc[:, columns]
