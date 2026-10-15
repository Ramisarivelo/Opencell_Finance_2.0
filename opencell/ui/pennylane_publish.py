"""Publication contrôlée d'une écriture cut-off vers Pennylane.

Le composant est volontairement séparé des pages PCA/FAE/etc. : il consomme
le journal déjà validé par la page active et ne publie qu'après confirmation
explicite de l'utilisateur.
"""
from __future__ import annotations

from datetime import date
from typing import Any

import pandas as pd
import streamlit as st

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient
from opencell.integrations.pennylane.exporter import PennylaneExporter
from opencell.integrations.pennylane.idempotency import IdempotencyRegistry
from opencell.integrations.pennylane.processor import ProcessingResult
from opencell.ui.cutoff_timing import render_processing_time, timed_processing


def _journal_accounts(journal: pd.DataFrame) -> set[str]:
    for column in ("Numéro de compte", "N° compte", "Compte"):
        if column in journal.columns:
            return {
                str(value).strip().removesuffix(".0")
                for value in journal[column].dropna().tolist()
                if str(value).strip()
            }
    return set()


def _account_ids(snapshot: Any) -> dict[str, str]:
    accounts: dict[str, str] = {}
    for account in getattr(snapshot, "accounts", ()):
        number = str(getattr(account, "number", "") or "").strip().removesuffix(".0")
        identifier = str(getattr(account, "id", "") or "").strip()
        if number and identifier:
            accounts[number] = identifier
    return accounts


def _journal_options(snapshot: Any) -> list[tuple[str, str]]:
    result: list[tuple[str, str]] = []
    for journal in getattr(snapshot, "journals", ()):
        identifier = str(getattr(journal, "id", "") or "").strip()
        if not identifier:
            continue
        code = str(getattr(journal, "code", "") or "").strip()
        name = str(getattr(journal, "name", "") or "").strip()
        result.append((identifier, " · ".join(value for value in (code, name, identifier) if value)))
    return result


def render_publish_panel(code: str, closing_date: date) -> None:
    """Affiche et exécute le bouton de publication du journal validé."""
    if code == "FAE":
        from opencell.ui.fae_publish import render_fae_publish
        render_fae_publish(closing_date)
        return
    if code == "PCA":
        from opencell.ui.pca_publish import render_pca_publish
        render_pca_publish(closing_date)
        return
    journal = st.session_state.get(f"cutoff_{code.lower()}_journal")
    if not isinstance(journal, pd.DataFrame):
        return

    allowed = bool(st.session_state.get(f"cutoff_{code.lower()}_export_allowed", False))
    snapshot = st.session_state.get("pennylane_last_snapshot")
    origin = st.session_state.get('cutoff_fae_ledger_origin', {}) if code == 'FAE' else {}
    future = bool(origin.get('future_draft'))
    with st.container(border=True):
        st.markdown("### Charger l’écriture dans Pennylane")
        st.caption("Cette action publie l’écriture comptable validée dans le journal Pennylane sélectionné. Elle ne remplace aucune ligne sans contrôle d’idempotence.")
        if not allowed:
            st.warning("Chargement bloqué : corrigez les erreurs comptables et l’équilibre de l’écriture avant publication.", icon=":material/lock:")
            return
        if future:
            st.caption(f"FAE source : {origin.get('source_date')} · Date de publication : {closing_date:%d/%m/%Y}")
            if st.button("Actualiser les références de publication FAE", key="fae_publish_references"):
                try:
                    from opencell.integrations.pennylane.extractor import PennylaneExtractor
                    from opencell.integrations.pennylane.schemas import validate_extraction
                    settings = load_settings(env_file='.env')
                    client = PennylaneClient(settings)
                    company = str(settings.company_id or client.get_current_company().id)
                    if company != str(origin.get('company_id')):
                        raise ValueError('La connexion ne correspond pas à la société de la FAE source.')
                    reader = PennylaneExtractor(client)
                    snapshot, issues = validate_extraction({'companies': [{'id': company}],
                        'journals': reader._all('/journals'), 'accounts': reader._all('/ledger_accounts'),
                        'documents': []}, company_id=company)
                    if issues:
                        raise ValueError('Référentiels incomplets ou invalides ; consulter la connexion Pennylane.')
                    st.session_state['fae_publish_snapshot'] = snapshot
                except Exception as exc:
                    st.session_state.pop('fae_publish_snapshot', None)
                    st.error(f"Références indisponibles : {exc}")
            snapshot = st.session_state.get('fae_publish_snapshot')
            if snapshot is None or str(snapshot.company_id) != str(origin.get('company_id')):
                st.info('Actualisez les références de publication FAE avant de charger cette nouvelle écriture.')
                return
        if snapshot is None:
            st.warning("Aucune extraction Pennylane n’est associée à cette grille. Relancez « Extraire depuis Pennylane » avant de charger l’écriture.", icon=":material/cloud_off:")
            return
        last_extract = st.session_state.get("pennylane_last_extract") or {}
        if not future and last_extract.get("code") not in {None, code}:
            st.warning(
                f"L’extraction Pennylane disponible concerne le module {last_extract.get('code')}. "
                f"Relancez l’extraction pour {code} avant publication.",
                icon=":material/sync_problem:",
            )
            return

        account_ids = _account_ids(snapshot)
        missing_accounts = sorted(_journal_accounts(journal) - set(account_ids))
        if missing_accounts:
            st.error(
                "Comptes absents du référentiel Pennylane : " + ", ".join(missing_accounts) + ". "
                "Actualisez l’extraction des comptes avant publication.",
                icon=":material/error:",
            )
            return
        options = _journal_options(snapshot)
        if future:
            sit_ids = {str(j.id) for j in snapshot.journals if j.code == 'SIT'}
            options = [o for o in options if o[0] in sit_ids]
        if not options:
            st.error("Aucun journal Pennylane n’est disponible dans la dernière extraction.", icon=":material/error:")
            return
        labels = [label for _, label in options]
        selected_label = st.selectbox("Journal Pennylane", labels, key=f"pennylane_publish_journal_{code}")
        journal_id = options[labels.index(selected_label)][0]
        approved = st.checkbox(
            "Je confirme la publication de cette écriture dans Pennylane.",
            key=f"pennylane_publish_confirm_{code}",
        )
        if st.button(
            "Charger à Pennylane",
            key=f"pennylane_publish_{code}",
            type="primary",
            icon=":material/cloud_upload:",
            disabled=not approved,
        ):
            try:
                settings = load_settings(env_file=".env")
                client = PennylaneClient(settings)
                if future:
                    from opencell.integrations.pennylane.fae_ledger_extraction import FaeLedgerExtractor
                    from opencell.integrations.pennylane.fae_closing import select_fae_closing
                    company = str(settings.company_id or client.get_current_company().id)
                    if company != str(origin.get('company_id')) or origin.get('closing_date') != closing_date.isoformat():
                        raise ValueError('Société ou mois cible différent de celui du brouillon.')
                    existing = select_fae_closing(FaeLedgerExtractor(client).extract(company_id=company), closing_date)
                    if not existing.history_complete or existing.status == 'available':
                        raise ValueError('Chargement bloqué : lecture incomplète ou FAE déjà présente pour le mois cible.')
                result = ProcessingResult(
                    cutoff_type=code,
                    frame=st.session_state.get(f"cutoff_{code.lower()}_rows", pd.DataFrame()).copy(deep=True),
                    validation=st.session_state.get(f"cutoff_{code.lower()}_validation"),
                    journal=journal,
                    balance={"equilibre": True},
                    export_allowed=True,
                )
                registry = st.session_state.setdefault("pennylane_idempotency_registry", IdempotencyRegistry())
                with timed_processing(
                    f"cutoff_{code.lower()}_publish_seconds",
                    f"Chargement de l’écriture {code} dans Pennylane…",
                ):
                    outcome = PennylaneExporter(client, registry=registry).publish(
                        result,
                        approved=True,
                        journal_id=journal_id,
                        account_ids=account_ids,
                        period=closing_date.strftime("%Y-%m"),
                    )
                st.session_state[f"cutoff_{code.lower()}_publish_result"] = outcome
                st.success(
                    f"Écriture {code} chargée dans Pennylane. Identifiant d’idempotence : {outcome['idempotency_key']}.",
                    icon=":material/cloud_done:",
                )
            except Exception as exc:
                st.error(f"Chargement Pennylane impossible : {exc}", icon=":material/error:")
        render_processing_time(f"cutoff_{code.lower()}_publish_seconds")


__all__ = ["render_publish_panel"]
