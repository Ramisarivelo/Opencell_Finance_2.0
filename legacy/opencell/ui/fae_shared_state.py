"""État unique de la grille FAE, indépendant du mode d'alimentation."""
import hashlib
import streamlit as st
from opencell.cutoff.schema import empty_fae_frame


def next_fae_closing(closing_date):
    from datetime import timedelta
    from opencell.integrations.pennylane.fae_closing import closing_month_end
    return closing_month_end(closing_month_end(closing_date) + timedelta(days=1))


def load_future_draft(source, target_date, frame, journal, context):
    """Copie explicite ; les dates de prestation restent celles de la source."""
    from copy import deepcopy
    from datetime import date
    if source.status != 'available' or not source.history_complete or frame.empty:
        return False
    if date.fromisoformat(source.closing_date) >= target_date:
        raise ValueError('La FAE source doit précéder le mois à créer.')
    target = deepcopy(source)
    target.closing_date = target_date.isoformat()
    if not load_extracted_rows(target, frame, journal, context + '|future|' + source.closing_date):
        return False
    st.session_state['cutoff_fae_ledger_origin'].update(source_date=source.closing_date, future_draft=True)
    st.session_state.pop('pennylane_publish_confirm_FAE', None)
    return True

FIELDS = ('cutoff_fae_rows', 'cutoff_fae_custom_columns', 'cutoff_fae_custom_column_types',
          'cutoff_fae_ledger_origin', 'cutoff_fae_loaded_snapshot')


def activate_month(closing_date):
    month = closing_date.isoformat()
    previous = st.session_state.get('fae_shared_month')
    if previous == month:
        return
    stored = st.session_state.setdefault('fae_shared_months', {})
    if previous is not None:
        from copy import deepcopy
        stored[previous] = {k: deepcopy(st.session_state[k]) for k in FIELDS if k in st.session_state}
        for key in FIELDS:
            st.session_state.pop(key, None)
        st.session_state.update(stored.get(month, {}))
        st.session_state.setdefault('cutoff_fae_rows', empty_fae_frame())
    st.session_state['fae_shared_month'] = month
    invalidate()


def invalidate():
    st.session_state['cutoff_fae_editor_version'] = st.session_state.get('cutoff_fae_editor_version', 0) + 1
    st.session_state['cutoff_fae_validated'] = False
    st.session_state['cutoff_fae_export_allowed'] = False
    st.session_state['cutoff_fae_journal'] = None
    st.session_state['cutoff_fae_preview'] = None


def load_extracted_rows(result, frame, journal, context):
    if result.status != 'available' or not result.history_complete:
        return False
    token = hashlib.sha256(f'{context}|{result.company_id}|{result.closing_date}|{result.extracted_at_utc}'.encode()).hexdigest()
    if st.session_state.get('cutoff_fae_loaded_snapshot') == token:
        return False  # Un changement de mode ne réinjecte pas la source par-dessus les éditions.
    from opencell.cutoff.schema import FAE_COLUMNS
    st.session_state['cutoff_fae_rows'] = frame.reindex(columns=FAE_COLUMNS).astype(object).copy(deep=True)
    st.session_state['cutoff_fae_custom_columns'] = []
    st.session_state['cutoff_fae_custom_column_types'] = {}
    st.session_state['cutoff_fae_loaded_snapshot'] = token
    st.session_state['cutoff_fae_ledger_origin'] = {
        'company_id': result.company_id, 'closing_date': result.closing_date,
        'source_rows': frame.copy(deep=True), 'journal': journal.copy(deep=True)}
    st.session_state['cutoff_fae_draft_loaded_month'] = result.closing_date[:7]
    invalidate()
    return True
