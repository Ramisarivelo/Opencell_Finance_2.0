"""Parcours FAE unique pour les saisies, imports Excel et extractions Pennylane."""
from hashlib import sha256
import json
from pathlib import Path
import os

import pandas as pd
import streamlit as st

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient
from opencell.integrations.pennylane.pca_publishing import references, text
from opencell.integrations.pennylane.fae_publishing import prepare_fae as plan, FaePublisher


def render_fae_publish(closing_date):
    journal = st.session_state.get('cutoff_fae_journal')
    if not isinstance(journal, pd.DataFrame):
        return
    with st.container(border=True):
        st.markdown('### Charger l’écriture FAE dans Pennylane')
        if not st.session_state.get('cutoff_fae_export_allowed') or journal.empty:
            st.info('Générez une écriture FAE non vide et corrigez les erreurs comptables avant publication.')
            return
        try:
            settings = load_settings(env_file=Path(__file__).resolve().parents[2] / '.env')
            settings.validate()
            # Ne jamais répéter automatiquement un POST dont le résultat est incertain.
            client = PennylaneClient(settings, max_retries=0)
            context = (settings.base_url, settings.company_id)
            if st.button('Préparer / actualiser le chargement FAE', key='fae_publish_prepare'):
                st.session_state.pop('fae_publish_references', None)
                with st.spinner('Lecture de la société, des comptes, du journal et des catégories…'):
                    st.session_state['fae_publish_references'] = (context, references(client))
            cached = st.session_state.get('fae_publish_references')
            if not cached or cached[0] != context:
                st.info('Préparez le chargement ci-dessus. Aucune nouvelle extraction FAE n’est nécessaire. Cette préparation ne crée aucune écriture.')
                return
            refs = cached[1]
            origin = st.session_state.get('cutoff_fae_ledger_origin', {})
            if origin:
                if str(origin.get('company_id')) != refs['company_id']:
                    raise ValueError('La société de la source FAE diffère de la société de destination.')
                if origin.get('closing_date') != closing_date.isoformat():
                    raise ValueError('La date cible du brouillon FAE a changé : rechargez la bonne version.')
                source_date = origin.get('source_date', origin.get('closing_date'))
                if source_date >= closing_date.isoformat():
                    st.warning('Cette FAE provient déjà de Pennylane pour la même clôture. '
                               'Utilisez Préparer le mois suivant pour créer une nouvelle FAE.')
                    return
                st.caption(f"FAE reprise du {source_date} — nouvelle clôture : {closing_date:%d/%m/%Y}")
            st.caption('Publication en EUR. Vérifiez les montants avant de confirmer.')
            st.caption(f"Société : {refs['company_name']} ({refs['company_id']}) · Clôture : {closing_date:%d/%m/%Y} · Journal : SIT")
            families = {str(g.get('label') or g.get('name') or '').strip() for g in refs.get('groups', [])}
            if families and 'Destination P&L' not in families:
                st.warning('La famille analytique « Destination P&L » est absente de cette société Pennylane. '
                           'Les codes de cette famille doivent être disponibles avant un envoi avec analytique.')
                st.caption('Familles disponibles : ' + ', '.join(sorted(families)))
            choices = [j for j in refs['journals'] if j.get('code') == 'SIT']
            if not choices:
                st.error('Journal SIT absent dans cette société Pennylane. Créez-le ou corrigez la connexion.')
                return
            by_id = {str(j['id']): j for j in choices}
            selected = st.selectbox('Journal Pennylane', list(by_id), key='fae_publish_journal',
                format_func=lambda k: f"SIT · {by_id[k].get('label', by_id[k].get('name', ''))} · {k}")
            account_ids = {}
            active = [a for a in refs['accounts'] if a.get('enabled', True)]
            for number in sorted({text(v).removesuffix('.0') for v in journal['Numéro de compte']}):
                exact = [a for a in active if str(a.get('number')) == number]
                if len(exact) == 1:
                    account_ids[number] = str(exact[0]['id'])
                else:
                    # Ne pas deviner une subdivision ou une variante TVA de compte.
                    options = {str(a['id']): a for a in (exact or active)}
                    chosen = st.selectbox(f'Compte Pennylane pour {number} — correspondance à confirmer',
                        ['', *options], key=f'fae_publish_account_{number}',
                        format_func=lambda k: 'À sélectionner' if not k else
                            f"{options[k].get('number')} · {options[k].get('label','')} · TVA {options[k].get('vat_rate','')} · ID {k}")
                    if not chosen:
                        return
                    account_ids[number] = chosen
            prepared = plan(journal, closing_date, refs, selected, account_ids)
            for warning in prepared['warnings']:
                st.warning(warning)
            st.dataframe(pd.DataFrame([{'Compte local':k,'Identifiant Pennylane':v} for k,v in account_ids.items()]), hide_index=True)
            with st.expander('Aperçu exact de l’envoi et des affectations analytiques', expanded=False):
                st.json(prepared)
            try:
                settings.validate(for_write=True)
            except PermissionError as exc:
                st.warning(str(exc))
                st.caption('Configuration requise pour envoyer : PENNYLANE_READ_ONLY=false et PENNYLANE_DRY_RUN=false. '
                           'En production : PENNYLANE_ALLOW_PRODUCTION_WRITES=true. Le token doit disposer du droit ledger_entries:all.')
                return
            version = sha256(json.dumps(prepared, sort_keys=True).encode()).hexdigest()[:16]
            approved = st.checkbox('Je confirme la publication de cette écriture FAE dans la société affichée.',
                                   key='fae_publish_confirm_' + version)
            if st.button('Charger à Pennylane', key='pennylane_publish_FAE', disabled=not approved, type='primary'):
                from opencell.billing.resources import user_data_directory
                root = Path(os.environ.get('OPENCELL_PUBLICATION_DIR') or user_data_directory() / 'publications')
                with st.spinner('Publication et vérification de l’écriture FAE…'):
                    outcome = FaePublisher(client, root / 'fae.sqlite3').publish(prepared, approved=approved)
                st.session_state['cutoff_fae_publish_result'] = {**outcome, 'version':version}
            previous = st.session_state.get('cutoff_fae_publish_result', {})
            if previous.get('version') == version:
                st.success(f"Écriture FAE vérifiée dans Pennylane : {previous['remote_id']}. Aucun nouvel envoi nécessaire.")
        except Exception as exc:
            st.error(f'Chargement FAE : {exc}')
            st.caption('Après une création partielle, reprendre conserve la même écriture. En cas de résultat réseau incertain, vérifier Pennylane avant de renvoyer.')
