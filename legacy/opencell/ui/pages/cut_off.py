"""Sélecteur PCA / FAE / AAE et aiguillage du module Cut-off."""
from __future__ import annotations

from collections import Counter

import pandas as pd
import streamlit as st
from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient
from importlib import reload
from inspect import signature
from opencell.integrations.pennylane import extractor as _pennylane_extractor

# Streamlit peut relancer la page tout en conservant un ancien module importé.
# Recharger seulement si le contrat du filtre annuel manque, sans retirer le filtre.
if not {"customer_invoice_start_date", "customers_only", "customer_invoice_number_month"}.issubset(
        signature(_pennylane_extractor.PennylaneExtractor.extract).parameters):
    reload(_pennylane_extractor)
PennylaneExtractor = _pennylane_extractor.PennylaneExtractor
from opencell.integrations.pennylane.mapper import is_pca_candidate, map_documents, target_type
from opencell.integrations.pennylane.pca_loading import load_all_batches, map_lines, customer_documents, quarantine_table
from opencell.integrations.pennylane.fae_snapshot import LedgerEntryLinesSnapshotExtractor
from opencell.integrations.pennylane.fae_lines import normalize_ledger_entry_lines
from opencell.cutoff.schema import (empty_fae_frame, empty_pca_frame, empty_aae_frame,
                                    empty_cca_frame, empty_fnp_frame)
from opencell.cutoff.closing import (OLDER_MONTHS, closing_date_from_month,
                                     historical_closing_months, parse_closing_month,
                                     rolling_closing_months)
from opencell.cutoff.registry import ACTIONS, register_renderer
from opencell.ui import theme
from opencell.ui.cutoff_timing import render_processing_time, timed_processing
from opencell.ui.pennylane_publish import render_publish_panel
from opencell.ui.pages.cut_off_fae import render_fae
from opencell.ui.fae_runtime import load_fae_renderer
render_fae_ledger = load_fae_renderer()
from opencell.ui.pages.cut_off_fae import render_fae
from opencell.ui.pages.cut_off_pca import render_pca
from opencell.ui.pages.cut_off_aae import render_aae
from opencell.ui.pages.cut_off_cca import render_cca
from opencell.ui.pages.cut_off_fnp import render_fnp
from opencell.ui.modules import BY_KEY

# Le registre reste indépendant de Streamlit ; le renderer est injecté au
# chargement de la page afin que l'action CCA soit aussi découvrable par les
# composants qui consomment le registre.
register_renderer("CCA", render_cca)
register_renderer("FNP", render_fnp)


def _closing_month():
    """Clôture propre au cut-off, initialisée depuis la facturation si disponible."""
    key = "cutoff_closing_month"
    previous = st.session_state.get("closing_month") or (st.session_state.get("forecast") or {}).get("metadata", {}).get("closing_month")
    rolling = rolling_closing_months()
    if key not in st.session_state:
        try:
            year, month = parse_closing_month(previous)
            previous = f"{year:04d}-{month:02d}"
        except ValueError:
            previous = ""
        st.session_state[key] = previous
        if previous and previous not in rolling:
            st.session_state[key] = OLDER_MONTHS
            st.session_state.setdefault("cutoff_historical_month", previous)
    selected = st.selectbox(
        "Mois de clôture", ["", *rolling, OLDER_MONTHS], key=key, persist_state="session",
        format_func=lambda value: ("Mois antérieur…" if value == OLDER_MONTHS else
                                    (f"{value[5:]}/{value[:4]}" if value else "À préciser")),
        help="La liste couvre l'année précédente, l'année courante et l'année suivante. « Mois antérieur… » ouvre les périodes plus anciennes.",
    )
    if selected == OLDER_MONTHS:
        old = st.selectbox("Mois antérieur", historical_closing_months(),
                           key="cutoff_historical_month",
                           format_func=lambda value: f"{value[5:]}/{value[:4]}")
        st.session_state["cutoff_closing_month_value"] = old
        return old
    st.session_state["cutoff_closing_month_value"] = selected
    return selected


def _render_preparation(code: str, label: str) -> None:
    st.subheader(f"{code} — {label}", anchor=False)
    st.info(f"Le traitement {code} est en préparation.", icon=":material/construction:")


def _map_fae_ledger_lines(rows) -> tuple[pd.DataFrame, list[str], dict[str, int]]:
    """Mappe exclusivement Ledger Entry Lines vers la grille FAE."""
    normalized = normalize_ledger_entry_lines(rows)
    mapped = []
    for row in normalized.normalized_rows:
        mapped.append({
            "Client": row.get("FAE_Client", ""),
            "Libellé facture": row.get("FAE_Label", ""),
            "Montant HT": row.get("FAE_Amount_HT"),
            "Code analytique": row.get("FAE_Analytic_Code", ""),
            "TVA %": "",
            "N° compte": row.get("FAE_Account", ""),
            # La date comptable n'est pas une date de service : elle n'est pas
            # recopiée automatiquement dans les bornes de période FAE.
            "Date début": None, "Date fin": None,
            "Source": f"Ledger Entry Lines : {row.get('FAE_Line_ID', '')}",
            "Ligne fichier": row.get("FAE_Line_ID", ""),
            "FAE_Billing_Status": row.get("FAE_Billing_Status"),
        })
    warnings = list(normalized.warnings)
    if normalized.validation_rows:
        warnings.append(f"{len(normalized.validation_rows)} ligne(s) FAE sans preuve de non-facturation restent à valider.")
    counts = {"lines": len(rows), "normalized": len(normalized.normalized_rows),
              "duplicates": len(normalized.duplicate_rows), "excluded": len(normalized.excluded_rows),
              "to_validate": len(normalized.validation_rows)}
    return pd.DataFrame(mapped), warnings, counts


def _render_pca_loading_report(report):
    st.caption(f"Factures clients analysées : {report['processed']} / {report['customers']} — restantes : {report['pending']}")
    st.caption(f"Factures dont les lignes sont reprises du cache : {report.get('cached_invoices', 0)}. Le classement PCA est recalculé pour la clôture choisie.")
    if report.get('sync_notice'):
        st.caption(report['sync_notice'])
    if report.get('expired_excluded'):
        st.caption(f"{report['expired_excluded']} ligne(s) avec période terminée : exclues du PCA à cette clôture.")
    selection = report.get('invoice_number_filter')
    if selection:
        st.caption(f"Préfiltre {selection['month']} : {selection['examined']} en-têtes lus, "
                   f"{selection['retained']} retenus, {selection['outside_month']} hors mois. "
                   "Seules les factures retenues font l’objet d’une lecture détaillée.")
        if selection['unrecognized']:
            with st.expander(f"Numéros non reconnus — {len(selection['unrecognized'])}", expanded=False):
                st.dataframe(pd.DataFrame(selection['unrecognized']), hide_index=True, width="stretch")
    if report['pending']:
        st.warning("Lecture PCA interrompue. Aucun résultat partiel n’est chargé ; reprenez après correction de l’erreur.")
    if report.get('errors'):
        st.error("Lecture des lignes ou du référentiel clients incomplète : consultez les erreurs techniques.")
    table = quarantine_table(report)
    if not report['pending']:
        status = st.success if report.get('eligible', 0) else st.info
        status(f"Extraction terminée : {report.get('eligible', 0)} ligne(s) PCA valide(s), "
                   f"{report.get('monthly_excluded', 0)} mensuelle(s) exclue(s), "
                   f"{len(table)} ligne(s) en quarantaine.")
    if report.get('stopped_reason'):
        st.error(report['stopped_reason'])
    if not table.empty:
        from opencell.integrations.pennylane.pca_loading import pca_period_diagnostic
        st.dataframe(pca_period_diagnostic(report), hide_index=True, use_container_width=True)
        st.caption("Période manquante : classification impossible. Ne pas déduire la durée du numéro de facture ni du montant.")
        with st.expander(f"Quarantaine — {len(table)} ligne(s) à vérifier", expanded=False):
            st.dataframe(table, hide_index=True, use_container_width=True)
            st.dataframe(table.groupby('Motif', dropna=False).size().rename('Nombre de lignes').reset_index(),
                         hide_index=True, use_container_width=True)
    if report.get('expired'):
        with st.expander(f"Périodes terminées — {len(report['expired'])} ligne(s)", expanded=False):
            st.dataframe(pd.DataFrame(report['expired']).drop(columns=['source'], errors='ignore'),
                         hide_index=True, use_container_width=True)
    if report.get('analytic_issues'):
        with st.expander(f"Codes analytiques manquants — {len(report['analytic_issues'])} ligne(s)", expanded=False):
            st.caption("Avertissement non bloquant : aucune valeur n’est déduite du seul nom du client.")
            st.dataframe(pd.DataFrame(report['analytic_issues']), hide_index=True, use_container_width=True)
    with st.expander("Rapport technique et avertissements", expanded=False):
        st.json(report, expanded=False)


def _render_pennylane_extract(code: str, closing_date, *, fae_source_date=None) -> None:
    """Extrait en lecture seule et charge la grille du module sélectionné."""
    if code == "FAE":
        render_fae_ledger(closing_date, shared_grid=True, source_closing_date=fae_source_date)
        return
    if code == "PCA":
        selection = (closing_date.isoformat(), st.session_state.get('pca_invoice_start_year', closing_date.year))
        if st.session_state.get("pca_extract_selection") != selection:
            # Le cache des détails reste réutilisable ; la reprise et le rapport
            # d'une autre clôture ne doivent pas piloter la nouvelle extraction.
            for key in ("pca_loading_audit", "pca_loading_pending", "pca_loading_context",
                        "pca_loading_snapshot", "pca_loading_state", "pca_reused_details"):
                st.session_state.pop(key, None)
            st.session_state["pca_extract_selection"] = selection
            st.session_state["cutoff_pca_validated"] = False
            st.session_state["cutoff_pca_export_allowed"] = False
    with st.container(border=True):
        st.markdown("**Pennylane — extraction lecture seule**")
        st.caption("Le bouton charge les données dans Opencell. Il ne crée aucune écriture dans Pennylane.")
        # Toujours afficher l'action avant le rapport de l'extraction précédente.
        fresh = st.button("Extraire depuis Pennylane", key="pennylane_extract", icon=":material/download:")
        resume = False
        force_details = False
        if code == "PCA":
            force_details = st.checkbox("Relire tous les détails Pennylane (ignorer le cache)", key="pca_force_details")
            st.caption("Les en-têtes sont relus à chaque extraction. Un index local réutilise les détails inchangés, avec vérification des modifications et relecture complète au plus tard après 24 h. Après une correction, vous pouvez forcer la relecture.")
            audit_slot = st.empty()
            audit = st.session_state.get("pca_loading_audit")
            if audit and not fresh:
                with audit_slot.container():
                    with st.expander("Dernier rapport d’extraction PCA", expanded=False):
                        _render_pca_loading_report(audit)
            if st.session_state.get("pca_loading_pending", False):
                resume = st.button("Réessayer après interruption", key="pca_resume")
        if not (fresh or resume):
            render_processing_time("cutoff_pennylane_extract_seconds")
            return
        try:
            with timed_processing(
                "cutoff_pennylane_extract_seconds",
                f"Extraction et chargement des données {code} depuis Pennylane…",
            ):
                settings = load_settings(env_file=".env")
                # La page interactive ne doit pas rester bloquée sur une
                # série d'endpoints détail indisponibles.
                client = PennylaneClient(settings, timeout=10.0, max_retries=0)
                period_start = closing_date.replace(day=1).isoformat()
                period_end = closing_date.isoformat()
                invoice_year = int(st.session_state.get('pca_invoice_start_year', closing_date.year))
                invoice_start = f'{invoice_year:04d}-01-01'
                number_month = None  # Le mois d'émission ne détermine pas le PCA restant à la clôture.
                if code == "FAE":
                    # La FAE ne lit jamais Customer invoice : sa source est
                    # Ledger Entry Lines exclusivement.
                    snapshot = LedgerEntryLinesSnapshotExtractor(client).extract(
                        company_id=str(settings.company_id or ""), period_start=period_start, period_end=period_end,
                    )
                    issues = snapshot.issues
                    raw_types = Counter({"ledger_entry_line": snapshot.row_count})
                    mapped_types = Counter({"FAE": snapshot.row_count})
                    source_documents = snapshot.rows
                else:
                    if code == "PCA" and resume:
                        context = (settings.company_id, closing_date.isoformat(), invoice_year, number_month)
                        if st.session_state.get("pca_loading_context") != context:
                            st.warning("Société, clôture ou périmètre modifié : relancez une nouvelle extraction.")
                            return
                        snapshot = st.session_state["pca_loading_snapshot"]
                        issues = snapshot.issues
                    else:
                        extraction_options = ({'customer_invoice_start_date': invoice_start,
                                               'customers_only': True, 'customer_invoice_number_month': number_month} if code == 'PCA' else {})
                        snapshot, issues = PennylaneExtractor(client).extract(
                            period_start=period_start, period_end=period_end, **extraction_options,
                        )
                        if code == "PCA":
                            st.session_state["pca_loading_snapshot"] = snapshot
                            from opencell.integrations.pennylane.pca_read_cache import prepare_cache, read_disk_cache, unchanged_invoice_ids
                            namespace = str(getattr(settings, 'base_url', ''))
                            previous_cache = st.session_state.get("pca_details_cache")
                            if (not previous_cache or previous_cache.get('company_id') != str(settings.company_id)
                                    or st.session_state.get('pca_cache_namespace') != namespace):
                                previous_cache = read_disk_cache(settings.company_id, namespace)
                            unchanged, sync_notice = (set(), 'Relecture complète demandée.') if force_details else unchanged_invoice_ids(client, snapshot.documents, previous_cache)
                            cached_state, reused = prepare_cache(snapshot.documents, previous_cache,
                                settings.company_id, force=force_details, verified_unchanged=unchanged)
                            st.session_state['pca_sync_notice'] = sync_notice
                            st.session_state["pca_loading_state"] = cached_state
                            st.session_state["pca_reused_details"] = reused
                            st.session_state["pca_loading_context"] = (settings.company_id, closing_date.isoformat(), invoice_year, number_month)
                    raw_types = Counter(str(document.document_type or "(vide)") for document in snapshot.documents)
                    mapped_types = Counter((target_type(document) or "non reconnu") for document in snapshot.documents)
                    source_documents = snapshot.documents
                st.session_state["pennylane_last_snapshot"] = snapshot
                st.session_state["pennylane_last_extract"] = {
                    "code": code,
                    "documents": len(source_documents),
                    "types": dict(raw_types),
                    "mapped_types": dict(mapped_types),
                    "issues": len(issues),
                }
                if code == "FAE":
                    rows, warnings, fae_counts = _map_fae_ledger_lines(source_documents)
                    pca_counts = None
                elif code == "PCA":
                    # Le PCA est déterminé au niveau ligne, jamais par le type
                    # générique customer_invoice du document.
                    progress_bar = st.progress(0.0, text="Lecture automatique des factures et de leurs lignes…")
                    for detailed_documents, state, progress in load_all_batches(
                            client, snapshot.documents, st.session_state.get("pca_loading_state"), closing_date=closing_date):
                        # Sauvegarde après chaque lot ; aucun clic entre deux lots.
                        st.session_state["pca_loading_state"] = state
                        st.session_state["pca_loading_pending"] = bool(progress["pending"])
                        fraction = progress['processed'] / max(progress['customers'], 1)
                        progress_bar.progress(fraction, text=(
                            f"{progress['processed']} / {progress['customers']} factures analysées — "
                            f"{progress['total_requests']} appels effectués"))
                    progress_bar.empty()
                    from opencell.integrations.pennylane.pca_read_cache import stamp_cache
                    st.session_state["pca_details_cache"] = stamp_cache(snapshot.documents, state)
                    st.session_state["pca_cache_namespace"] = str(getattr(settings, "base_url", ""))
                    if not progress['pending'] and not progress.get('stopped_reason'):
                        from opencell.integrations.pennylane.pca_read_cache import save_disk_cache
                        try:
                            save_disk_cache(st.session_state['pca_details_cache'], str(getattr(settings, 'base_url', '')))
                        except (OSError, TypeError, ValueError):
                            st.warning("Index local non enregistré : cache de session conservé, prochaine ouverture potentiellement plus lente.")
                    rows, warnings, pca_counts, audit = map_lines(detailed_documents, closing_date)
                    errors = {key: value["error"] for key, value in state["invoices"].items() if value.get("error")}
                    report = {**progress, **pca_counts, "errors": errors, "warnings": warnings, **audit,
                              "invoice_number_filter": snapshot.raw_payload.get("invoice_number_filter"),
                              "cached_invoices": st.session_state.get("pca_reused_details", 0),
                              "sync_notice": st.session_state.get("pca_sync_notice", "")}
                    st.session_state["pca_loading_audit"] = report
                    with audit_slot.container():
                        _render_pca_loading_report(report)
                    if progress["pending"]:
                        # Le prochain affichage propose seulement une reprise sur erreur.
                        st.rerun()
                        return
                    mapped_types = Counter({"PCA": pca_counts["eligible"], "mensuel_exclu": pca_counts["monthly_excluded"],
                                            "quarantaine": pca_counts["quarantine"], "période_terminée": pca_counts["expired_excluded"]})
                else:
                    rows, warnings = map_documents(source_documents, code, closing_date=closing_date)
                    pca_counts = None
                if rows.empty:
                    raw_summary = ", ".join(f"{name}: {count}" for name, count in sorted(raw_types.items())) or "aucun document"
                    mapped_summary = ", ".join(f"{name}: {count}" for name, count in sorted(mapped_types.items())) or "aucun type reconnu"
                    guidance = "Vérifiez la période et le type de document Pennylane."
                    if code == "FAE":
                        guidance = (
                            f"La source Ledger Entry Lines contient {fae_counts['lines']} ligne(s), "
                            f"dont {fae_counts['duplicates']} doublon(s), {fae_counts['excluded']} exclue(s) "
                            f"et {fae_counts['to_validate']} à valider. Aucune ligne FAE publiable n'est disponible."
                        )
                    elif code == "PCA" and pca_counts is not None:
                        guidance = (
                            f"Factures clients analysées : {progress['processed']}. Lignes reçues : {pca_counts['lines']}. "
                            f"{pca_counts['monthly_excluded']} mensuelle(s) exclue(s), "
                            f"{pca_counts['quarantine']} en quarantaine. "
                            "Ces compteurs portent sur les lignes reçues, pas sur toutes les factures clients. Consultez le rapport de lecture ci-dessus."
                        )
                    elif code in {"PCA", "AAE"} and mapped_types.get("FAE", 0):
                        guidance = (
                            f"Les pièces reçues sont classées FAE ({mapped_types['FAE']}). "
                            f"Pour {code}, Pennylane doit fournir des pièces explicitement "
                            f"{ 'de crédit/avoir' if code == 'AAE' else 'différées/prépayées' } "
                            "ou un module de cut-off correspondant."
                        )
                    if code == "PCA":
                        from opencell.integrations.pennylane.pca_loading import pca_empty_message
                        st.warning(pca_empty_message(pca_counts, closing_date))
                        st.caption("Aucune ligne ajoutée à la grille. Une saisie ou un import existant reste conservé.")
                        render_processing_time("cutoff_pennylane_extract_seconds")
                        return
                    st.warning(
                        f"Extraction réussie, mais aucune pièce {code} compatible n’a été trouvée. "
                        f"Documents/lignes reçus : {len(source_documents)}. Types reçus : {raw_summary}. "
                        f"Mapping détecté : {mapped_summary}. {guidance}"
                    )
                    if code == "PCA" and warnings:
                        st.caption("Les avertissements figurent dans le rapport technique ci-dessus.")
                    render_processing_time("cutoff_pennylane_extract_seconds")
                    return
                templates = {"FAE": empty_fae_frame, "PCA": empty_pca_frame,
                             "AAE": empty_aae_frame, "CCA": empty_cca_frame,
                             "FNP": empty_fnp_frame}
                template = templates[code]()
                # Le mapper ne remplit que les champs disponibles ; le schéma
                # complet de la grille reste la source de vérité de l'UI.
                rows = rows.reindex(columns=template.columns)
                state_key = f"cutoff_{code.lower()}_rows"
                version_key = f"cutoff_{code.lower()}_editor_version"
                st.session_state[state_key] = rows.reset_index(drop=True)
                st.session_state[version_key] = st.session_state.get(version_key, 0) + 1
                st.session_state[f"cutoff_{code.lower()}_validated"] = False
                st.session_state["pennylane_last_extract"] = {
                    **st.session_state["pennylane_last_extract"],
                    "rows": len(rows), "warnings": warnings,
                }
                st.success(f"Extraction Pennylane réussie : {len(rows)} ligne(s) {code} chargée(s) dans la grille.")
                for issue in issues:
                    st.warning(issue.message)
                for warning in warnings:
                    st.warning(warning)
                st.rerun()
        except Exception as exc:
            st.error(f"Extraction Pennylane impossible : {exc}", icon=":material/error:")
        render_processing_time("cutoff_pennylane_extract_seconds")


def render() -> None:
    module = BY_KEY["cut_off"]
    theme.hero(module.title, module.summary)
    closing_month = _closing_month()
    if not closing_month:
        st.info("Choisissez le mois de clôture ci-dessus pour accéder aux écritures PCA, FAE, AAE, CCA et FNP.", icon=":material/event:")
        return
    try:
        year, month = parse_closing_month(closing_month)
        closing_date = closing_date_from_month(year, month)
    except ValueError as exc:
        st.error(str(exc), icon=":material/error:")
        return
    st.caption(f"Mois de clôture : {month:02d}/{year} — Date de clôture : {closing_date:%d/%m/%Y}")
    if st.session_state.get("forecast"):
        st.caption("La base de facturation est générée et disponible pour le cut-off.")
    st.session_state.setdefault("cutoff_active_action", "PCA")
    current = st.session_state["cutoff_active_action"]
    if current == 'PCA':
        st.number_input("Factures PCA à partir de l’année", min_value=1900, max_value=9999,
                        value=year, step=1, format="%d", key="pca_invoice_start_year")
        st.caption("Recherche sans restriction au mois du numéro de facture. Choisissez une année assez ancienne pour inclure les contrats pluriannuels encore en cours ; le solde PCA est calculé à la clôture choisie.")
    columns = st.columns(len(ACTIONS))
    for column, item in zip(columns, ACTIONS):
        with column:
            if st.button(f"{item.code} — {item.label}", key=f"cutoff_action_{item.code}",
                         type="primary" if current == item.code else "secondary", width="stretch"):
                st.session_state["cutoff_active_action"] = item.code
                st.rerun()
    current = st.session_state["cutoff_active_action"]
    fae_source_date = None
    if current == "FAE":
        from opencell.ui.fae_shared_state import activate_month, next_fae_closing
        mode = st.radio("Travail FAE", ["Préparer le mois suivant", "Consulter la clôture sélectionnée"], key="fae_work_mode", horizontal=True)
        if mode == "Préparer le mois suivant":
            fae_source_date = closing_date
            closing_date = next_fae_closing(closing_date)
            st.info(f"Clôture de référence : {fae_source_date:%d/%m/%Y} · FAE à créer : {closing_date:%m/%Y} · Date comptable : {closing_date:%d/%m/%Y}")
        activate_month(closing_date)
    # Une seule grille : extraction, import et saisie sont des moyens d'alimentation.
    _render_pennylane_extract(current, closing_date, fae_source_date=fae_source_date)
    if current == "FAE":
        render_fae(closing_date)
    elif current == "PCA":
        render_pca(closing_date)
    elif current == "AAE":
        render_aae(closing_date)
    elif current == "CCA":
        render_cca(closing_date)
    elif current == "FNP":
        render_fnp(closing_date)
    else:
        selected = next(item for item in ACTIONS if item.code == current)
        _render_preparation(selected.code, selected.label)
    render_publish_panel(current, closing_date)
    if st.button("Retour à la base de facturation", key="back_to_billing", icon=":material/arrow_back:"):
        st.switch_page("opencell/ui/pages/billing.py")


render()
