"""Grille de travail depuis les lignes extraites et restitution du journal source."""
import hashlib
import json
from decimal import Decimal, InvalidOperation

import pandas as pd
import streamlit as st


def check_extracted_entries(frame, source_frame):
    errors = []
    if frame.empty:
        errors.append('Aucune ligne à valider.')
    for index, row in frame.iterrows():
        account = str(row.get('N° compte') or '')
        if account not in {'706', '44587'}:
            errors.append(f'Ligne {index + 1} : compte attendu 706 ou 44587.')
        field = 'Montant HT' if account == '706' else 'TVA'
        try:
            amount = Decimal(str(row.get(field)))
            if not amount.is_finite():
                raise ValueError()
        except (InvalidOperation, ValueError):
            errors.append(f'Ligne {index + 1} : {field} absent ou invalide.')
        if not row.get('Libellé facture'):
            errors.append(f'Ligne {index + 1} : libellé absent.')
    # Une grille modifiée ne doit pas produire un journal prétendument extrait.
    same = frame.fillna('').astype(str).reset_index(drop=True).equals(
        source_frame.fillna('').astype(str).reset_index(drop=True))
    if not same:
        errors.append('La grille a été modifiée. La génération d’une nouvelle écriture nécessite '
                      'un rapprochement et le mapping complet des contreparties ; elle reste bloquée.')
    return errors


def render_extracted_entries(result, source_frame, journal_frame, context):
    st.subheader('Écritures FAE', anchor=False)
    if result.status != 'available' or not result.history_complete:
        st.info('Aucune ligne complète disponible pour alimenter les écritures de cette clôture.')
        st.dataframe(source_frame, hide_index=True, width='stretch')
        left, right = st.columns(2)
        left.button('Valider les écritures', disabled=True, key='fae_entries_validate_empty')
        right.button('Générer l’écriture comptable', disabled=True, key='fae_entries_generate_empty')
        return
    digest = hashlib.sha256(json.dumps([context, result.company_id, result.closing_date,
        result.extracted_at_utc, source_frame.fillna('').to_dict('records')], sort_keys=True).encode()).hexdigest()
    key = f'fae_entries_{digest}'
    base = source_frame.astype('string')
    st.caption(f'{len(base)} ligne(s) chargée(s) depuis Pennylane — clôture {result.closing_date}. '
               'Les modifications restent locales ; la photographie extraite est conservée.')
    edited = st.data_editor(base, num_rows='dynamic', hide_index=True, width='stretch', key=key)
    edited = edited.astype(object).where(edited.notna(), None)
    fingerprint = hashlib.sha256(edited.to_json().encode()).hexdigest()
    validation_key = key + '_validated'
    preview_key = key + '_preview'
    if st.session_state.get(validation_key) != fingerprint:
        st.session_state.pop(validation_key, None)
        st.session_state.pop(preview_key, None)
    left, right = st.columns(2)
    if left.button('Valider les écritures', key=key + '_validate'):
        errors = check_extracted_entries(edited, source_frame)
        if errors:
            for error in errors:
                st.error(error)
        else:
            st.session_state[validation_key] = fingerprint
            st.success('Lignes vérifiées pour restituer le journal source. Ce contrôle ne valide pas une nouvelle écriture.')
    validated = st.session_state.get(validation_key) == fingerprint
    if right.button('Générer l’écriture comptable', key=key + '_generate', disabled=not validated):
        # Recontrôle au clic : aucune génération depuis une validation périmée.
        errors = check_extracted_entries(edited, source_frame)
        if not errors:
            st.session_state[preview_key] = fingerprint
    st.caption('Pour des lignes déjà comptabilisées, Générer affiche leur journal source. '
               'Il ne recrée aucune écriture et n’invente pas de contrepartie. '
               'La génération d’une nouvelle écriture depuis des lignes modifiées reste soumise aux contrôles du brouillon.')
    if st.session_state.get(preview_key) == fingerprint:
        st.subheader('Écriture comptable — restitution des lignes extraites', anchor=False)
        st.warning('Extrait de journal déjà présent dans Pennylane, pas une nouvelle écriture à importer. '
                   'Les seuls comptes 706/44587 ne constituent pas un journal complet équilibré.')
        st.dataframe(journal_frame, hide_index=True, width='stretch')
