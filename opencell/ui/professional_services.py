"""Espace PS : version de travail en mémoire et brouillons explicites."""
from datetime import date
from decimal import Decimal
from hashlib import sha256

import pandas as pd
import streamlit as st

from ..billing.mrr_input import ProfessionalServiceRow, SQLiteMRRRepository, import_professional_services
from ..billing.mrr_input.schema import normalize_period
from .mrr_form_controls import project_code, multi, single, suggested_text, reset_scope, validate_identity, live_text, field_errors
from ..billing.mrr_input.consolidation import consolidate, export_services


def render_consolidation(mrr_rows):
    with st.expander('Revenus annuels consolidés — MRR + Professional Services', expanded=False):
        rows = normalize_rows(st.session_state.get('ps_rows', []))
        mapping = {}
        with st.expander('Correspondance des scénarios PS'):
            for source in sorted({r.scenario for r in rows}):
                if source in ('BC', 'SF'):
                    mapping[source] = source
                    continue
                existing = next((r.target_scenario for r in rows if r.scenario == source and r.target_scenario), None)
                choices = ['Conserver le scénario source', 'BC', 'SF']
                selected = st.selectbox(source, choices, index=choices.index(existing) if existing else 0,
                                         key='ps_mapping_'+source)
                mapping[source] = None if selected == choices[0] else selected
        st.session_state.ps_consolidation_mapping = mapping
        st.caption('Sommes des revenus mensuels prévus en euros HT. Les années partielles ne sont pas extrapolées. MRR décembre et ARR sont des indicateurs distincts.')
        try:
            report = consolidate(mrr_rows, rows, mapping)
            st.dataframe(report.annual, hide_index=True, width='stretch')
            st.dataframe(report.controls, hide_index=True, width='stretch')
            st.download_button('CSV — revenus annuels consolidés',
                report.annual.to_csv(index=False).encode('utf-8-sig'), 'revenus_annuels_consolides.csv', key='ps_annual_csv')
        except ValueError as exc:
            st.error(str(exc))


def normalize_rows(rows):
    result = [(r if isinstance(r, ProfessionalServiceRow) else ProfessionalServiceRow(**r)).normalized() for r in rows]
    if len({r.key for r in result}) != len(result):
        raise ValueError('Une observation existe déjà pour ce scénario, client, projet, produit et mois.')
    return result


def simulate(rows, action, proposed=(), selected=None):
    """Simulation sans écriture en base ; les collisions ne sont jamais écrasées."""
    current = normalize_rows(rows)
    if action in ('Modifier', 'Supprimer'):
        if selected not in {r.key for r in current}:
            raise ValueError('Observation à modifier/supprimer introuvable.')
        current = [r for r in current if r.key != selected]
    elif action != 'Ajouter':
        raise ValueError('Action PS inconnue.')
    return normalize_rows(current + ([] if action == 'Supprimer' else list(proposed)))


def month_range(start, end):
    start, end = normalize_period(start), normalize_period(end)
    if end < start:
        raise ValueError('La fin de période doit suivre le début.')
    result = []
    while start <= end:
        result.append(start)
        if len(result) > 120:
            raise ValueError('Période limitée à 120 mois par opération.')
        start = date(start.year + (start.month == 12), start.month % 12 + 1, 1)
    return result


def details(rows):
    return pd.DataFrame([{'Scénario': r.scenario, 'Client': r.client, 'Projet': r.project_code,
        'Produit': r.product, 'Mois': r.period, 'Montant HT (€)': float(r.amount_ht),
        'TVA (%)': None if r.vat_percent is None else float(r.vat_percent)} for r in normalize_rows(rows)])


def summary(rows, annual=False):
    totals = {}
    for r in normalize_rows(rows):
        key = (r.scenario, r.period.year if annual else r.period)
        totals[key] = totals.get(key, Decimal(0)) + r.amount_ht
    return pd.DataFrame([{'Scénario': k[0], 'Année' if annual else 'Mois': k[1],
                          'Montant HT (€)': float(v)} for k, v in sorted(totals.items())])


def render_month_detail(rows):
    """Consultation des prestations d'un mois, sans notion de mouvement MRR."""
    rows = normalize_rows(rows)
    if not rows:
        return
    scenario_col, month_col, detail_col = st.columns(3, vertical_alignment='bottom')
    labels = {'BC': 'BC — Board - Forecast', 'SF': 'SF — Sales - Funnel'}
    scenario = single(scenario_col, 'Scénario', sorted({r.scenario for r in rows}),
                      'ps_detail_scenario', format_func=lambda v: labels.get(v, v))
    scoped = [r for r in rows if r.scenario == scenario]
    month = single(month_col, 'Mois', sorted({r.period for r in scoped}),
                   'ps_detail_month', format_func=lambda v: v.strftime('%m/%Y'))
    selected = [r for r in scoped if r.period == month]
    with detail_col:
        with st.popover('+ Détail', width='stretch'):
            st.markdown(f'**Prestations PS — {labels.get(scenario, scenario)} — {month:%m/%Y}**')
            total = sum((r.amount_ht for r in selected), Decimal(0))
            st.metric('Total HT', f'{total:,.2f} €'.replace(',', ' ').replace('.', ','))
            st.caption(f'{len(selected)} observation(s) · montants nuls et ajustements négatifs conservés.')
            st.dataframe(details(selected), hide_index=True, width='stretch',
                         column_config={'Montant HT (€)': st.column_config.NumberColumn(format='%.2f')})


def comparison(before, after):
    old, new = ({r.key: r for r in normalize_rows(rows)} for rows in (before, after))
    changed = []
    for key in sorted(set(old) | set(new), key=str):
        a, b = old.get(key), new.get(key)
        if a != b:
            changed.append({'Scénario': key[0], 'Client': key[1], 'Projet': key[2],
                'Produit': key[3], 'Mois': key[4],
                'Action': 'Ajout' if a is None else 'Suppression' if b is None else 'Modification',
                'HT avant': None if a is None else float(a.amount_ht),
                'HT après': None if b is None else float(b.amount_ht),
                'TVA avant': None if a is None or a.vat_percent is None else float(a.vat_percent),
                'TVA après': None if b is None or b.vat_percent is None else float(b.vat_percent)})
    return pd.DataFrame(changed)


def save_draft(path, name, rows, *, mrr_id=None, parent=None, source_report=None):
    normalized = normalize_rows(rows)
    if not name.strip():
        raise ValueError('Nom du brouillon obligatoire.')
    if source_report is not None and source_report.get('valid') is not True:
        raise ValueError('Le rapport source PS contient des anomalies bloquantes.')
    # Base PS dédiée : ses versions ne polluent pas l'historique MRR récurrent.
    with SQLiteMRRRepository(path) as repo:
        if mrr_id is not None:
            previous = next((m for m in repo.list_mrrs() if m['id'] == mrr_id), None)
            if previous is None or previous['name'] != name.strip():
                mrr_id, parent = None, None
        if mrr_id is None:
            mrr_id = repo.create_mrr(name.strip())
        version = repo.create_version(mrr_id, parent_version_id=parent, engine_version='professional-services-1')
        report = {'valid': True, 'kind': 'working_copy', 'source_import': source_report}
        repo.save_professional_services(version, normalized, report=report)
    return mrr_id, version


def _stage(rows, description, source_report=None):
    st.session_state.ps_pending = {'before': st.session_state.get('ps_rows', []),
        'after': normalize_rows(rows), 'description': description, 'source_report': source_report}


def load_mrr_services(imported):
    """Charge les PS du même fichier, sans écraser un travail PS déjà présent."""
    ps = getattr(imported, 'ps_import', None)
    if ps is None or not ps.valid:
        return
    if st.session_state.get('ps_loaded_source_hash') == ps.source_hash:
        return
    if st.session_state.get('ps_rows') or st.session_state.get('ps_pending'):
        _stage(ps.rows, 'Remplacement par les PS du fichier MRR', ps.report())
        st.session_state.ps_pending['loaded_source_hash'] = ps.source_hash
    else:
        st.session_state.ps_rows = normalize_rows(ps.rows)
        st.session_state.ps_source_report = ps.report()
        st.session_state.ps_loaded_source_hash = ps.source_hash
    # Aucun brouillon historique n'est créé par une lecture de fichier.


def _history(path):
    with st.expander('Historique des brouillons PS'):
        if not path.exists():
            st.info('Aucun brouillon PS enregistré.')
            return
        with SQLiteMRRRepository(path) as repo:
            options = [(m, v) for m in repo.list_mrrs() for v in repo.list_versions(m['id'])
                       if v['engine_version'] == 'professional-services-1']
            if not options:
                st.info('Aucun brouillon PS enregistré.')
                return
            chosen = st.selectbox('Brouillon PS', range(len(options)),
                format_func=lambda i: f"{options[i][0]['name']} — v{options[i][1]['version_no']} — {options[i][1]['created_at']}",
                key='ps_history_choice')
            mrr, version = options[chosen]
            stored = repo.read_professional_services(version['id'])
            rows = normalize_rows(stored['rows']) if stored else []
            st.dataframe(details(rows), hide_index=True)
            st.dataframe(summary(rows, annual=True), hide_index=True)
            st.download_button('Télécharger ce brouillon PS', export_services(rows,
                version_id=version['id'], scope=f"Historique — {mrr['name']} v{version['version_no']}"),
                file_name='Professional_Services_brouillon.xlsx', key='ps_history_export')
            if st.button('Charger ce brouillon PS', key='ps_history_load'):
                source_report = (stored or {}).get('report', {}).get('source_import')
                _stage(rows, 'Chargement du brouillon sélectionné', source_report)
                st.session_state.ps_pending['history'] = {'mrr_id': mrr['id'], 'parent': version['id'], 'name': mrr['name']}
                st.rerun()
            confirm = st.checkbox('Confirmer la suppression de ce brouillon PS',
                                  key=f"ps_delete_confirm_{version['id']}")
            if st.button('Supprimer ce brouillon PS', disabled=not confirm or version['status'] != 'DRAFT', key='ps_history_delete'):
                repo.delete_draft(version['id'], expected_revision=version['revision'])
                if st.session_state.get('ps_parent') == version['id']:
                    st.session_state.pop('ps_parent', None)
                st.rerun()


def render(path):
    with st.expander('Professional Services — prestations ponctuelles', expanded=False):
        st.caption('Montants mensuels HT, distincts du MRR récurrent. Seul « Enregistrer comme brouillon PS » crée une version historique.')
        rows = normalize_rows(st.session_state.get('ps_rows', []))
        with st.expander('Importer les Professional Services'):
            upload = st.file_uploader('Classeur Opencell contenant un bloc Professional services',
                                      type=['xlsx', 'xlsm'], key='ps_upload')
            digest = sha256(upload.getvalue()).hexdigest() if upload is not None else None
            if digest != st.session_state.get('ps_upload_digest'):
                st.session_state.ps_upload_digest = digest
                st.session_state.pop('ps_import_result', None)
            if st.button('Analyser les PS du fichier', disabled=upload is None, key='ps_import_analyze'):
                try:
                    imported = import_professional_services(upload.getvalue())
                    st.session_state.ps_import_result = imported
                except Exception as exc:
                    st.session_state.pop('ps_import_result', None)
                    st.error(f'Import PS impossible : {exc}')
            imported = st.session_state.get('ps_import_result')
            if imported:
                st.caption(f'{len(imported.rows)} observations PS — scénarios source conservés.')
                if imported.issues:
                    st.dataframe(pd.DataFrame([i.as_dict() for i in imported.issues]), hide_index=True)
                if st.button('Prévisualiser le remplacement des PS', disabled=not imported.valid, key='ps_import_preview'):
                    _stage(imported.rows, 'Remplacement par le fichier PS', imported.report())
        consult, edit = st.tabs(['Consulter les PS', 'Ajouter / Modifier / Supprimer une prestation'])
        with consult:
            if rows:
                render_month_detail(rows)
                view = details(rows)
                for col, field in zip(st.columns(3), ('Client', 'Projet', 'Produit')):
                    chosen = multi(col, field+' PS', sorted(view[field].dropna().unique()), 'ps_filter_'+field)
                    if chosen: view = view[view[field].isin(chosen)]
                st.dataframe(view, hide_index=True)
                st.markdown('**Résumé mensuel HT par scénario**')
                st.dataframe(summary(rows), hide_index=True)
                st.markdown('**Résumé annuel HT par scénario**')
                st.dataframe(summary(rows, annual=True), hide_index=True)
            else:
                st.info('Importez un classeur PS ou ajoutez une prestation.')
        with edit:
            action = st.radio('Action PS', ['Ajouter', 'Modifier', 'Supprimer'], horizontal=True, key='ps_action')
            selected = None
            if action != 'Ajouter':
                if rows:
                    client_filter, project_filter, observation_filter = st.columns([1, 1, 2])
                    edit_client = single(client_filter, 'Client à traiter PS', sorted({r.client for r in rows}), 'ps_edit_client')
                    edit_project = single(project_filter, 'Projet à traiter PS', sorted({r.project_code or '' for r in rows if r.client == edit_client}), 'ps_edit_project')
                    indices = [i for i,r in enumerate(rows) if r.client == edit_client and (r.project_code or '') == edit_project]
                    index = single(observation_filter, 'Observation PS', indices, key='ps_selected',
                        format_func=lambda i: f'{rows[i].scenario} · {rows[i].client} · {rows[i].project_code or "—"} · {rows[i].product or "—"} · {rows[i].period:%m/%Y}')
                    selected = rows[index]
                else:
                    st.info('Aucune prestation à modifier ou supprimer.')
            if action == 'Ajouter' or selected:
                # Clés par identité : changer de ligne recharge ses valeurs réelles.
                suffix = 'add' if selected is None else str(selected.key)
                with st.container():
                    # Trois champs par rangée, comme l'assistant des mouvements MRR.
                    client_col, project_col, product_col = st.columns(3)
                    prefix = 'ps_identity_' + action + suffix
                    with client_col:
                        client = suggested_text('Client PS', [r.client for r in rows], prefix+'_client', selected.client if selected else '', kind='client')
                    reset_scope(prefix+'_scope_client', client, prefix+'_project', prefix+'_product')
                    scoped = [r for r in rows if r.client == client.strip()]
                    with project_col:
                        project = suggested_text('Projet PS', [r.project_code for r in scoped], prefix+'_project', (selected.project_code or '') if selected else '', kind='PS')
                    reset_scope(prefix+'_scope_project', (client, project), prefix+'_product')
                    with product_col:
                        product = suggested_text('Produit PS (facultatif)', [r.product for r in scoped if r.project_code == project.strip()], prefix+'_product', (selected.product or '') if selected else '')
                    scenario_col, start_col, end_col = st.columns(3)
                    scenarios = sorted({r.scenario for r in rows} | {'BC', 'SF'})
                    scenario = scenario_col.selectbox('Scénario PS', scenarios,
                        index=scenarios.index(selected.scenario) if selected else 0)
                    start = start_col.date_input('Début de période PS', value=selected.period if selected else date.today().replace(day=1))
                    end_key = prefix+'_end'
                    if end_key in st.session_state and st.session_state[end_key] < start.replace(day=1):
                        st.session_state[end_key] = start.replace(day=1)
                    end = end_col.date_input('Fin de période PS', value=max(start.replace(day=1), selected.period if selected else date.today().replace(day=1)), min_value=start.replace(day=1), key=end_key)
                    amount_col, rate_col, _ = st.columns(3)
                    amount = amount_col.number_input('Montant HT par mois (€)', value=float(selected.amount_ht) if selected else 0.0, step=100.0)
                    rates = ['20 %', '0 %', 'Non renseignée']
                    rate = rate_col.selectbox('TVA PS', rates, index=(2 if selected.vat_percent is None else 1 if selected.vat_percent == 0 else 0) if selected else 0)
                    st.caption('Code projet obligatoire : préfixe PS. Suggestions limitées au client et au projet choisis.')
                    st.caption('Le montant est appliqué à chaque mois choisi. Modifier remplace l’observation sélectionnée ; supprimer retire uniquement cette observation.')
                    live_errors = [] if action == 'Supprimer' else field_errors([
                        (prefix+'_client', 'client', True),
                        (prefix+'_project', 'PS', True),
                        (prefix+'_product', 'product', False)])
                    signature = repr((action, suffix, client, project, product, scenario,
                                      start, end, amount, rate, live_errors))
                    pending_form = st.session_state.get('ps_pending', {})
                    if 'form_signature' in pending_form and pending_form['form_signature'] != signature:
                        st.session_state.pop('ps_pending', None)
                    if live_errors:
                        st.caption('Complétez les champs requis pour continuer.')
                    submit = st.button('Prévisualiser les changements PS', key='ps_preview_'+action+suffix,
                                       disabled=bool(live_errors))
                if submit and not live_errors:
                    try:
                        if action != 'Supprimer':
                            client, project, product = validate_identity(client, project, product, 'PS', optional_product=True)
                        proposed = [] if action == 'Supprimer' else [ProfessionalServiceRow(
                            scenario, client, month, amount, project or None, product or None,
                            None if rate == 'Non renseignée' else 20 if rate == '20 %' else 0,
                            target_scenario=selected.target_scenario if selected and scenario == selected.scenario else None)
                            for month in month_range(start, end)]
                        after = simulate(rows, action, proposed, selected.key if selected else None)
                        _stage(after, action + ' une prestation PS', st.session_state.get('ps_source_report'))
                        st.session_state.ps_pending['form_signature'] = signature
                    except ValueError as exc:
                        st.session_state.pop('ps_pending', None)
                        st.error(str(exc))
        pending = st.session_state.get('ps_pending')
        if pending:
            st.markdown('**Aperçu avant / après — ' + pending['description'] + '**')
            st.dataframe(comparison(pending['before'], pending['after']), hide_index=True)
            c1, c2 = st.columns(2)
            with c1:
                st.caption('Avant — résumé annuel HT')
                st.dataframe(summary(pending['before'], annual=True), hide_index=True)
            with c2:
                st.caption('Après — résumé annuel HT')
                st.dataframe(summary(pending['after'], annual=True), hide_index=True)
            if st.button('Confirmer les changements PS', key='ps_confirm'):
                st.session_state.ps_rows = pending['after']
                st.session_state.ps_source_report = pending['source_report']
                if pending.get('loaded_source_hash'):
                    st.session_state.ps_loaded_source_hash = pending['loaded_source_hash']
                if pending.get('history'):
                    for key, value in pending['history'].items():
                        st.session_state['ps_' + key] = value
                st.session_state.pop('ps_pending')
                st.rerun()
            if st.button('Annuler les changements PS', key='ps_cancel'):
                st.session_state.pop('ps_pending')
                st.rerun()
        name = live_text(st, 'Nom du brouillon PS', kind='name', value='Professional Services', key='ps_name')
        if st.button('Enregistrer comme brouillon PS', disabled=pending is not None, key='ps_save'):
            try:
                mrr_id, version = save_draft(path, name, rows, mrr_id=st.session_state.get('ps_mrr_id'),
                    parent=st.session_state.get('ps_parent'), source_report=st.session_state.get('ps_source_report'))
                st.session_state.ps_mrr_id, st.session_state.ps_parent = mrr_id, version
                st.success('Brouillon PS enregistré dans l’historique.')
            except Exception as exc:
                st.error(f'Le brouillon PS n’a pas été enregistré : {exc}')
        _history(path)
        with st.expander('Exports Professional Services'):
            st.caption('Les exports reprennent les modifications confirmées de la version de travail, sans les filtres visuels.')
            st.download_button('Télécharger les PS — Excel', export_services(rows),
                file_name='Professional_Services.xlsx', key='ps_export_excel')
            st.download_button('Télécharger les PS — CSV', details(rows).to_csv(index=False).encode('utf-8-sig'),
                file_name='Professional_Services.csv', key='ps_export_csv')
