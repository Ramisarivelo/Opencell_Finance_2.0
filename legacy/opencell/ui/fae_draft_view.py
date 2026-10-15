"""Édition en session du brouillon repris ; aucun export comptable ni publication."""
from dataclasses import asdict
import json
import pandas as pd
import streamlit as st

from opencell.integrations.pennylane.fae_draft_validation import validate_draft, export_work_package, draft_fingerprint
from opencell.integrations.pennylane.fae_draft import create_fae_draft, update_fae_draft


def render_fae_draft(history, selection, context, columns):
    drafts = st.session_state.setdefault('fae_local_drafts', {})
    key = (context, selection.company_id, selection.closing_date)
    draft = drafts.get(key)
    possible = (selection.status in {'not_yet_available', 'no_lines_for_month'}
                and selection.latest_on_or_before_closing is not None)
    if draft is None and possible:
        st.caption(f"Base disponible selon les critères : {selection.latest_on_or_before_closing}. "
                   "Les réserves métier de cette source seront conservées.")
        if st.button('Utiliser la dernière FAE disponible comme base', key='fae_create_draft'):
            draft = create_fae_draft(history, selection.closing_date)
            drafts[key] = draft
    if draft is None:
        return
    st.subheader(f'Brouillon repris de {draft.source_date} pour {draft.target_date}', anchor=False)
    st.warning('Brouillon local non validé : ce n’est pas une extraction Pennylane de la clôture cible. '
               'Aucune écriture ne sera créée depuis cet écran.')
    st.caption('Conservé dans cette session uniquement. Téléchargez la sauvegarde JSON pour en garder une copie. '
               'La date de travail est la clôture cible ; les dates et identifiants sources restent dans la photographie.')
    if selection.status == 'available':
        st.error('Des lignes existent maintenant à la clôture cible. Ce brouillon doit être rapproché avant toute utilisation.')
    if selection.status == 'technical_error':
        st.error('Disponibilité non vérifiée : aucune reprise ni validation autorisée.')
    if draft.warnings:
        with st.expander('Réserves conservées de la source', expanded=False):
            st.json(draft.warnings, expanded=False)
    with st.form(f'fae_draft_form_{draft.draft_id}'):
        frame = pd.DataFrame(draft.rows, columns=columns)
        # Tous les champs restent textuels, notamment Balance : pas de perte de précision.
        frame = frame.astype('string')
        edited = st.data_editor(frame, num_rows='dynamic', hide_index=True, width='stretch',
                                disabled=['Date'], key=f'fae_draft_editor_{draft.draft_id}',
                                column_config={'Date': st.column_config.TextColumn(default=draft.target_date),
                                    'Invoice label': 'Libellé facture', 'Plan Item Number': 'N° compte',
                                    'Category: Destination P&L': 'Code analytique', 'Balance': 'Solde source (Balance)'})
        save = st.form_submit_button('Enregistrer les modifications du brouillon')
    if save:
        records = edited.astype(object).where(edited.notna(), None).to_dict('records')
        for row in records:
            row['Date'] = draft.target_date  # Les lignes ajoutées appartiennent à la cible.
        draft = update_fae_draft(draft, records)
        drafts[key] = draft
        st.success('Modifications conservées localement. Une validation comptable reste nécessaire.')
    st.caption(f'Révision {draft.revision} · Non validé · {len(draft.rows)} ligne(s)')
    with st.expander('Photographie source et traçabilité du brouillon', expanded=False):
        st.json(json.loads(draft.source_snapshot_json), expanded=False)
        st.caption(f'Empreinte source : {draft.source_hash}')
    st.download_button('Sauvegarder le brouillon local (JSON)',
                       json.dumps(asdict(draft), ensure_ascii=False, indent=2),
                       file_name=f'fae_brouillon_{draft.target_date}.json', mime='application/json',
                       key=f'fae_download_draft_{draft.draft_id}')

    st.markdown('**Contrôle avant export**')
    st.caption('Enregistrez vos modifications avant de lancer le contrôle. '
               'Le contrôle utilise la dernière lecture affichée ; actualisez Pennylane avant un export de travail.')
    validation_key = f'fae_draft_validation_{draft.draft_id}'
    if st.button('Contrôler le brouillon', key=f'fae_check_{draft.draft_id}'):
        st.session_state[validation_key] = validate_draft(draft, history)
    validation = st.session_state.get(validation_key)
    if validation is not None:
        if validation['draft_fingerprint'] != draft_fingerprint(draft):
            st.warning('Brouillon modifié : relancez le contrôle. Aucun export de travail disponible.')
        else:
            # Recontrôle si une actualisation révèle de nouvelles lignes à la cible.
            validation = validate_draft(draft, history)
            st.session_state[validation_key] = validation
            for error in validation['errors']:
                st.error(f"Ligne {error['line'] or '—'} : {error['message']}")
            for warning in validation['warnings']:
                st.warning(f"Ligne {warning['line'] or '—'} : {warning['message']}")
            st.caption('Soldes signés séparés par compte (pas un total HT ni un journal équilibré) : '
                       + str(validation['signed_totals_by_account']))
            if not validation['totals_complete']:
                st.warning('Totaux partiels : certains montants ou comptes sont invalides.')
            st.error('Export comptable bloqué : mapping du journal complet et convention Balance à démontrer.')
            with st.expander('Blocages du journal et rapport de contrôle', expanded=False):
                st.json(validation, expanded=False)
            if validation['work_export_allowed']:
                st.info('Structure du fichier de travail contrôlée. La validation comptable reste non acquise.')
                st.download_button('Exporter le dossier de travail contrôlé (JSON, non comptable)',
                    export_work_package(draft, history, validation),
                    file_name=f'fae_travail_non_comptable_{draft.target_date}.json', mime='application/json',
                    key=f'fae_work_export_{draft.draft_id}')
