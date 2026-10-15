"""Restitution FAE en lecture seule, distincte de la saisie d'une écriture."""
from dataclasses import asdict
from decimal import Decimal, InvalidOperation
import json

import pandas as pd
import streamlit as st

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient
from opencell.integrations.pennylane.fae_ledger_extraction import FaeLedgerExtractor
from opencell.integrations.pennylane.fae_closing import select_fae_closing
from opencell.ui.fae_draft_view import render_fae_draft
from opencell.ui.fae_entries_view import render_extracted_entries
from opencell.ui.cutoff_timing import timed_processing, render_processing_time

RUNTIME_SIGNATURE = 'fae-refresh-v3'

DISPLAY_LABELS = {'Invoice label': 'Libellé facture', 'Plan Item Number': 'N° compte',
                  'Category: Destination P&L': 'Code analytique', 'Balance': 'Solde source (Balance)'}
EXCEL_COLUMNS = ['Client', 'Libellé facture', 'Montant HT', 'Code analytique', 'TVA %', 'TVA', 'TTC',
                 'N° compte', 'Date début', 'Date fin', 'Date facturation anticipée', 'Raisons', 'Actions']
COLUMNS = ['Invoice label', 'Date', 'Plan Item Number', 'Category: Destination P&L', 'Balance']
MESSAGES = {
    'DESTINATION_PL_GROUP_ABSENT': 'Famille Destination P&L absente du référentiel.',
    'DESTINATION_PL_CATEGORY_MISSING': 'Catégorie Destination P&L non renseignée.',
    'MULTIPLE_DESTINATION_PL_CATEGORIES': 'Plusieurs catégories Destination P&L : montant conservé une seule fois.',
    'ENTRY_LABEL_MISSING': 'Libellé de pièce absent ; aucun remplacement par le libellé de ligne.',
    'BUSINESS_CLASSIFICATION_TO_VALIDATE': 'Le libellé mentionne PCA : qualification FAE à vérifier.',
    'BALANCE_CONVENTION_UNVERIFIED': 'Balance absent/invalide : aucun calcul débit/crédit sans convention validée.',
    'MAX_PAGES_REACHED': 'Limite de pages atteinte : lecture incomplète. Aucun résultat partiel chargé.',
    'MAX_REQUESTS_REACHED': 'Limite d’appels atteinte : lecture incomplète.',
    'API_OR_SCHEMA_ERROR': 'Erreur API ou format inattendu ; consultez le détail HTTP et la ressource ci-dessous.',
    'ELIGIBLE_ACCOUNTS_ABSENT': 'Aucun compte 706 ou 44587 disponible.',
    'SIT_JOURNAL_ABSENT': 'Journal SIT absent.',
    'JOURNAL_NOT_SIT': 'Journal différent de SIT.',
    'ACCOUNT_NOT_ALLOWED': 'Compte différent de 706 ou 44587.',
    'DEBIT_INVALID': 'Débit absent ou invalide.',
    'DEBIT_NOT_ZERO': 'Débit différent de zéro.',
    'DATE_INVALID': 'Date absente ou invalide.',
    'DATE_NOT_END_OF_MONTH': 'Date hors fin de mois.',
}


def business_table(result):
    rows = []
    if result.status != 'available' or not result.history_complete:
        return pd.DataFrame(columns=COLUMNS)
    for row in result.rows:
        # Chaîne décimale exacte : préserve le signe sans conversion flottante.
        value = row.get('balance')
        try:
            amount = Decimal(str(value)) if not isinstance(value, bool) else Decimal('NaN')
            balance = str(amount) if amount.is_finite() else None
        except InvalidOperation:
            balance = None
        rows.append([row.get('invoice_label'), row['source']['date'], row.get('account_number'),
                     ' ; '.join(row.get('destination_pl_labels', [])) or None, balance])
    return pd.DataFrame(rows, columns=COLUMNS)



def excel_table(result):
    records = []
    if result.status == 'available' and result.history_complete:
        for row in result.rows:
            account = row.get('account_number')
            source = row['source']
            credit = source.get('credit')
            # Le crédit est une composante comptable, pas un total facture reconstitué.
            records.append({'Libellé facture': row.get('invoice_label'),
                'Montant HT': credit if account == '706' else None,
                'TVA': credit if account == '44587' else None,
                'Code analytique': ' ; '.join(row.get('destination_pl_labels', [])) or None,
                'N° compte': account})
    return pd.DataFrame(records, columns=EXCEL_COLUMNS)


def journal_table(result):
    columns = ['Date', 'Code journal', 'Numéro de compte', 'Libellé de pièce', 'Libellé de ligne',
               'Débit et/ou crédit', 'Crédit', 'Famille de catégories', 'Catégorie']
    records = []
    if result.status == 'available' and result.history_complete:
        for row in result.rows:
            source = row['source']
            records.append([source['date'], row.get('journal_code'), row.get('account_number'),
                row.get('invoice_label'), source.get('label'), source.get('debit'), source.get('credit'),
                'Destination P&L' if row.get('destination_pl_labels') else None,
                ' ; '.join(row.get('destination_pl_labels', [])) or None])
    return pd.DataFrame(records, columns=columns)


def anomaly_table(history, result):
    issues = []
    for kind, records in [('Avertissement', result.warnings), ('Erreur technique', result.errors)]:
        for item in records:
            code = item.get('code', 'UNKNOWN')
            issues.append({'Type': kind, 'ID ligne': str(item.get('line_id', '')),
                           'Motif': MESSAGES.get(code, code)})
    for item in history.exclusions:
        for code in item['reasons']:
            issues.append({'Type': 'Exclusion', 'ID ligne': str(item['line_id']),
                           'Motif': MESSAGES.get(code, code)})
    return pd.DataFrame(issues, columns=['Type', 'ID ligne', 'Motif'])


def render_fae_ledger(closing_date, *, shared_grid=False, source_closing_date=None):
    with st.container(border=True):
        st.markdown('**Pennylane — extraction lecture seule**')
        st.caption('Les lignes extraites alimentent la grille Écritures FAE à saisir ci-dessous. Aucune écriture créée dans Pennylane.')
        st.caption(f'Version FAE : {RUNTIME_SIGNATURE[:12]}')
        try:
            settings = load_settings(env_file='.env')
            # Une modification de connexion invalide le cache, y compris si company_id est vide.
            import hashlib
            context = hashlib.sha256(repr((settings.base_url, settings.company_id, settings.headers(), RUNTIME_SIGNATURE)).encode()).hexdigest()
        except Exception:
            st.error('Configuration Pennylane indisponible. Vérifiez la connexion.')
            return
        if st.session_state.get('fae_ledger_context') != context:
            st.session_state.pop('fae_ledger_history', None)
            st.session_state.pop('fae_ledger_error', None)
            st.session_state['fae_ledger_context'] = context
        if st.button('Extraire depuis Pennylane', key='pennylane_extract', icon=':material/download:'):
            # Un échec de rafraîchissement ne doit pas laisser afficher un ancien succès.
            st.session_state.pop('fae_ledger_history', None)
            st.session_state.pop('fae_ledger_error', None)
            try:
                with timed_processing('fae_ledger_seconds', 'Lecture des lignes comptables FAE…'):
                    client = PennylaneClient(settings, timeout=15, max_retries=2)
                    company_id = str(settings.company_id or client.get_current_company().id)
                    st.session_state['fae_ledger_history'] = FaeLedgerExtractor(client).extract(company_id=company_id)
            except Exception:
                st.session_state['fae_ledger_error'] = 'Extraction interrompue. Vérifiez la connexion et réessayez.'
        if st.session_state.get('fae_ledger_error'):
            st.error(st.session_state['fae_ledger_error'])
        history = st.session_state.get('fae_ledger_history')
        if history is None:
            render_processing_time('fae_ledger_seconds')
            return
        if source_closing_date is not None:
            from opencell.ui.fae_shared_state import load_future_draft
            from opencell.integrations.pennylane.fae_input import prepare_fae_input
            reference = select_fae_closing(history, source_closing_date)
            target = select_fae_closing(history, closing_date)
            if not reference.history_complete:
                st.error(reference.message)
                return
            if target.status == 'available':
                st.warning(f"Des lignes FAE existent déjà au {closing_date:%d/%m/%Y}. La création est bloquée pour éviter un doublon ; utilisez le mode consultation.")
                return
            choices = [d for d in reference.available_dates if d <= source_closing_date.isoformat()]
            if not choices:
                st.warning("Aucune FAE antérieure disponible pour préparer ce brouillon.")
                return
            source_date = st.selectbox("FAE à reprendre", list(reversed(choices)), key="fae_future_source")
            source = select_fae_closing(history, source_date)
            st.caption(f"Source : {source_date} · Nouvelle date comptable : {closing_date:%d/%m/%Y}. Les périodes et libellés restent à vérifier, sans décalage automatique.")
            if st.button("Reprendre cette FAE pour le mois suivant", key="fae_create_future"):
                frame, issues = prepare_fae_input(source)
                if issues:
                    st.dataframe(pd.DataFrame(issues), hide_index=True, width='stretch')
                if load_future_draft(source, closing_date, frame, journal_table(source), context):
                    st.success(f"{len(frame)} lignes copiées dans la grille. Modifiez-les puis validez le brouillon.")
                elif frame.empty:
                    st.error("Aucune ligne produit exploitable dans la FAE source.")
            render_processing_time('fae_ledger_seconds')
            return
        result = select_fae_closing(history, closing_date)
        if result.status == 'technical_error':
            details = ' ; '.join(
                f"{issue.get('code', 'ERREUR')} (HTTP {issue.get('http_status') or '—'})"
                for issue in result.errors)
            st.error(f'{result.message} Cause : {details}')
            for issue in result.errors:
                st.error(MESSAGES.get(issue.get('code'), issue.get('code', 'Erreur inconnue'))
                         + f" · HTTP : {issue.get('http_status') or '—'} · Ressource : {issue.get('endpoint') or 'voir audit'}")
        elif result.status == 'available':
            st.info(result.message)
        else:
            st.warning(result.message)
        st.caption(f"Clôture demandée : {result.closing_date} · Dernière date selon les critères : "
                   f"{result.last_available_date or 'indéterminée'} · Lecture UTC : {result.extracted_at_utc}")
        if result.status == 'technical_error':
            st.caption('Cette lecture a échoué. Cliquez sur Extraire depuis Pennylane pour réessayer ; changer de mois ne corrige pas cet échec.')
        else:
            st.caption('Un changement de mois réutilise cette lecture ; cliquez sur Extraire pour actualiser Pennylane.')
        anomalies = anomaly_table(history, result)
        if not anomalies.empty:
            with st.expander(f'Anomalies et exclusions — {len(anomalies)} signalement(s)', expanded=False):
                st.caption('Contrôles sur tout l’historique lu, pas uniquement sur le mois affiché.')
                st.dataframe(anomalies, hide_index=True, width='stretch')
        if shared_grid:
            from opencell.ui.fae_shared_state import load_extracted_rows
            from opencell.integrations.pennylane.fae_input import prepare_fae_input
            prepared, preparation_issues = prepare_fae_input(result)
            if preparation_issues:
                with st.expander('Préparation FAE — lignes écartées ou à compléter', expanded=False):
                    st.dataframe(pd.DataFrame(preparation_issues), hide_index=True, width='stretch')
            if load_extracted_rows(result, prepared, journal_table(result), context):
                st.success(f'{len(prepared)} lignes chargées dans Écritures FAE à saisir ci-dessous.')
            if (result.status in {'not_yet_available', 'no_lines_for_month'}
                    and result.latest_on_or_before_closing is not None):
                if st.button('Utiliser la dernière FAE disponible comme base', key='fae_shared_reuse'):
                    from copy import deepcopy
                    source = select_fae_closing(history, result.latest_on_or_before_closing)
                    target = deepcopy(source)
                    target.closing_date = result.closing_date
                    load_extracted_rows(target, prepare_fae_input(source)[0], journal_table(source), context + '|reprise')
                    st.session_state['cutoff_fae_ledger_origin']['source_date'] = source.closing_date
                    st.success(f'Brouillon repris de {source.closing_date} pour {result.closing_date}, chargé dans la grille commune.')
        else:
            render_extracted_entries(result, excel_table(result), journal_table(result), context)
        st.caption('Grille FAE : lignes produit 706 à HT positif ; client et période lus dans le libellé explicite. '
                   'TVA 20 % par défaut et TTC recalculé. Les champs absents restent à compléter.')
        with st.expander('Journal source — colonnes du classeur', expanded=False):
            st.dataframe(journal_table(result), hide_index=True, width='stretch')
        st.caption('Les lignes TVA source 44587 restent dans l’audit ; elles ne sont jamais additionnées au HT. '
                   'Client et code analytique sont obligatoires avant génération ; les catégories ambiguës restent à vérifier.')
        if not shared_grid:
            render_fae_draft(history, result, context, COLUMNS)
        with st.expander('Audit technique et données sources', expanded=False):
            st.json({'societe': result.company_id, 'perimetre': result.scope,
                     'lecture_complete': result.history_complete, 'lignes_source': history.source_count,
                     'lignes_du_mois': len(result.rows), 'erreurs': result.errors}, expanded=False)
            st.download_button('Télécharger l’audit JSON',
                json.dumps({'history': asdict(history), 'closing': asdict(result)}, ensure_ascii=False, indent=2),
                file_name=f'fae_audit_{result.closing_date}.json', mime='application/json', key='fae_ledger_audit')
        render_processing_time('fae_ledger_seconds')
