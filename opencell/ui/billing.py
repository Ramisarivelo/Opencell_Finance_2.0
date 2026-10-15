"""Page Base de facturation. Aucun calcul métier ici.

Le parcours suit quatre étapes (charger, contrôler, paramétrer, générer et exporter),
rappelées dans l'en-tête de page : chaque étape y affiche son état et mène à sa
section. Les résultats lourds sont calculés une fois par génération et conservés
en session ; les classeurs secondaires ne sont produits qu'au clic. Les fichiers
importés et les paramètres restent en session quand on change de module.
"""
from hashlib import sha256
import json

import pandas as pd
import streamlit as st

from ..billing import scenarios as scenario_table
from ..billing.workflow import (read_upload, read_referential, default_referential, generate,
                                create_download, create_scenario_download, create_filtered_download,
                                create_recap_download, issue_table, decision_table, safe_csv)
from ..billing.resources import referential_path, referential_template
from ..billing.powerbi_payments import load_payment_snapshot
from ..billing.payment_history import read_payment_history
from ..export.excel import preview_frames, recap_frames
from opencell.cutoff.closing import OLDER_MONTHS, historical_closing_months, rolling_closing_months
from . import theme
from .format import fr_number, fr_size, plural
from .modules import HOME

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
STEPS = (("Charger le MRR", "charger-le-mrr"), ("Contrôler les données", "controler-les-donnees"),
         ("Paramétrer", "parametrer"), ("Générer et exporter", "generer-et-exporter"))
NATURE_LABELS = {"Closing": "License", "Professional Services": "Services"}  # libellés du tableau MRR par mois
UNSET_CLOSING = ""  # option « À préciser » du mois de clôture
SOURCE_UPLOAD = "Importer mon MRR"
SOURCE_CREATE = "Créer mon MRR"
SOURCE_MRR_INPUT = "Utiliser mon MRR Input validé"
SCENARIOS = {"BC": "Base case", "MC": "Mid case", "WC": "Worst case"}
RESULT_KEYS = ("forecast", "excel_bytes", "generation_fingerprint", "results_cache")
FILTERS = ("End customer", "Long code", "Project", "Deal status", "Sales status")
SETTLED = {"READY", "NO_AMOUNT", "NOT_DUE"}
STATUS_LABELS = {"INCOMPLETE": "Avec alerte", "BLOCKED": "Bloquée", "REJECTED": "Rejetée"}
PREVIEW_ROWS = 200
DECISION_ROWS = 500

from .mrr_creator import render_mrr_creator as _render_mrr_creator


class Progress:
    """État des quatre étapes, affiché dans l'en-tête de page en fin de rendu."""

    def __init__(self):
        self.items = [[label, "todo", "", anchor] for label, anchor in STEPS]
        self.items[0][1] = "current"

    def set(self, index, state, detail=""):
        self.items[index][1:3] = [state, detail]
        if state == "done" and index + 1 < len(self.items) and self.items[index + 1][1] == "todo":
            self.items[index + 1][1] = "current"

    def render(self, slot):
        slot.markdown(theme.stepper(self.items), unsafe_allow_html=True)


def render():
    """Page Base de facturation : en-tête d'étapes, puis les quatre sections."""
    theme.hero(HOME.title, HOME.summary)
    progress = Progress()
    with st.container(key="stepper"):
        slot = st.empty()
    try:
        loaded = load_step(progress)
        if loaded is None:
            return
        content, name, reader, digest = loaded
        if not check_step(progress, reader):
            return
        settings = settings_step(progress, reader, digest)
        results_step(progress, reader, settings)
    finally:
        progress.render(slot)


# --------------------------------------------------------------------- étape 1

def load_step(progress):
    with st.container(key="step-load"):
        st.subheader("Charger le MRR", anchor=STEPS[0][1])
    sources = [SOURCE_UPLOAD, SOURCE_CREATE, SOURCE_MRR_INPUT]
    # Une ancienne session peut encore avoir sélectionné le fichier d'exemple.
    if st.session_state.get("source_mode", SOURCE_UPLOAD) not in sources:
        st.session_state.source_mode = SOURCE_UPLOAD
    source = st.radio("Source du fichier", sources, horizontal=True,
                      key="source_mode", label_visibility="collapsed", persist_state="session")
    content = name = None
    kept = False
    is_create = source == SOURCE_CREATE or str(source).startswith("Créer mon MRR") or str(source).startswith("Cr�er mon MRR")
    if source == SOURCE_MRR_INPUT:
        reader = st.session_state.get("mrr_input_billing_reader")
        if reader is None:
            st.info("Validez puis transférez d'abord une version dans Créer / gérer mon MRR.", icon=":material/info:")
            progress.set(0, "error", "MRR Input non transféré")
            return None
        progress.set(0, "done", "MRR Input validé")
        st.session_state.mrr_name = "MRR Input validé"
        return b"", "MRR Input validé", reader, reader["metadata"].get("source_sha256", "")
    if is_create:
        reader = _render_mrr_creator()
        if reader is None:
            progress.set(0, "current", "Création du MRR")
            return None
        progress.set(0, "done", "MRR créé dans Opencell")
        st.session_state.mrr_name = "MRR créé dans Opencell"
        return b"", "MRR créé dans Opencell", reader, reader["metadata"]["source_sha256"]
    upload = st.file_uploader("Fichier MRR (.xlsx, 30 Mo maximum)", type=["xlsx"], key="mrr_upload")
    if upload is not None:
        content, name = upload.getvalue(), upload.name
        st.session_state.mrr_file = (name, content)
    elif st.session_state.get("mrr_file"):
        # Le champ d'import se vide quand on change de module : le fichier reste en session.
        name, content = st.session_state.mrr_file
        kept = True
    if content is None:
        st.markdown('<p class="oc-muted">Le classeur attendu contient une feuille par scénario '
                    "(BaseCase, MidCase ; WorstCase facultatif) et, si possible, une feuille Recap.</p>", unsafe_allow_html=True)
        return None
    digest = sha256(content).hexdigest()
    if st.session_state.get("mrr_digest") != digest:
        # Nouveau fichier : la clôture mémorisée ne doit jamais être reprise d'un fichier précédent.
        for key in ("reader", "mrr_digest", "closing_month", *RESULT_KEYS):
            st.session_state.pop(key, None)
        with st.spinner("Lecture et contrôle du fichier…", show_time=True):
            try:
                st.session_state.reader = read_upload(content, name)
            except ValueError as exc:
                st.session_state.pop("mrr_file", None)
                st.error(f"Le fichier MRR ne peut pas être traité : {exc}", icon=":material/error:")
                progress.set(0, "error", name)
                return None
        st.session_state.mrr_digest = digest
    st.session_state.mrr_name = name
    reader = st.session_state.reader
    facts = [f"MRR {reader['metadata'].get('format', 'v2')}", fr_size(len(content)),
             plural(len(reader.get("raw_data", [])), "ligne") + " source"]
    if kept:
        facts.append("conservé pour la session : importez un autre fichier pour le remplacer")
    theme.file_summary(name, facts)
    progress.set(0, "done", name)
    return content, name, reader, digest


# --------------------------------------------------------------------- étape 2

def check_step(progress, reader):
    with st.container(key="step-check"):
        st.subheader("Contrôler les données", anchor=STEPS[1][1])
        if reader["errors"]:
            count = sum(issue.get("count", 1) for issue in reader["errors"])
            st.error(f"{plural(count, 'anomalie bloquante')} : corrigez le MRR puis réimportez-le.",
                     icon=":material/error:")
            errors_view = issue_table(reader["errors"])
            st.dataframe(errors_view, hide_index=True, width="stretch")
            with st.expander("Causes et actions à effectuer", expanded=True):
                for issue in reader["errors"]:
                    st.markdown(f"**{issue.get('sheet') or 'Classeur'}** · {issue['code']}")
                    st.write(issue["message"])
            st.download_button("Télécharger les erreurs du MRR", safe_csv(errors_view), file_name="Erreurs_MRR.csv",
                               mime="text/csv", key="download_mrr_errors", icon=":material/download:")
            progress.set(1, "error", plural(count, "anomalie"))
            return False
        st.success("Structure valide", icon=":material/check_circle:")
        data = reader["data"]
        with st.container(key="kpis"):
            a, b, c = st.columns(3)
            a.metric("Clients", fr_number(data.end_customer.nunique(), 0))
            b.metric("Projets", fr_number(data.project_code.nunique(), 0))
            codes = scenario_table.ordered(data.scenario.unique())
            c.metric(f"Scénarios {', '.join(codes)}", len(codes))
        warnings = reader["warnings"]
        if warnings:
            with st.expander(f"{plural(len(warnings), 'groupe')} d’avertissements à consulter",
                             icon=":material/warning:"):
                st.caption("Ces points n’empêchent pas la génération. La colonne Source indique les cellules concernées.")
                st.dataframe(issue_table(warnings), hide_index=True, width="stretch")
        with st.expander("Consulter le MRR par mois", icon=":material/calendar_month:"):
            period = st.selectbox("Mois", sorted(data.period.unique()), key="mrr_period", persist_state="session",
                                  format_func=lambda v: pd.Timestamp(v).strftime("%m/%Y"))
            selected = data.loc[(data.period == period) & data.source_block.isin(["Closing", "Professional Services"])]
            totals = selected.groupby(["scenario", "source_block"], as_index=False).amount.sum()
            totals.columns = ["Scénario", "Nature", "Montant du mois (EUR)"]
            totals["Nature"] = totals["Nature"].map(NATURE_LABELS).fillna(totals["Nature"])
            st.dataframe(totals, hide_index=True, width="stretch",
                         column_config={"Montant du mois (EUR)": st.column_config.NumberColumn(format="%.2f")})
            modes = ", ".join(sorted(data.billing_mode.dropna().unique())) or "aucune"
            st.caption(f"License = Closing MRR du mois, un stock mensuel qui ne s’additionne pas aux mouvements. "
                       f"Services = Professional services. Périodicités : {modes}.")
        progress.set(1, "done", plural(len(warnings), "avertissement") if warnings else "Aucune anomalie")
        return True


# --------------------------------------------------------------------- étape 3

def settings_step(progress, reader, digest):
    with st.container(key="step-settings"):
        st.subheader("Paramétrer", anchor=STEPS[2][1])
        data = reader["data"]
        months = sorted({pd.Timestamp(v).strftime("%Y-%m") for v in data["period"].dropna()})
        detected = (reader["metadata"].get("closing_month") or "")[:7]
        source = reader["metadata"].get("closing_source")
        left, right = st.columns([1, 1], gap="large")
        with left:
            closing_month = None
            if months:
                # Le dernier mois du MRR ne laisserait aucune période à générer. Sans détection, « À préciser »
                # est proposé : aucun mois n'est choisi à la place de l'utilisateur.
                regular = sorted(set(rolling_closing_months()) | set(months[:-1] or months) | ({detected} if detected else set()))
                options = ([UNSET_CLOSING] if not detected else []) + regular + [OLDER_MONTHS]
                initial = detected if detected in options else (OLDER_MONTHS if detected else UNSET_CLOSING)
                st.selectbox("Mois de clôture", options, key="closing_month", persist_state="session",
                             index=options.index(initial),
                             format_func=lambda v: "À préciser" if v == UNSET_CLOSING else (
                                 "Mois antérieur…" if v == OLDER_MONTHS else
                                 pd.Timestamp(v).strftime("%m/%Y") + (f" ({source})" if v == detected and source else "")),
                             help="Seules les périodes postérieures à ce mois sont générées. Lu dans le Summary, sinon dans le préfixe des "
                                  "feuilles (v2 : 2608_BaseCase = 08/2026) ou dans le nom du fichier "
                                  "(20260831_… = 08/2026) ; modifiable ici.")
                selected_month = st.session_state.get("closing_month") or None
                if selected_month == OLDER_MONTHS:
                    closing_month = st.selectbox("Mois antérieur", historical_closing_months(),
                                                 key="closing_historical_month",
                                                 format_func=lambda v: pd.Timestamp(v).strftime("%m/%Y"))
                else:
                    closing_month = selected_month
                if not closing_month:
                    st.caption(":orange[:material/event_busy:] Mois de clôture introuvable dans le fichier : "
                               "le choisir pour activer la génération.")
            ht_mode = st.checkbox("Mode HT : garder les lignes dont la TVA, le client facturé ou le délai est inconnu",
                                  value=True, key="ht_mode", persist_state="session",
                                  help="Les lignes concernées restent signalées dans les alertes. "
                                       "En mode strict, elles bloquent l’export.")
        with right:
            reference = forecast_referential()
            payments = payment_history()
        with st.expander("Règles appliquées", icon=":material/gavel:"):
            theme.bullet_list([
                "Montant du mois : Closing MRR de la ligne. Sales status par exercice civil : Carry-over = Closing "
                "de décembre N-1, New, Upsell, Downsell et Churn = mouvements cumulés depuis janvier.",
                "Un mouvement compensé entre lignes d’un même client (reclassement) reste en Carry-over.",
                "Mensuel : facture le 1er du mois. Trimestriel, semestriel, annuel : facture d’avance de 3, 6 ou "
                "12 mois de MRR, au jour de la date d’ancrage.",
                "Ancrage (MRR v2) : onglet Facturation du référentiel, puis Billing start date, puis Annual renewal "
                "date, puis 1er mois de MRR (avec alerte).",
                "Ancrage (MRR v6) : Start date du MRR, puis onglet Facturation (Format = v6, lignes sans Start date), "
                "puis 1er mois de MRR avec l’alerte « Start date à compléter dans la v6 ».",
                "TVA, client facturé et délai : référentiel. Délai absent : historique importé ou Power BI, avec alerte.",
                "Seules les périodes postérieures au mois de clôture sont générées.",
            ])
        fingerprint = sha256(json.dumps([digest, reference["hash"], ht_mode, closing_month,
                                         payments["hash"]], default=str).encode()).hexdigest()
        previous = st.session_state.get("generation_fingerprint")
        if previous and previous != fingerprint:
            for key in RESULT_KEYS:
                st.session_state.pop(key, None)
            st.caption(":orange[:material/refresh:] Les paramètres ont changé : relancez la génération.")
        clicked = st.button("Générer la base de facturation", type="primary", key="generate",
                            icon=":material/play_arrow:", disabled=not closing_month)
        progress.set(2, "done", "Mode HT" if ht_mode else "Mode strict")
        return dict(reference=reference, ht_mode=ht_mode, closing_month=closing_month, payments=payments,
                    fingerprint=fingerprint, clicked=clicked)


def payment_history():
    """Historique de paiement importé : remplace Power BI quand il est fourni."""
    empty = dict(snapshot=None, hash="")
    with st.expander("Historique de paiement (import manuel)", icon=":material/payments:"):
        upload = st.file_uploader("Export Fact_Revenue (.xlsx ou .csv, 100 Mo maximum)", type=["xlsx", "csv"],
                                  key="payments_upload",
                                  help="Colonnes nécessaires : End customer, Invoice date et Date paid.")
        if upload is None:
            if st.session_state.get("payments_snapshot") and st.session_state.get("payments_digest"):
                snapshot = st.session_state.payments_snapshot
                st.caption(f":material/check_circle: {snapshot['source_name']} conservé pour la session : "
                           f"{plural(snapshot['customers'], 'client')}, délai moyen global {snapshot['global_days']} jours.")
                return dict(snapshot=snapshot, hash=st.session_state.payments_digest)
            st.caption("Sans fichier, l’application interroge Power BI à la génération.")
            return empty
        content = upload.getvalue()
        digest = sha256(content).hexdigest()
        if st.session_state.get("payments_digest") != digest:
            st.session_state.pop("payments_snapshot", None)
            try:
                with st.spinner("Lecture de l’historique de paiement…", show_time=True):
                    st.session_state.payments_snapshot = read_payment_history(content, upload.name)
                st.session_state.payments_digest = digest
            except ValueError as exc:
                st.session_state.pop("payments_digest", None)
                st.error(f"L’historique de paiement est invalide : {exc}", icon=":material/error:")
                return empty
        snapshot = st.session_state.payments_snapshot
        st.caption(f":material/check_circle: {plural(snapshot['observations'], 'paiement')} retenu"
                   f"{'s' if snapshot['observations'] > 1 else ''} pour {plural(snapshot['customers'], 'client')}. "
                   f"Délai moyen global : {snapshot['global_days']} jours. Power BI ne sera pas interrogé.")
        if snapshot.get("unreadable_rows"):
            st.caption(f":orange[:material/warning:] {plural(snapshot['unreadable_rows'], 'ligne')} ignorée"
                       f"{'s' if snapshot['unreadable_rows'] > 1 else ''} : date illisible.")
        return dict(snapshot=snapshot, hash=digest)


def forecast_referential():
    """Référentiel Forecast : fichier importé, sinon fichier présent à l’emplacement configuré."""
    with st.expander("Référentiel Forecast", icon=":material/table_chart:"):
        upload = st.file_uploader("Référentiel (.xlsx)", type=["xlsx"], key="referentiel_upload",
                                  help="Onglets Clients, Sous-categories, Services, Hors MRR et Facturation.")
        referential, digest = None, ""
        if upload is not None:
            content = upload.getvalue()
            digest = sha256(content).hexdigest()
            if st.session_state.get("referential_digest") != digest:
                try:
                    st.session_state.referential = read_referential(content, upload.name)
                    st.session_state.referential_digest = digest
                    st.session_state.referential_imported = True
                except ValueError as exc:
                    st.session_state.pop("referential_digest", None)
                    st.error(f"Le référentiel est invalide : {exc}", icon=":material/error:")
                    digest = ""
            referential = st.session_state.get("referential") if digest else None
        elif st.session_state.get("referential_imported") and st.session_state.get("referential") is not None:
            # Référentiel importé plus tôt dans la session : conservé d'un module à l'autre.
            referential, digest = st.session_state.referential, st.session_state.referential_digest
        else:
            path = referential_path()
            if path is not None:
                digest = f"{path}|{path.stat().st_mtime_ns}"
                if st.session_state.get("referential_digest") != digest:
                    st.session_state.referential = default_referential()
                    st.session_state.referential_digest = digest
                referential = st.session_state.get("referential")
        if referential is None:
            st.caption(":orange[:material/warning:] Aucun référentiel : TVA, client facturé et délai restent vides, "
                       "et les régimes viennent du MRR seul.")
        else:
            st.caption(f":material/check_circle: {referential.source_name} : {plural(len(referential.customers), 'client')}, "
                       f"{plural(sum(len(v) for v in referential.billing.values()), 'régime')} de facturation, "
                       f"{plural(len(referential.services), 'projet')} Services, "
                       f"{plural(len(referential.extra_lines), 'ligne')} hors MRR.")
            for issue in referential.issues:
                if issue["severity"] == "ERROR":
                    st.error(issue["message"], icon=":material/error:")
                else:
                    st.caption(f":orange[:material/warning:] {issue['message']}")
        template = referential_template()
        if template.is_file():
            st.download_button("Modèle vide", template.read_bytes(), file_name="referentiel_forecast_modele.xlsx",
                               mime=XLSX, key="download_referentiel_modele", icon=":material/download:",
                               on_click="ignore")
        return dict(referential=referential, hash=digest)


# --------------------------------------------------------------------- étape 4

def run_generation(reader, settings):
    with st.spinner("Calcul des scénarios disponibles et contrôles…", show_time=True):
        snapshot = settings["payments"]["snapshot"] or load_payment_snapshot()
        st.session_state.payment_snapshot = snapshot
        delays = (snapshot["lookup"], snapshot["global_days"])
        try:
            forecast = generate(reader, settings["reference"]["referential"], closing=settings["closing_month"],
                                delays=delays, ht_mode=settings["ht_mode"])
        except (ValueError, TypeError, KeyError) as exc:
            for key in RESULT_KEYS:
                st.session_state.pop(key, None)
            st.error(f"Les paramètres de facturation sont invalides : {exc}", icon=":material/error:")
            return
        st.session_state.forecast = forecast
        st.session_state.generation_fingerprint = settings["fingerprint"]
        st.session_state.excel_bytes = None
        export_errors = []
        if forecast["metadata"]["complete"] and not forecast["errors"]:
            blob, export_errors = create_download(forecast)
            if not export_errors:
                st.session_state.excel_bytes = blob
        st.session_state.results_cache = dict(
            export_errors=export_errors, preview=preview_frames(forecast),
            decisions=decision_table(forecast), recap=recap_frames(reader))


def results_step(progress, reader, settings):
    if settings["clicked"]:
        run_generation(reader, settings)
    if "forecast" not in st.session_state or "results_cache" not in st.session_state:
        return
    forecast = st.session_state.forecast
    cache = st.session_state.results_cache
    decisions = cache["decisions"]
    pending = decisions.loc[~decisions.Statut.isin(SETTLED)].copy() if not decisions.empty else decisions
    if not pending.empty:
        pending["Statut"] = pending["Statut"].map(lambda value: STATUS_LABELS.get(value, value))
    blocking = int((pending["Statut"] != STATUS_LABELS["INCOMPLETE"]).sum()) if not pending.empty else 0
    blob = st.session_state.get("excel_bytes")
    rows = forecast["metadata"]["generated_rows"]
    with st.container(key="step-results"):
        st.subheader("Générer et exporter", anchor=STEPS[3][1])
        if blob is not None:
            st.success(f"Génération terminée : {plural(rows, 'ligne')} prête{'s' if rows > 1 else ''} à exporter.",
                       icon=":material/task_alt:")
            progress.set(3, "done", plural(rows, "ligne"))
        elif cache["export_errors"]:
            st.warning("Le calcul est terminé, mais la création du fichier Excel a échoué. "
                       "Le détail technique est indiqué ci-dessous.", icon=":material/lock:")
            progress.set(3, "current", "Erreur d'export Excel")
        else:
            st.warning("Les lignes disponibles sont visibles, mais l’export complet reste bloqué. "
                       "Consultez l’onglet Points à compléter.", icon=":material/lock:")
            progress.set(3, "current", "Export bloqué")
        if forecast["errors"]:
            st.dataframe(issue_table(forecast["errors"]), hide_index=True, width="stretch")
        if cache["export_errors"]:
            st.error("Le classeur Excel n’a pas pu être validé.", icon=":material/error:")
            st.dataframe(issue_table(cache["export_errors"]), hide_index=True, width="stretch")
        payment_note(st.session_state.get("payment_snapshot", {}))
        tabs = st.tabs([":material/table_view: Aperçu",
                        ":material/rule: Points à compléter" + (f" ({fr_number(blocking, 0)})" if blocking else ""),
                        ":material/summarize: Récapitulatif", ":material/download: Exports"])
        with tabs[0]:
            preview_panel(cache["preview"], {code: scenario_label(reader, code) for code in cache["preview"]})
        with tabs[1]:
            decisions_panel(pending, blocking)
        with tabs[2]:
            recap_panel(reader, cache["recap"])
        with tabs[3]:
            exports_panel(forecast, blob, decisions, {code: scenario_label(reader, code) for code in cache["preview"]})


def payment_note(snapshot):
    if snapshot.get("status") == "import":
        st.caption(f":material/upload_file: Délais de paiement calculés depuis {snapshot['source_name']} : "
                   f"{plural(snapshot['customers'], 'client')}, délai moyen global {snapshot['global_days']} jours.")
    elif snapshot.get("warning"):
        st.caption(f":orange[:material/cloud_off:] {snapshot['warning']}")
    elif snapshot.get("fetched_at"):
        st.caption(f":material/cloud_done: Historique de paiement Power BI consulté le {snapshot['fetched_at']} (UTC). "
                   f"Délai moyen global : {snapshot.get('global_days')} jours.")


@st.fragment
def preview_panel(preview, labels):
    """Filtres et aperçu : un changement de filtre ne relance que ce fragment."""
    columns = st.columns(len(FILTERS))
    selections = {}
    for widget, column in zip(columns, FILTERS):
        options = sorted({str(v) for frame in preview.values() if column in frame for v in frame[column].dropna().unique()})
        with widget:
            selections[column] = st.multiselect(column, options, key=f"filter_{column}", placeholder="Tous",
                                                persist_state="session")
    filtered = {}
    for scenario, frame in preview.items():
        mask = pd.Series(True, index=frame.index)
        for column, chosen in selections.items():
            if chosen and column in frame:
                mask &= frame[column].astype(str).isin(chosen)
        filtered[scenario] = frame.loc[mask]
    total = sum(len(frame) for frame in filtered.values())
    amount = sum(float(frame["Base Amount Ex VAT"].sum()) for frame in filtered.values()
                 if len(frame) and "Base Amount Ex VAT" in frame)
    a, b, c = st.columns([1, 1, 1], vertical_alignment="bottom")
    a.metric("Lignes après filtres", fr_number(total, 0))
    b.metric("Total HT filtré (EUR)", fr_number(amount))
    with c:
        st.download_button("Exporter cette vue", lambda: create_filtered_download(filtered)[0],
                           file_name="Forecast_filtre.xlsx", mime=XLSX, key="download_filtered",
                           icon=":material/filter_alt:", disabled=not total, on_click="ignore",
                           help="Même structure que le classeur complet, limitée aux lignes filtrées.")
    codes = list(preview)
    titles = [f"{labels.get(code, code)} · {fr_number(len(filtered.get(code, [])), 0)}" for code in codes]
    for tab, code in zip(st.tabs(titles), codes):
        with tab:
            frame = filtered.get(code, pd.DataFrame())
            if not len(frame):
                st.caption("Aucune ligne pour ce scénario avec les filtres actuels.")
                continue
            st.dataframe(frame.head(PREVIEW_ROWS), hide_index=True, width="stretch")
            if len(frame) > PREVIEW_ROWS:
                st.caption(f"Aperçu des {PREVIEW_ROWS} premières lignes sur {fr_number(len(frame), 0)}. "
                           "L’export contient toutes les lignes.")


def decisions_panel(pending, blocking):
    if pending.empty:
        st.markdown('<p class="oc-muted">Aucun point à compléter : toutes les décisions sont facturables '
                    "ou sans montant.</p>", unsafe_allow_html=True)
        return
    alerts = len(pending) - blocking
    st.markdown(f'<p class="oc-muted">{plural(blocking, "décision bloquante")} · '
                f'{plural(alerts, "ligne")} exportable{"s" if alerts > 1 else ""} avec alerte.</p>',
                unsafe_allow_html=True)
    summary = (pending.assign(Cause=pending["Motifs"].map(cause_label)).groupby("Cause", as_index=False).size()
               .rename(columns={"size": "Nombre"}).sort_values("Nombre", ascending=False))
    summary["Action"] = summary["Cause"].map(action_for)
    st.markdown("**Résumé par cause**")
    st.dataframe(summary, hide_index=True, width="stretch")
    st.markdown("**Détail**")
    a, b, c = st.columns([1, 1, 2])
    status = a.multiselect("Statut", sorted(pending["Statut"].dropna().unique()), key="decision_status",
                           placeholder="Tous", persist_state="session")
    scenario = b.multiselect("Scénario", sorted(pending["Scénario"].dropna().unique()), key="decision_scenario",
                             placeholder="Tous", persist_state="session")
    search = c.text_input("Rechercher un client, un projet ou un motif", key="decision_search",
                          placeholder="Ex. nom du client").strip().casefold()
    view = pending
    if status:
        view = view[view["Statut"].isin(status)]
    if scenario:
        view = view[view["Scénario"].isin(scenario)]
    if search:
        haystack = (view["Client"].astype(str) + " " + view["Projet"].astype(str) + " " + view["Motifs"].astype(str))
        view = view[haystack.str.casefold().str.contains(search, regex=False)]
    st.dataframe(view.head(DECISION_ROWS), hide_index=True, width="stretch")
    shown = min(len(view), DECISION_ROWS)
    st.caption(f"{fr_number(shown, 0)} ligne{'s' if shown > 1 else ''} affichée{'s' if shown > 1 else ''} "
               f"sur {fr_number(len(view), 0)}. Le fichier de diagnostics de l’onglet Exports contient toutes les décisions.")


def cause_label(message):
    return str(message).split(" | ")[0][:120] or "Cause non précisée"


def action_for(cause):
    text = str(cause).casefold()
    if "tva" in text or "tax" in text:
        return "Compléter le statut TVA du client."
    if "mouvement" in text or "align" in text or "opening" in text:
        return "Corriger les blocs MRR et réimporter le fichier."
    if "date" in text or "période" in text:
        return "Corriger la date ou la période dans le MRR."
    if "paiement" in text:
        return "Compléter les conditions de paiement du référentiel."
    return "Corriger la donnée indiquée puis régénérer."


def recap_panel(reader, frames):
    st.subheader(f"Récapitulatif — feuille {reader['recap'].get('sheet') or 'Recap'} du MRR", anchor=False)
    if not frames:
        st.markdown('<p class="oc-muted">Le MRR ne contient pas de feuille Summary (ou Recap) exploitable.</p>',
                    unsafe_allow_html=True)
        return
    names = reader["recap"]["scenarios"]
    a, b, c = st.columns([2, 1, 1], vertical_alignment="bottom")
    choice = a.selectbox("Scénario", list(frames), key="recap_scenario", persist_state="session",
                         format_func=lambda code: names.get(code, {}).get("name", code))
    b.download_button("Ce scénario", lambda: create_recap_download(reader["recap"], scenarios=[choice])[0] or b"",
                      file_name=f"Recap_{choice}.xlsx", mime=XLSX, key="download_recap_seul",
                      icon=":material/download:", on_click="ignore")
    c.download_button(f"Les {len(frames)} scénario{'s' if len(frames) > 1 else ''}",
                      lambda: create_recap_download(reader["recap"])[0] or b"",
                      file_name="Recap.xlsx", mime=XLSX, key="download_recap", icon=":material/download:",
                      on_click="ignore")
    st.dataframe(frames[choice], hide_index=True, width="stretch")
    st.caption("Montants en milliers d’euros (k€), repris de la feuille Summary (ou Recap) du MRR.")


def exports_panel(forecast, blob, decisions, labels):
    if blob is None:
        st.markdown('<p class="oc-muted">Les classeurs de facturation seront disponibles quand tous les points '
                    "bloquants seront résolus. Les diagnostics restent téléchargeables.</p>", unsafe_allow_html=True)
    codes = scenario_table.present(forecast)
    st.download_button(f"Télécharger {'les ' + str(len(codes)) + ' scénarios' if len(codes) > 1 else 'le scénario'} "
                       "(Forecast_Opencell.xlsx)", blob or b"",
                       file_name="Forecast_Opencell.xlsx", mime=XLSX, disabled=blob is None, key="download_forecast",
                       type="primary", icon=":material/download:", on_click="ignore")
    st.caption("Un classeur par scénario, au même format :")
    for column, code in zip(st.columns(max(len(codes), 1)), codes):
        with column:
            st.download_button(f"Forecast{code} · {labels.get(code, code)}",
                               lambda code=code: create_scenario_download(forecast, code, workbook=blob)[0] or b"",
                               file_name=f"Forecast{code}.xlsx", mime=XLSX, disabled=blob is None,
                               key=f"download_{code.lower()}", icon=":material/description:", on_click="ignore",
                               width="stretch")
    st.divider()
    st.download_button("Diagnostics complets (CSV)", lambda: safe_csv(decisions) if not decisions.empty else b"",
                       file_name="Diagnostics_MRR.csv", mime="text/csv", key="download_diagnostics",
                       icon=":material/fact_check:", disabled=decisions.empty, on_click="ignore")
    st.caption("Toutes les décisions, avec leur statut, leur cellule source et leurs motifs.")


def scenario_label(reader, code):
    """Libellé d'un scénario : nom de sa feuille dans le MRR (« Board - Forecast »), sinon le libellé par défaut."""
    return (reader["metadata"].get("scenario_labels") or {}).get(code) or scenario_table.DEFAULT_LABELS.get(code, code)

