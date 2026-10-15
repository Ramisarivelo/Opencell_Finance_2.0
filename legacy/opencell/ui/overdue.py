"""Interface unique d'extraction, édition et export du recouvrement."""
from datetime import date
from hashlib import sha256
from pathlib import Path
import pandas as pd
import streamlit as st
from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient
from opencell.integrations.overdue_history import OverdueHistory, history_path
from opencell.integrations.overdue_reconciliation import reconcile
from opencell.integrations.overdue_worklist import ID, VIEWS, worklist, visible_ids, propose, merge_manual
from opencell.integrations.pennylane.overdue import (
    EXPECTED, extract_overdue, expected_date, validate_edits, excel_export)

def render():
    st.title('Factures en retard')
    today = date.today()
    st.caption(f'État au {today:%d/%m/%Y} : échéance strictement antérieure à aujourd’hui.')
    st.info('Extraction de toutes les factures actuellement non soldées et échues, '
            'sans limite d’année d’émission. Les factures échues aujourd’hui ne sont pas encore en retard.')
    try:
        settings = load_settings(env_file=Path(__file__).resolve().parents[2] / '.env')
        context = (settings.base_url, settings.company_id, "current-overdue", today.isoformat())
    except Exception as exc:
        st.error(f'Configuration Pennylane : {exc}'); return
    render_date_history(settings.company_id)
    st.subheader('Pennylane — extraction lecture seule')
    if st.button('Extraire depuis Pennylane', key='overdue_extract'):
        try:
            settings.validate()
            progress = st.progress(0.0, text='Lecture des factures…')
            result = extract_overdue(PennylaneClient(settings), today=today,
                progress=lambda n, total: progress.progress(n/max(total, 1), text=f'Factures analysées : {n}/{total}'))
            progress.empty()
            corrections = []
            if history_path().exists():
                with OverdueHistory(history_path()) as repository:
                    corrections = repository.corrections(result['company_id'])
            restored, reconciliation, revisions = reconcile(result, corrections)
            result['reconciliation'] = reconciliation
            st.session_state['overdue_snapshot'] = (context, result)
            st.session_state['overdue_frame'] = restored.copy()
            st.session_state['overdue_save_baseline'] = restored.copy()
            st.session_state['overdue_history_revisions'] = revisions
            st.session_state['overdue_origins'] = {}
            st.session_state['overdue_version'] = st.session_state.get('overdue_version', 0)+1
        except Exception as exc:
            st.error(f'Extraction non aboutie : {exc}. Aucun résultat partiel chargé.')
    cached = st.session_state.get('overdue_snapshot')
    if not cached or cached[0] != context:
        st.info('Lancez une extraction pour obtenir les factures actuellement en retard.'); return
    snapshot = cached[1]
    st.caption(f"Société : {snapshot['company_name']} · Lecture UTC : {snapshot['read_at']}")
    with st.expander(f"Anomalies de lecture ({len(snapshot['audit'])})"):
        st.dataframe(snapshot['audit'], hide_index=True)
    with st.expander('Rapport de rapprochement avec les dates enregistrées', expanded=False):
        report = snapshot.get('reconciliation', pd.DataFrame())
        if not report.empty:
            st.dataframe(report['Statut'].value_counts().rename('Factures'), use_container_width=True)
            st.dataframe(report, hide_index=True)
    frame = st.session_state['overdue_frame']
    if frame.empty:
        st.info('Aucune facture exploitable actuellement impayée et échue dans ce périmètre.'); return
    st.write(f"{frame['Pennylane Invoice ID'].nunique()} factures · {len(frame)} lignes")
    st.subheader('Dates de paiement attendues à saisir')
    st.caption('Prévision locale : Due date + délai choisi, sans minimum à la fin du mois actuel. '
               'La date attendue est modifiable ; elle doit être identique sur toutes les lignes d’une facture.')
    st.markdown('''<style>
    .st-key-overdue_formula_controls [data-testid="stHorizontalBlock"] {
        column-gap: 16px !important;
    }
    </style>''', unsafe_allow_html=True)
    with st.container(key='overdue_formula_controls'):
        delay_col, apply_col = st.columns([1, 2], gap='small', vertical_alignment='bottom')
    choice = delay_col.selectbox('Délai depuis l’échéance', ['30 jours', '60 jours', '90 jours', 'Personnalisé'],
                                index=1, key='overdue_delay_choice')
    if choice == 'Personnalisé':
        days = int(st.number_input('Nombre de jours', min_value=0, value=120,
                                           step=1, key='overdue_delay_custom'))
    else:
        days = int(choice.split()[0])
    revisions = st.session_state.get('overdue_history_revisions', {})
    origins = st.session_state.setdefault('overdue_origins', {})
    queue = worklist(frame, revisions, report, today)
    counts = {view: len(visible_ids(queue, view)) for view in VIEWS}
    st.caption(' · '.join(f'{view} : {count}' for view, count in counts.items()))
    if st.session_state.get('overdue_work_view') not in VIEWS:
        st.session_state['overdue_work_view'] = VIEWS[0]
    view = st.radio('File de travail', VIEWS, horizontal=True, key='overdue_work_view')
    selected_ids = visible_ids(queue, view)
    st.caption('Les filtres concernent uniquement la grille. Enregistrement et exports portent sur toutes les factures. '
               'Les dates déjà enregistrées ou saisies manuellement sont protégées du recalcul courant.')
    eligible = {str(i) for i in frame[ID] if str(i) not in revisions
                and origins.get(str(i), ('', None))[0] != 'manual'}
    if apply_col.button('Appliquer aux nouvelles / non traitées', key='overdue_formula',
                        disabled=not eligible, width='stretch'):
        try:
            proposed, _ = propose(frame, eligible, days)
        except ValueError as exc:
            st.error(str(exc))
        else:
            frame = proposed
            snapshot['formula_days'] = days
            snapshot['formula_today'] = today.isoformat()
            origins.update({i: ('rule', days) for i in eligible})
            st.session_state['overdue_frame'] = frame
            st.session_state['overdue_version'] += 1
            st.rerun()
    # Remplacement volontaire : aperçu lié aux valeurs courantes, puis confirmation.
    with st.expander('Réviser volontairement des dates existantes'):
        choices = list(frame[ID].astype(str).unique())
        labels = frame.drop_duplicates(ID).set_index(ID)['Invoice ID'].to_dict()
        targets = st.multiselect('Factures à réviser', choices,
            format_func=lambda i: f'{labels.get(i, i)} (ID {i})', key='overdue_revision_targets')
        try:
            proposed, preview = propose(frame, set(targets), days)
        except ValueError as exc:
            st.error(str(exc))
            preview = pd.DataFrame()
        if targets and not preview.empty:
            st.dataframe(preview, hide_index=True)
            token = sha256(preview.to_json(date_format='iso').encode()).hexdigest()[:16]
            confirmed = st.checkbox('Confirmer le remplacement des dates affichées', key=f'overdue_confirm_{token}')
            if st.button('Appliquer cette révision', key='overdue_revision_apply', disabled=not confirmed):
                st.session_state['overdue_frame'] = proposed
                snapshot['formula_days'] = days
                snapshot['formula_today'] = today.isoformat()
                origins.update({i: ('rule', days) for i in targets})
                st.session_state['overdue_version'] += 1
                st.rerun()
        st.caption('Cette action reste locale jusqu’à Enregistrer les modifications. Aucun report automatique des prévisions dépassées.')
    displayed = frame[frame[ID].astype(str).isin(selected_ids)].copy()
    st.dataframe(queue[queue[ID].astype(str).isin(selected_ids)], hide_index=True)
    if displayed.empty:
        st.info('Aucune facture dans cette vue. Choisissez Toutes pour consulter la grille complète.')
    else:
        editor_key = f"overdue_editor_{st.session_state['overdue_version']}_{view}"
        st.data_editor(displayed, hide_index=True, num_rows='fixed',
            disabled=[c for c in frame.columns if c != EXPECTED],
            column_config={EXPECTED: st.column_config.DateColumn(EXPECTED, format='DD/MM/YYYY', required=True)},
            key=editor_key, use_container_width=True, on_change=commit_manual_dates,
            args=(editor_key, displayed))
    try:
        validated = validate_edits(snapshot['rows'], frame)
    except ValueError as exc:
        st.error(str(exc)); return
    baseline = st.session_state['overdue_save_baseline'].drop_duplicates(ID).set_index(ID)[EXPECTED]
    changes = validated.drop_duplicates(ID)[[ID, 'Invoice ID', EXPECTED]].copy()
    changes['Ancienne date'] = changes[ID].map(baseline)
    changes = changes[changes[EXPECTED] != changes['Ancienne date']].rename(columns={EXPECTED: 'Nouvelle date'})
    changes['Motif de révision'] = changes[ID].map(lambda i:
        f"Échéance + {origins[str(i)][1]} jours" if origins.get(str(i), ('manual', None))[0] == 'rule'
        else 'Saisie manuelle')
    if not changes.empty:
        st.write('Modifications en attente d’enregistrement')
        st.dataframe(changes, hide_index=True)
    first_count = validated.loc[~validated[ID].astype(str).isin(revisions), ID].nunique()
    if first_count:
        st.caption(f'{first_count} facture(s) à enregistrer pour la première fois, même si la date par défaut reste inchangée.')
    st.caption('Enregistrer valide les premières dates et conserve les changements dans l’historique local. '
               'Les dates déjà enregistrées sont restaurées automatiquement à chaque extraction.')
    if st.button('Enregistrer les modifications', key='overdue_save_dates', type='primary'):
        try:
            save_origins = dict(origins)
            for invoice, group in validated.groupby(ID):
                key = str(invoice)
                if key not in revisions and key not in save_origins:
                    source_dates = snapshot['rows'].loc[snapshot['rows'][ID].astype(str) == key, EXPECTED]
                    save_origins[key] = ('rule', 60) if group.iloc[0][EXPECTED] == source_dates.iloc[0] else ('manual', None)
            with OverdueHistory(history_path()) as repository:
                outcome = repository.save(snapshot['rows'], validated, snapshot,
                    baseline=st.session_state.get('overdue_save_baseline', snapshot['rows']),
                    expected_revisions=st.session_state.get('overdue_history_revisions', {}), origins=save_origins,
                    confirm_unregistered=True)
            st.session_state['overdue_save_baseline'] = validated.copy()
            st.session_state['overdue_origins'] = {}
            st.session_state.setdefault('overdue_history_revisions', {}).update(outcome['revisions'])
            st.session_state['overdue_saved_message'] = (f"{outcome['saved']} facture(s) enregistrée(s)."
                if outcome['saved'] else 'Les dates sont déjà enregistrées. Aucun doublon créé.')
            st.rerun()
        except Exception as exc:
            st.error(f'Enregistrement impossible : {exc}')
    if st.session_state.get('overdue_saved_message'):
        st.success(st.session_state.pop('overdue_saved_message'))
    # Les exports utilisent la grille complète, même lorsqu'une vue est filtrée.
    with st.expander('Retards par client', expanded=False):
        st.dataframe(snapshot['balances'].groupby(['Billable customer', 'Currency'], as_index=False)
            ['Remaining Amount with VAT'].sum(), hide_index=True)
        st.dataframe(validated.drop_duplicates('Pennylane Invoice ID').groupby('Aging bucket', sort=False)
            .size().rename('Nombre de factures'), use_container_width=True)
    st.subheader('Téléchargements')
    st.download_button('Télécharger les dates modifiées (Excel)', excel_export(validated, snapshot),
        file_name=f'Overdue_invoices_{today:%Y%m%d}.xlsx',
        mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    render_powerbi_loading(validated, snapshot)


def commit_manual_dates(editor_key, displayed):
    # Une saisie s'applique à la facture entière, même depuis une grille filtrée.
    edits = st.session_state.get(editor_key, {}).get('edited_rows', {})
    updated, changed = merge_manual(st.session_state['overdue_frame'], displayed, edits)
    st.session_state['overdue_frame'] = updated
    st.session_state.setdefault('overdue_origins', {}).update({i: ('manual', None) for i in changed})
    st.session_state['overdue_version'] += 1


def render_date_history(company_id):
    if st.session_state.get('overdue_deleted_message'):
        st.success(st.session_state.pop('overdue_deleted_message'))
    with st.expander('Historique des dates de paiement attendues', expanded=False):
        path = history_path()
        if not path.exists():
            st.info('Aucune modification enregistrée.')
            return
        try:
            with OverdueHistory(path) as repository:
                records = repository.history(company_id)
            if not records:
                st.info('Aucune modification enregistrée pour cette société.')
                return
            # Afficher l'état courant uniquement ; le journal technique reste conservé.
            frame = pd.DataFrame(records).drop_duplicates('invoice_id', keep='first')
            frame['actor'] = frame['actor'].fillna('Non identifié')
            frame['origin'] = frame['origin'].map({'manual': 'Saisie manuelle', 'rule': 'Règle'})
            visible = frame[['invoice_number','previous_date','new_date','origin','rule_days','changed_at','actor']].rename(columns={
                'invoice_number':'Facture','previous_date':'Ancienne date','new_date':'Nouvelle date',
                'origin':'Origine','rule_days':'Délai (jours)','changed_at':'Enregistré le (UTC)','actor':'Utilisateur'})
            invoice = st.selectbox('Filtrer l’historique par facture', ['Toutes', *sorted(visible['Facture'].unique())],
                                   key='overdue_history_filter')
            if invoice != 'Toutes': visible = visible[visible['Facture']==invoice]
            st.dataframe(visible, hide_index=True)
            st.caption('Une seule ligne par facture : dernière date enregistrée. Les anciennes révisions restent dans le journal technique. '
                       'Une copie de secours de la base est créée avant chaque lot de modifications.')
            with st.expander('Supprimer des historiques'):
                labels = frame.set_index('invoice_id')['invoice_number'].to_dict()
                targets = st.multiselect('Factures dont l’historique doit être supprimé', list(labels),
                    format_func=lambda i: f'{labels[i]} (ID {i})', key=f'overdue_delete_targets_{company_id}')
                st.caption('Efface la date mémorisée et toutes ses révisions locales. Les factures sélectionnées '
                           'reviennent à la date par défaut et au statut À traiter. Leurs saisies non enregistrées '
                           'sont aussi réinitialisées. Aucun effacement dans Pennylane ni dans la source Power BI. '
                           'Une copie de secours locale est conservée.')
                versions = frame.set_index('invoice_id')['revision'].to_dict()
                selected = {i: int(versions[i]) for i in targets}
                token = sha256(str((str(company_id), sorted(selected.items()))).encode()).hexdigest()[:16]
                confirmed = st.checkbox('Confirmer la suppression des historiques sélectionnés',
                    key=f'overdue_delete_confirm_{token}', disabled=not targets)
                if st.button('Supprimer les historiques sélectionnés', key='overdue_delete_history',
                             disabled=not targets or not confirmed):
                    with OverdueHistory(path) as repository:
                        count = repository.delete(company_id, selected)
                    reset_deleted_dates(company_id, set(targets))
                    st.session_state['overdue_deleted_message'] = f'{count} historique(s) supprimé(s).'
                    st.rerun()
        except Exception as exc:
            st.error(f'Historique local indisponible : {exc}')


def reset_deleted_dates(company_id, targets):
    cached = st.session_state.get('overdue_snapshot')
    if not cached or str(cached[1]['company_id']) != str(company_id):
        return
    snapshot = cached[1]
    for name in ('overdue_frame', 'overdue_save_baseline'):
        frame = st.session_state[name].copy()
        mask = frame[ID].astype(str).isin(targets)
        frame.loc[mask, EXPECTED] = snapshot['rows'].loc[mask, EXPECTED]
        st.session_state[name] = frame
    for name in ('overdue_history_revisions', 'overdue_origins'):
        for invoice in targets:
            st.session_state.get(name, {}).pop(invoice, None)
    report = snapshot.get('reconciliation', pd.DataFrame()).copy()
    if not report.empty:
        report = report[~report[ID].astype(str).isin(targets)]
        snapshot['reconciliation'] = report
    st.session_state['overdue_version'] += 1


def render_local_powerbi_loading(validated, snapshot):
    from opencell.integrations.overdue_powerbi import source_path, publish_source
    st.subheader('Charger dans Power BI')
    path = source_path(snapshot['company_id'])
    st.caption('Le bouton met à jour un fichier source dédié aux dates corrigées. '
               'Power BI doit être relié à ce fichier, puis actualisé. Aucun envoi à Pennylane.')
    st.code(str(path), language=None)
    with st.expander('Raccordement de Overdue_invoices_XLS'):
        st.markdown('Dans Power Query, reliez la requête **Overdue_invoices_XLS** à la table Excel '
                    'du même nom dans ce fichier. Vérifiez la jointure sur les identifiants facture/ligne. '
                    'Ne supprimez les anciennes colonnes de date qu’après avoir construit la date finale.')
        st.caption('Power BI Desktop : Actualiser. Power BI Service : configurer une source accessible '
                   'et, pour ce fichier local, une passerelle avant l’actualisation du modèle.')
    if st.button('Charger dans Power BI', key='overdue_powerbi_load', type='primary'):
        try:
            result = publish_source(snapshot['rows'], validated, snapshot, path)
            st.success(f"Source Power BI : {result['added_rows']} lignes ajoutées, {result['updated_rows']} mises à jour, "
                       f"{result['unchanged_rows']} inchangées ; "
                       f"{result['rows']} lignes conservées au total.")
            st.info('Le rapport Power BI n’est pas encore actualisé. Actualisez-le après avoir relié sa requête à ce fichier.')
        except (ValueError, OSError, KeyError) as exc:
            st.error(f'Chargement de la source Power BI impossible : {exc}')


def render_powerbi_loading(validated, snapshot):
    import json
    from opencell.integrations.overdue_cloud import (
        CloudClient, configuration, prepare, publish, check_publication, state_path, fingerprint)
    st.subheader('Charger dans Power BI Service')
    st.caption('Compare la grille avec Revenue.xlsx / overdue_invoices sur SharePoint, puis actualise Power BI. '
               'Aucune modification dans Pennylane. Les conflits de données bloquent le lot.')
    config = None
    try:
        config = configuration()
    except (ValueError, KeyError) as exc:
        st.warning(str(exc))
    if st.button('Charger dans Power BI', key='overdue_powerbi_load', type='primary', disabled=config is None):
        st.session_state.pop('overdue_cloud_plan', None)
        try:
            with st.spinner('Lecture SharePoint et comparaison…'):
                st.session_state['overdue_cloud_plan'] = prepare(CloudClient(config), snapshot['rows'], validated, snapshot)
        except Exception as exc:
            st.error(f'Préparation impossible : {exc}')
    plan = st.session_state.get('overdue_cloud_plan')
    if plan and config:
        valid = (plan['fingerprint'] == fingerprint(validated) and plan['company'] == str(snapshot['company_id'])
                 and plan['workspace'] == config['POWERBI_WORKSPACE_ID'] and plan['dataset'] == config['POWERBI_DATASET_ID'])
        if not valid:
            st.info('La grille ou la configuration a changé. Relancez la comparaison.')
        else:
            st.caption('Destination : ' + plan['url'])
            counts = plan['counts']
            st.write(f"{counts['added_rows']} ajouts · {counts['updated_rows']} mises à jour · {counts['unchanged_rows']} inchangées")
            if plan['preview']: st.dataframe(pd.DataFrame(plan['preview']), hide_index=True)
            token = sha256((plan['etag'] + plan['fingerprint']).encode()).hexdigest()[:16]
            confirmed = st.checkbox('Confirmer cette publication sur SharePoint et l’actualisation Power BI', key='overdue_cloud_confirm_'+token)
            if st.button('Publier et actualiser Power BI', key='overdue_cloud_publish', disabled=not confirmed):
                try:
                    with st.spinner('Publication et demande d’actualisation…'):
                        outcome = publish(CloudClient(config), plan)
                    st.session_state.pop('overdue_cloud_plan', None)
                    if outcome['status'] == 'verified':
                        st.success('Aucune écriture nécessaire : les dates sont déjà présentes dans Power BI.')
                    else:
                        st.info('Source enregistrée. Actualisation demandée ; vérifiez son résultat ci-dessous.')
                except Exception as exc:
                    st.session_state.pop('overdue_cloud_plan', None)
                    st.error(f'Publication non confirmée : {exc}. Consultez l’état ci-dessous avant de relancer.')
    if config:
        path = state_path(config, snapshot['company_id'])
        if path.exists():
            try:
                state = json.loads(path.read_text(encoding='utf-8'))
                if st.button('Vérifier l’actualisation Power BI', key='overdue_cloud_check'):
                    with st.spinner('Vérification du traitement et des dates…'):
                        state = check_publication(CloudClient(config), snapshot['company_id'])
                labels = {'prepared':'Comparaison préparée', 'upload_started':'Transfert commencé : résultat à vérifier',
                    'source_saved':'Source enregistrée ; actualisation non confirmée', 'refresh_pending':'Actualisation en cours ou statut non disponible',
                    'refresh_failed':'Échec de l’actualisation Power BI', 'verified':'Actualisation terminée et dates vérifiées dans Power BI'}
                text = labels.get(state['status'], state['status'])
                (st.success if state['status']=='verified' else st.info)(text)
                st.caption('Après une erreur, refaire la comparaison relit la source actuelle et évite les doublons. '
                           'Ne pas relancer une actualisation encore en cours.')
            except Exception as exc:
                st.error(f'Vérification non aboutie : {exc}')
