"""Grille de saisie FAE ; le calcul métier reste indépendant de Streamlit."""
from datetime import date
from decimal import Decimal
import hashlib

import pandas as pd
import streamlit as st
from opencell.ui.numbered_editor import numbered_data_editor

from opencell.cutoff.fae import apply_computations, compute_totals, _rate
from opencell.cutoff.journal import build_fae_journal, check_balance
from opencell.cutoff.referentiel import load_vat_referential
from opencell.cutoff.schema import FAE_COLUMNS, ALLOWED_REVENUE_ACCOUNTS, empty_fae_frame, normalize_custom_column_name
from opencell.cutoff.referentiel import DEFAULT_VAT_PATH
from opencell.cutoff.validation import validate_fae
from opencell.cutoff.storage import DraftError, draft_path, load_draft, save_draft
from opencell.cutoff.importer import FaeImportError, explain_import_error, load_fae_upload
from opencell.export.excel import FaeExportError, export_fae
from opencell.ui.cutoff_timing import render_processing_time, timed_processing
from opencell.ui.issue_display import render_blocking_errors


def _render_source_audit() -> None:
    """Affiche le rapprochement FAE lorsque le flux Pennylane l'a préparé."""
    view = st.session_state.get("cutoff_fae_source_audit")
    if not view:
        return
    with st.container(border=True):
        st.markdown("### Source Pennylane et quarantaine FAE")
        st.caption(f"Source : {view.get('source', 'non précisée')} · clôture : {view.get('closing_date', 'non précisée')}")
        counts = view.get("counts", {})
        cols = st.columns(4)
        cols[0].metric("Lignes source", counts.get("source", 0))
        cols[1].metric("Quarantaine", counts.get("quarantine", 0))
        cols[2].metric("Publiables", counts.get("publishable", 0))
        cols[3].metric("Lignes journal", counts.get("journal_rows", 0))
        st.json({"filtres": view.get("filters", {}), "totaux": view.get("totals", {}),
                 "export_allowed": view.get("export_allowed", False)}, expanded=False)
        quarantine = view.get("quarantine_rows", [])
        if quarantine:
            st.warning("Les lignes en quarantaine restent visibles et ne sont pas publiables.")
            st.dataframe(pd.DataFrame(quarantine), hide_index=True, width="stretch")

def init_fae_state() -> None:
    for key, value in {
        "cutoff_fae_rows": empty_fae_frame(), "cutoff_fae_custom_columns": [],
        "cutoff_fae_custom_column_types": {},
        "cutoff_fae_editor_version": 0, "cutoff_fae_closing_date": None,
        "cutoff_fae_preview": None, "cutoff_fae_errors": [],
        "cutoff_fae_journal": None,
        "cutoff_fae_upload_digest": None, "cutoff_fae_import_info": None,
        "cutoff_fae_validated": False,
        "cutoff_fae_export_allowed": False,
        "cutoff_fae_source_audit": None,
    }.items():
        st.session_state.setdefault(key, value)


def _referential() -> dict[str, Decimal]:
    """Charge le référentiel TVA local, sans faire échouer la page entière."""
    try:
        return load_vat_referential(DEFAULT_VAT_PATH)
    except (OSError, ValueError) as exc:
        st.warning(f"Référentiel TVA indisponible : {exc}", icon=":material/warning:")
        return {}


def _money(value: Decimal) -> str:
    return f"{value:,.2f}".replace(",", " ").replace(".", ",")


def _draft_base():
    from pathlib import Path
    import os
    return Path(os.environ.get("OPENCELL_CUTOFF_DRAFT_DIR", Path(__file__).resolve().parents[3] / "data" / "cutoff"))


def _load_draft_if_available(date_cloture: date) -> None:
    month = date_cloture.strftime("%Y-%m")
    if st.session_state.get("cutoff_fae_draft_loaded_month") == month:
        return
    st.session_state["cutoff_fae_draft_loaded_month"] = month
    if len(st.session_state["cutoff_fae_rows"]) or st.session_state["cutoff_fae_custom_columns"]:
        return
    try:
        draft = load_draft("FAE", month, _draft_base())
    except DraftError as exc:
        st.session_state["cutoff_fae_draft_notice"] = ("error", str(exc))
        return
    if draft is None:
        return
    rows = draft["rows"]
    if not set(FAE_COLUMNS).issubset(rows.columns):
        st.session_state["cutoff_fae_draft_notice"] = ("error", "Le brouillon ne contient pas les colonnes FAE requises.")
        return
    st.session_state["cutoff_fae_rows"] = rows
    st.session_state["cutoff_fae_custom_columns"] = draft["custom_columns"]
    st.session_state["cutoff_fae_custom_column_types"] = draft["custom_column_types"]
    st.session_state["cutoff_fae_editor_version"] += 1
    st.session_state["cutoff_fae_validated"] = False
    saved_at = draft.get("saved_at") or "date inconnue"
    st.session_state["cutoff_fae_draft_notice"] = ("success", f"Brouillon du {month[5:]}/{month[:4]} chargé (dernière modification : {saved_at}).")


def _draft_controls() -> None:
    month = st.session_state["cutoff_fae_closing_date"].strftime("%Y-%m")
    target = draft_path("FAE", month, _draft_base())
    notice = st.session_state.pop("cutoff_fae_draft_notice", None)
    if notice:
        (st.error if notice[0] == "error" else st.success)(notice[1])
    with st.expander("Brouillon local", expanded=False):
        if target.exists():
            st.caption(f"Un brouillon existe pour {month}.")
            overwrite = st.checkbox("Confirmer le remplacement du brouillon existant", key="cutoff_confirm_overwrite")
        else:
            overwrite = False
        save_col, reset_col = st.columns(2)
        with save_col:
            if st.button("Enregistrer le brouillon", key="cutoff_save_draft", type="primary"):
                if target.exists() and not overwrite:
                    st.warning("Confirmez le remplacement avant d'écraser le brouillon existant.", icon=":material/warning:")
                else:
                    try:
                        save_draft("FAE", month, st.session_state["cutoff_fae_rows"],
                                   st.session_state["cutoff_fae_custom_columns"], _draft_base(),
                                   custom_column_types=st.session_state["cutoff_fae_custom_column_types"], overwrite=overwrite)
                        st.success(f"Brouillon du {month[5:]}/{month[:4]} enregistré.")
                    except DraftError as exc:
                        st.error(str(exc), icon=":material/error:")
        with reset_col:
            confirm_reset = st.checkbox("Confirmer la remise à zéro", key="cutoff_confirm_reset")
            if st.button("Repartir de zéro", key="cutoff_reset_draft"):
                if not confirm_reset:
                    st.warning("Confirmez la remise à zéro avant d'effacer la saisie en cours.", icon=":material/warning:")
                else:
                    st.session_state.pop("cutoff_fae_ledger_origin", None)
                    st.session_state["cutoff_fae_rows"] = empty_fae_frame()
                    st.session_state["cutoff_fae_custom_columns"] = []
                    st.session_state["cutoff_fae_custom_column_types"] = {}
                    st.session_state["cutoff_fae_editor_version"] += 1
                    st.session_state["cutoff_fae_validated"] = False
                    st.rerun()


def _upload_control() -> None:
    st.caption("Formats acceptés : Excel (.xlsx/.xlsm) ou CSV. La feuille FAE est détectée automatiquement.")
    notice = st.session_state.pop("cutoff_fae_upload_notice", None)
    if notice:
        (st.error if notice[0] == "error" else st.success)(notice[1])
    upload = st.file_uploader("Fichier FAE", type=["xlsx", "xlsm", "csv"], key="cutoff_fae_upload")
    if upload is None:
        return
    content = upload.getvalue()
    digest = hashlib.sha256(content).hexdigest()
    if digest == st.session_state.get("cutoff_fae_upload_digest"):
        return
    st.session_state["cutoff_fae_upload_digest"] = digest
    try:
        rows, info = load_fae_upload(content, upload.name)
        st.session_state.pop("cutoff_fae_ledger_origin", None)
        st.session_state["cutoff_fae_rows"] = rows
        st.session_state["cutoff_fae_custom_columns"] = info["custom_columns"]
        st.session_state["cutoff_fae_custom_column_types"] = {column: "texte" for column in info["custom_columns"]}
        st.session_state["cutoff_fae_import_info"] = info
        st.session_state["cutoff_fae_editor_version"] += 1
        st.session_state["cutoff_fae_validated"] = False
        st.session_state["cutoff_fae_upload_notice"] = ("success", f"Fichier FAE chargé : {info['source_rows']} ligne(s), feuille {info['source_sheet']}.")
        st.rerun()
    except FaeImportError as exc:
        st.session_state["cutoff_fae_upload_notice"] = ("error", explain_import_error(exc))


def _editor_config(custom_columns: list[str], custom_types: dict[str, str] | None = None) -> dict:
    config = {
        "Client": st.column_config.TextColumn("Client", width="medium"),
        "Libellé facture": st.column_config.TextColumn("Libellé facture", width="large"),
        "Montant HT": st.column_config.NumberColumn("Montant HT", format="%.2f", min_value=0),
        "Code analytique": st.column_config.TextColumn("Code analytique", width="medium"),
        "Sélection": st.column_config.CheckboxColumn("Sélection", default=False),
        "TVA %": st.column_config.TextColumn("TVA (%)", help="Saisissez 0,2, 20 % ou 0 % si exonéré. Vide : référentiel client, sinon 20 % par défaut pour un nouveau client."),
        "TVA": st.column_config.NumberColumn("TVA", format="%.2f", disabled=True),
        "TTC": st.column_config.NumberColumn("TTC", format="%.2f", disabled=True),
        "N° compte": st.column_config.SelectboxColumn("N° compte", options=list(ALLOWED_REVENUE_ACCOUNTS), help="Tapez 7 pour rechercher les comptes autorisés."),
        "Date début": st.column_config.DateColumn("Date début", format="DD/MM/YYYY"),
        "Date fin": st.column_config.DateColumn("Date fin", format="DD/MM/YYYY"),
        "Date facturation anticipée": st.column_config.DateColumn("Date facturation anticipée", format="DD/MM/YYYY"),
        "Raisons": st.column_config.TextColumn("Raisons", width="medium"),
        "Actions": st.column_config.TextColumn("Actions", width="medium"),
    }
    for name in custom_columns:
        kind = (custom_types or {}).get(name, "texte")
        if kind == "nombre":
            config[name] = st.column_config.NumberColumn(name, format="%.2f", width="medium")
        elif kind == "date":
            config[name] = st.column_config.DateColumn(name, format="DD/MM/YYYY", width="medium")
        else:
            config[name] = st.column_config.TextColumn(name, width="medium")
    return config


def editor_frame(rows: pd.DataFrame, custom_types: dict) -> pd.DataFrame:
    """Vue typée pour la grille uniquement ; aucun Decimal dans un éditeur numérique."""
    frame = rows.copy(deep=True).reset_index(drop=True)
    numeric = {"Montant HT", "TVA", "TTC"}
    dates = {"Date début", "Date fin", "Date facturation anticipée"}
    for column in frame:
        if column == "TVA %":
            frame[column] = frame[column].map(
                lambda value: None if _rate(value) is None else f"{float(_rate(value) * 100):g} %"
            ).astype("string")
        elif column in numeric or custom_types.get(column) == "nombre":
            frame[column] = pd.to_numeric(frame[column], errors="raise").astype("Float64")
        elif column in dates or custom_types.get(column) == "date":
            frame[column] = pd.to_datetime(frame[column], errors="raise")
        else:
            frame[column] = frame[column].astype("string")
    frame.insert(0, "Sélection", False)
    return frame


def _invalidate_preview() -> None:
    st.session_state["cutoff_fae_validated"] = False
    st.session_state["cutoff_fae_export_allowed"] = False
    st.session_state["cutoff_fae_preview"] = None
    st.session_state["cutoff_fae_journal"] = None


def _persist_editor(edited: pd.DataFrame, referential: dict[str, Decimal]) -> pd.DataFrame:
    # Conserver les saisies, sans les réinjecter dans la base du même widget :
    # Streamlit applique ses deltas cumulés à cette base immuable.
    rows = edited.drop(columns=["Sélection"], errors="ignore").copy(deep=True)
    computed = apply_computations(rows, {} if st.session_state.get("cutoff_fae_ledger_origin") else referential)
    if not computed.equals(st.session_state["cutoff_fae_rows"]):
        st.session_state["cutoff_fae_rows"] = computed
        # Keep the same key so a cell edit never resets the grid viewport.
        # The calculated TVA/TTC are refreshed through the stable editor base.
        st.session_state["cutoff_editor_base"] = editor_frame(computed, st.session_state["cutoff_fae_custom_column_types"])
        st.session_state["cutoff_editor_base_version"] = st.session_state["cutoff_fae_editor_version"]
        _invalidate_preview()
    return computed


def _row_actions(edited: pd.DataFrame) -> None:
    selected = edited.index[edited["Sélection"].fillna(False).astype(bool)].tolist()
    left, right = st.columns(2)
    duplicate = left.button("Dupliquer les lignes sélectionnées", key="cutoff_duplicate_rows", disabled=not selected)
    delete = right.button("Supprimer les lignes sélectionnées", key="cutoff_delete_rows", disabled=not selected)
    if duplicate or delete:
        rows = st.session_state["cutoff_fae_rows"]
        rows = (pd.concat([rows, rows.loc[selected].copy()], ignore_index=True) if duplicate
                else rows.drop(index=selected).reset_index(drop=True))
        st.session_state["cutoff_fae_rows"] = rows
        st.session_state["cutoff_fae_editor_version"] += 1
        _invalidate_preview()
        st.rerun()


def _custom_columns_controls() -> None:
    custom = list(st.session_state["cutoff_fae_custom_columns"])
    custom_types = dict(st.session_state["cutoff_fae_custom_column_types"])
    with st.expander("Colonnes personnalisées", expanded=False):
        st.caption("Elles sont conservées dans la saisie et n'entrent pas dans l'écriture comptable.")
        with st.form("cutoff_add_column"):
            name = st.text_input("Nom de la colonne", placeholder="Commentaire")
            kind = st.selectbox("Type", ["texte", "nombre", "date"], key="cutoff_column_type")
            if st.form_submit_button("Ajouter la colonne", type="primary"):
                try:
                    clean = normalize_custom_column_name(name, [*FAE_COLUMNS, *custom])
                    rows = st.session_state["cutoff_fae_rows"].copy()
                    rows[clean] = pd.Series(dtype="object")
                    st.session_state["cutoff_fae_rows"] = rows
                    st.session_state["cutoff_fae_custom_columns"] = [*custom, clean]
                    st.session_state["cutoff_fae_custom_column_types"] = {**custom_types, clean: kind}
                    st.session_state["cutoff_fae_editor_version"] += 1
                    st.session_state["cutoff_fae_validated"] = False
                    st.rerun()
                except ValueError as exc:
                    st.error(str(exc), icon=":material/error:")
        if custom:
            remove = st.selectbox("Colonne à supprimer", custom, key="cutoff_remove_column")
            if st.button("Supprimer la colonne", key="cutoff_delete_column"):
                rows = st.session_state["cutoff_fae_rows"].drop(columns=[remove], errors="ignore")
                st.session_state["cutoff_fae_rows"] = rows
                st.session_state["cutoff_fae_custom_columns"] = [c for c in custom if c != remove]
                st.session_state["cutoff_fae_custom_column_types"] = {c: v for c, v in custom_types.items() if c != remove}
                st.session_state["cutoff_fae_editor_version"] += 1
                st.session_state["cutoff_fae_validated"] = False
                st.rerun()


def _render_validation(result) -> None:
    counts = result.statuses.value_counts().to_dict()
    valid = int(counts.get("valide", 0))
    warning = int(counts.get("valide_avertissement", 0))
    excluded = int(counts.get("exclue", 0))
    invalid = int(counts.get("invalide", 0))
    st.markdown(
        f"**Synthèse :** {valid} valide(s) · {warning} avec avertissement · "
        f"{excluded} exclue(s) · {invalid} invalide(s)")
    if result.errors:
        render_blocking_errors(result.errors)
    if result.warnings:
        with st.expander(f"Avertissements ({len(result.warnings)})", expanded=False):
            for problem in result.warnings:
                st.warning(f"Ligne {problem['line']} : {problem['message']}.")


def _reset_filters() -> None:
    for key in ("cutoff_filter_client", "cutoff_filter_analytic", "cutoff_filter_account",
                "cutoff_filter_status", "cutoff_filter_line_kind", "cutoff_filter_date_enabled"):
        st.session_state.pop(key, None)


def _filtered_journal(frame: pd.DataFrame, validation, journal: pd.DataFrame, date_cloture: date) -> pd.DataFrame:
    source = frame.copy()
    source["Ligne source"] = range(1, len(source) + 1)
    source["Statut"] = validation.statuses.astype("string").to_numpy()
    for column in ("Client", "Code analytique", "N° compte"):
        source[column] = source[column].fillna("").astype(str).str.strip()
    with st.expander("Filtres de l'aperçu", expanded=False):
        # Même lecture horizontale que les filtres de la Base de facturation.
        first_row = st.columns(4, gap="small")
        with first_row[0]:
            clients = st.multiselect("Client", sorted(v for v in source["Client"].unique() if v), key="cutoff_filter_client")
        with first_row[1]:
            analytics = st.multiselect("Code analytique", sorted(v for v in source["Code analytique"].unique() if v), key="cutoff_filter_analytic")
        with first_row[2]:
            accounts = st.multiselect("Compte", sorted(v for v in source["N° compte"].unique() if v), key="cutoff_filter_account")
        with first_row[3]:
            statuses = st.multiselect("Statut de validation", sorted(v for v in source["Statut"].unique() if v), key="cutoff_filter_status")
        second_row = st.columns(3, gap="small")
        with second_row[0]:
            line_kind = st.selectbox("Lignes", ["Toutes", "Valides", "Exclues", "Invalides"], key="cutoff_filter_line_kind")
        with second_row[1]:
            date_enabled = st.checkbox("Filtrer par date de facturation", key="cutoff_filter_date_enabled")
        with second_row[2]:
            date_range = st.date_input("Période de facturation", value=(date_cloture, date_cloture), disabled=not date_enabled,
                                       format="DD/MM/YYYY")
        st.button("Réinitialiser les filtres", key="cutoff_reset_filters", on_click=_reset_filters)
    mask = pd.Series(True, index=source.index)
    if clients: mask &= source["Client"].isin(clients)
    if analytics: mask &= source["Code analytique"].isin(analytics)
    if accounts: mask &= source["N° compte"].isin(accounts)
    if statuses: mask &= source["Statut"].isin(statuses)
    if line_kind != "Toutes":
        wanted = {"Valides": {"valide", "valide_avertissement"}, "Exclues": {"exclue"}, "Invalides": {"invalide"}}[line_kind]
        mask &= source["Statut"].isin(wanted)
    if date_enabled and isinstance(date_range, tuple) and len(date_range) == 2:
        parsed = pd.to_datetime(source["Date facturation anticipée"], errors="coerce", dayfirst=True)
        mask &= parsed.dt.date.ge(date_range[0]) & parsed.dt.date.le(date_range[1])
    lines = set(source.loc[mask, "Ligne source"].tolist())
    return journal[journal["Ligne source"].isin(lines)].copy()

def _editable_fae_journal(filtered: pd.DataFrame, journal: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Corrige le journal local ; les indices conservent le lien avec les lignes masquées."""
    view = filtered.drop(columns=["Ligne source"], errors="ignore").copy()
    for column in ("Débit", "Crédit"):
        view[column] = pd.to_numeric(view[column], errors="raise").astype("Float64")
    view["Date"] = pd.to_datetime(view["Date"], errors="raise")
    # Une nouvelle base reçoit une nouvelle clé : aucun ancien delta n'est rejoué.
    fingerprint = hashlib.sha256(view.to_json(date_format="iso").encode()).hexdigest()[:20]
    generation = st.session_state.get("cutoff_fae_journal_generation", 0)
    edited = st.data_editor(
        view, key=f"cutoff_fae_journal_editor_{generation}_{fingerprint}",
        hide_index=True, width="stretch", num_rows="fixed",
        column_config={
            "Date": st.column_config.DateColumn(format="DD/MM/YYYY", required=True),
            "Débit": st.column_config.NumberColumn(format="%.2f", min_value=0),
            "Crédit": st.column_config.NumberColumn(format="%.2f", min_value=0),
            "Libellé de ligne": st.column_config.TextColumn(width="large"),
        },
    )
    updated = journal.copy(deep=True)
    for column in edited.columns:
        values = edited[column].astype(object)
        if column in ("Débit", "Crédit"):
            values = values.map(lambda value: None if pd.isna(value) else Decimal(str(value)).quantize(Decimal("0.01")))
        elif column == "Date":
            values = pd.to_datetime(values).dt.date.astype(object)
        updated[column] = updated[column].astype(object)
        updated.loc[edited.index, column] = values
    updated.attrs.update(journal.attrs)
    return updated, updated.loc[filtered.index].copy()


def render_fae(date_cloture: date) -> None:
    init_fae_state()
    if st.session_state["cutoff_fae_closing_date"] != date_cloture:
        _invalidate_preview()
    st.session_state["cutoff_fae_closing_date"] = date_cloture
    _load_draft_if_available(date_cloture)
    referential = _referential()
    _render_source_audit()
    origin = st.session_state.get("cutoff_fae_ledger_origin")
    if origin and origin.get('source_date'):
        st.warning(f"Brouillon repris de {origin['source_date']} pour {origin['closing_date']} — modifications locales, non validé.")
    with st.expander("Importer un fichier FAE", expanded=False):
        _upload_control()
    st.markdown('<div class="oc-cutoff-grid-title">Écritures FAE à saisir</div>', unsafe_allow_html=True)
    rows = st.session_state["cutoff_fae_rows"]
    custom = list(st.session_state["cutoff_fae_custom_columns"])
    custom_types = dict(st.session_state["cutoff_fae_custom_column_types"])
    version = st.session_state["cutoff_fae_editor_version"]
    if st.session_state.get("cutoff_editor_base_version") != version:
        st.session_state["cutoff_editor_base"] = editor_frame(rows, custom_types)
        st.session_state["cutoff_editor_base_version"] = version
    edited = numbered_data_editor(
        st.session_state["cutoff_editor_base"],
        key=f"cutoff_fae_editor_v{st.session_state['cutoff_fae_editor_version']}",
        num_rows="dynamic",
        hide_index=True,
        width="stretch",
        column_order=["Sélection", *FAE_COLUMNS, *custom],
        column_config=_editor_config(custom, custom_types),
        disabled=["TVA", "TTC"],
        row_height=34,
    )
    computed = _persist_editor(edited, referential)
    _row_actions(edited)
    _custom_columns_controls()
    _draft_controls()
    validate_clicked = st.button(
        "Valider et générer l’écriture comptable",
        key="cutoff_fae_validate",
        type="primary",
        icon=":material/check_circle:",
        help="Contrôle les lignes, calcule l'écriture et active les exports. Toute modification nécessite une nouvelle validation.",
    )
    if st.session_state.get("cutoff_fae_ledger_origin"):
        st.caption("TVA 20 % par défaut, modifiable ; TVA et TTC recalculés automatiquement.")
        st.caption(f"Clôture de travail : {date_cloture:%d/%m/%Y}. Les corrections et téléchargements restent locaux.")
        with st.expander("Provenance Pennylane et réimportation", expanded=False):
            st.info("Les lignes sources existent dans Pennylane. En mode mois suivant, seule leur copie est préparée pour la nouvelle date comptable. "
                    "Avant une éventuelle réimportation, rapprochez le fichier des écritures existantes pour éviter les doublons. "
                    "La génération et le téléchargement ne publient aucune écriture.")
    if validate_clicked:
        st.session_state["cutoff_fae_validated"] = True
        st.session_state["cutoff_fae_generation_requested"] = True
    if not st.session_state.get("cutoff_fae_validated", False):
        st.info("Modifiez les cellules si nécessaire, puis cliquez sur « Valider et générer l’écriture comptable ».",
                icon=":material/edit_document:")
        with st.container(border=True):
            st.markdown("**Aperçu en attente de validation**")
            st.caption("Les contrôles métier et la génération du journal restent désactivés pendant la saisie.")
        return
    generation_requested = st.session_state.pop("cutoff_fae_generation_requested", False)
    try:
        with timed_processing(
            "cutoff_fae_last_processing_seconds",
            "Contrôles, génération et équilibrage de l’écriture FAE…",
            enabled=generation_requested,
        ):
            if st.session_state.get("cutoff_fae_ledger_origin"):
                # Seules les règles de préparation dépendent de la source ; l'affichage/export est commun.
                from opencell.integrations.pennylane.fae_input import generate_prepared_fae
                from opencell.cutoff.validation import ValidationResult
                computed, journal = generate_prepared_fae(computed, date_cloture)
                validation = ValidationResult(statuses=pd.Series("valide", index=computed.index, dtype="string"))
            else:
                computed = apply_computations(computed, referential)
                validation = validate_fae(computed, date_cloture, referential)
                journal = build_fae_journal(computed, date_cloture, validation)
    except (ValueError, ArithmeticError) as exc:
        _invalidate_preview()
        st.error(f"Validation impossible : {exc}", icon=":material/error:")
        validation = None
        journal = pd.DataFrame()
    render_processing_time("cutoff_fae_last_processing_seconds")
    if validation is not None:
        totals = compute_totals(computed)
        st.markdown(
            f'<div class="oc-cutoff-total"><b>TOTAL FAE</b><span>Total HT : {_money(totals["total_ht"])} €</span>'
            f'<span>Total TVA : {_money(totals["total_tva"])} €</span><span>Total TTC : {_money(totals["total_ttc"])} €</span></div>',
            unsafe_allow_html=True,
        )
        st.session_state["cutoff_fae_errors"] = validation.problems
        st.session_state["cutoff_fae_preview"] = computed.assign(Statut=validation.statuses.to_numpy())
        # Une validation explicite régénère le journal ; les autres interactions gardent ses corrections.
        if generation_requested:
            st.session_state["cutoff_fae_journal_generation"] = st.session_state.get("cutoff_fae_journal_generation", 0) + 1
        elif isinstance(st.session_state.get("cutoff_fae_journal"), pd.DataFrame):
            journal = st.session_state["cutoff_fae_journal"].copy(deep=True)
        _render_validation(validation)
        balance = check_balance(journal)
        st.markdown("### Aperçu — Écriture comptable FAE")
        filtered = _filtered_journal(computed, validation, journal, date_cloture)
        if len(filtered) != len(journal):
            st.caption(f"Sous-total filtré : {len(filtered)} écriture(s). Les totaux généraux restent inchangés.")
        st.caption("Double-cliquez sur une cellule pour corriger le journal. Les exports reprennent ces corrections. "
                   "Une nouvelle validation des saisies régénère le journal et remplace ces corrections.")
        journal, filtered = _editable_fae_journal(filtered, journal)
        st.session_state["cutoff_fae_journal"] = journal
        balance = check_balance(journal)
        st.metric("Total débit", f"{_money(balance['total_debit'])} €")
        st.metric("Total crédit", f"{_money(balance['total_credit'])} €")
        if balance["equilibre"]:
            st.success(f"Écriture équilibrée : Oui · Écart débit/crédit : {_money(balance['ecart'])} €", icon=":material/check_circle:")
        else:
            st.error(f"Écriture équilibrée : Non · Écart débit/crédit : {_money(balance['ecart'])} €", icon=":material/error:")
        if validation.has_blocking:
            st.warning("Export désactivé tant que les erreurs bloquantes ne sont pas corrigées.", icon=":material/lock:")
        excluded_frame = computed.loc[validation.statuses == "exclue"]
        excluded = compute_totals(excluded_frame)["total_ttc"] if len(excluded_frame) else Decimal("0.00")
        if excluded:
            st.caption(f"Montant TTC exclu de l'écriture : {_money(excluded)} €.")
        st.markdown("### Exports FAE")
        respect_filters = st.checkbox("Respecter les filtres actifs pour l'écriture", value=False, key="cutoff_export_filtered")
        export_journal = filtered if respect_filters else journal
        export_allowed = (not validation.has_blocking and balance["equilibre"]
                          and check_balance(export_journal)["equilibre"])
        st.session_state["cutoff_fae_export_allowed"] = export_allowed
        input_bytes = both_bytes = journal_bytes = None
        export_error = None
        try:
            input_bytes = export_fae(computed, journal, sheets="input")
            if export_allowed:
                journal_bytes = export_fae(computed, export_journal, sheets="ecriture")
                both_bytes = export_fae(computed, export_journal, sheets="both")
        except FaeExportError as exc:
            export_error = str(exc)
        if export_error:
            st.error(export_error, icon=":material/error:")
        if not export_allowed:
            st.caption("Les téléchargements seront activés après correction des erreurs et équilibrage de l'écriture.")
        suffix = date_cloture.strftime("%Y-%m")
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        left, middle, right = st.columns(3)
        with left:
            st.download_button("Télécharger les saisies FAE", input_bytes or b"", file_name=f"Opencell_FAE_{suffix}_saisies.xlsx",
                               mime=mime, disabled=input_bytes is None or validation.has_blocking, key="download_fae_input")
        with middle:
            st.download_button("Télécharger l'écriture comptable FAE", journal_bytes or b"", file_name=f"Opencell_FAE_{suffix}_ecritures.xlsx",
                               mime=mime, disabled=journal_bytes is None or not export_allowed, key="download_fae_journal")
        with right:
            st.download_button("Télécharger les deux feuilles", both_bytes or b"", file_name=f"Opencell_FAE_{suffix}.xlsx",
                               mime=mime, disabled=both_bytes is None or not export_allowed, key="download_fae_both")
    with st.container(border=True):
        st.markdown("**Écriture comptable FAE**")
        st.info("Les corrections de l’aperçu sont reprises dans les exports ; un déséquilibre bloque les exports comptables.", icon=":material/preview:")
