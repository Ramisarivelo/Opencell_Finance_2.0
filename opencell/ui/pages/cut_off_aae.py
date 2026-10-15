"""Page Streamlit AAE : grille de saisie et total dynamique.

La page ne contient pas de règle métier : elle orchestre ``aae.py`` et garde
la source de vérité dans ``st.session_state``. L'import de fichier est ajouté
à la tâche 8 ; la saisie manuelle est déjà opérationnelle ici.
"""
from __future__ import annotations

from datetime import date
from pathlib import Path
from decimal import Decimal
from copy import deepcopy
import hashlib
from typing import Any

import pandas as pd
import streamlit as st
from opencell.ui.numbered_editor import numbered_data_editor
from opencell.cutoff.storage import DraftError, draft_path, load_draft, save_draft

from opencell.cutoff.aae import apply_aae, compute_totals
from opencell.export.excel import export_aae, AaeExportError
from opencell.ui.cutoff_preview import editable_journal
from opencell.ui.cutoff_timing import render_processing_time, timed_processing
from opencell.ui.issue_display import render_blocking_errors
from opencell.cutoff.aae_journal import build_aae_journal, check_balance
from opencell.cutoff.aae_validation import validate_aae
from opencell.cutoff.aae_import import AAE_SPEC, AaeImportError, reconcile, to_aae_frame
from opencell.cutoff.detection import ColumnMapping, DetectionError, DetectionResult, detect, detect_rows
from opencell.cutoff.referentiel import DEFAULT_VAT_PATH, load_vat_referential
from opencell.cutoff.schema import (
    AAE_ALL_COLUMNS, AAE_COLUMNS, AAE_CALCULATED_COLUMNS,
    ALLOWED_AAE_REVENUE_ACCOUNTS, empty_aae_frame, normalize_custom_column_name,
)


def init_aae_state() -> None:
    """Initialise les clés AAE sans écraser une saisie existante."""
    defaults = {
        "cutoff_aae_rows": empty_aae_frame(),
        "cutoff_aae_custom_columns": [],
        "cutoff_aae_custom_column_types": {},
        "cutoff_aae_editor_version": 0,
        "cutoff_aae_editor_base_version": -1,
        "cutoff_aae_closing_date": None,
        "cutoff_aae_preview": None,
        "cutoff_aae_errors": [],
        "cutoff_aae_journal": None,
        "cutoff_aae_validation": None,
        "cutoff_aae_filtered_journal": None,
        "cutoff_aae_validated": False,
        "cutoff_aae_import_result": None,
        "cutoff_aae_import_digest": None,
        "cutoff_aae_import_notice": None,
        "cutoff_aae_import_report": None,
        "cutoff_aae_uploader_version": 0,
    }
    for key, value in defaults.items():
        st.session_state.setdefault(key, value)


def _referential() -> dict[str, Decimal]:
    try:
        return load_vat_referential(DEFAULT_VAT_PATH)
    except (OSError, ValueError) as exc:
        st.warning(f"Référentiel TVA indisponible : {exc}", icon=":material/warning:")
        return {}


def _money(value: Decimal) -> str:
    return f"{value:,.2f}".replace(",", " ").replace(".", ",")


def _invalidate() -> None:
    st.session_state["cutoff_aae_validated"] = False
    st.session_state["cutoff_aae_preview"] = None
    st.session_state["cutoff_aae_errors"] = []
    st.session_state["cutoff_aae_journal"] = None


def editor_frame(rows: pd.DataFrame, custom_types: dict[str, str] | None = None) -> pd.DataFrame:
    """Prépare une vue compatible avec ``st.data_editor`` sans changer la source."""
    custom_types = custom_types or {}
    frame = rows.copy(deep=True).reset_index(drop=True)
    numeric = {"Montant HT", "TVA", "TTC"}
    dates = {"Date début", "Date fin"}
    for column in frame.columns:
        if column == "TVA %":
            def display_rate(value):
                if value is None or (isinstance(value, float) and pd.isna(value)):
                    return None
                try:
                    decimal = Decimal(str(value).replace(",", ".").replace("%", "").strip())
                    if decimal > 1:
                        shown = decimal
                    else:
                        shown = decimal * 100
                    text = format(shown.normalize(), "f")
                    if "." in text:
                        text = text.rstrip("0").rstrip(".")
                    return f"{text or '0'} %"
                except Exception:
                    return str(value)
            frame[column] = frame[column].map(display_rate).astype("string")
        elif column in numeric or custom_types.get(column) == "nombre":
            frame[column] = pd.to_numeric(frame[column], errors="coerce").astype("Float64")
        elif column in dates or custom_types.get(column) == "date":
            frame[column] = pd.to_datetime(frame[column], errors="coerce")
        else:
            frame[column] = frame[column].astype("string")
    frame.insert(0, "Sélection", False)
    return frame


def _editor_config(custom: list[str], custom_types: dict[str, str]) -> dict:
    config = {
        "Client": st.column_config.TextColumn("Client", width="medium"),
        "Libellé facture": st.column_config.TextColumn("Libellé facture", width="large"),
        "Montant HT": st.column_config.NumberColumn("Montant HT", format="%.2f", min_value=0),
        "Code analytique": st.column_config.TextColumn("Code analytique", width="medium"),
        "TVA %": st.column_config.TextColumn("TVA (%)", help="Taux saisi : 0,2, 20 % ou 0 %. Vide : référentiel client."),
        "TVA": st.column_config.NumberColumn("TVA", format="%.2f"),
        "TTC": st.column_config.NumberColumn("TTC", format="%.2f"),
        "N° compte": st.column_config.SelectboxColumn("N° compte", options=list(ALLOWED_AAE_REVENUE_ACCOUNTS)),
        "Date début": st.column_config.DateColumn("Date début", format="DD/MM/YYYY"),
        "Date fin": st.column_config.DateColumn("Date fin", format="DD/MM/YYYY"),
        "Raisons": st.column_config.TextColumn("Raisons", width="medium"),
        "Actions": st.column_config.TextColumn("Actions", width="medium"),
    }
    for name in custom:
        kind = custom_types.get(name, "texte")
        config[name] = (st.column_config.NumberColumn(name, format="%.2f") if kind == "nombre" else
                        st.column_config.DateColumn(name, format="DD/MM/YYYY") if kind == "date" else
                        st.column_config.TextColumn(name, width="medium"))
    return config



def _draft_base() -> Path:
    import os
    return Path(os.environ.get("OPENCELL_CUTOFF_DRAFT_DIR", Path(__file__).resolve().parents[3] / "data" / "cutoff"))


def _load_draft_if_available(date_cloture: date) -> None:
    month = date_cloture.strftime("%Y-%m")
    loaded_key = "cutoff_aae_draft_loaded_month"
    if st.session_state.get(loaded_key) == month:
        return
    st.session_state[loaded_key] = month
    if len(st.session_state["cutoff_aae_rows"]) or st.session_state["cutoff_aae_custom_columns"]:
        return
    try:
        draft = load_draft("AAE", month, _draft_base())
    except DraftError as exc:
        st.session_state["cutoff_aae_draft_notice"] = ("error", str(exc))
        return
    if draft is None:
        return
    rows = draft["rows"]
    if not set(AAE_ALL_COLUMNS).issubset(rows.columns):
        st.session_state["cutoff_aae_draft_notice"] = ("error", "Le brouillon ne contient pas toutes les colonnes AAE requises.")
        return
    st.session_state["cutoff_aae_rows"] = rows
    st.session_state["cutoff_aae_custom_columns"] = draft["custom_columns"]
    st.session_state["cutoff_aae_custom_column_types"] = draft["custom_column_types"]
    st.session_state["cutoff_aae_editor_version"] += 1
    st.session_state["cutoff_aae_editor_base_version"] = -1
    saved_at = draft.get("saved_at") or "date inconnue"
    st.session_state["cutoff_aae_draft_notice"] = ("success", f"Brouillon du {month[5:]}/{month[:4]} chargé (dernière modification : {saved_at}).")


def _draft_controls() -> None:
    month = st.session_state["cutoff_aae_closing_date"].strftime("%Y-%m")
    target = draft_path("AAE", month, _draft_base())
    notice = st.session_state.pop("cutoff_aae_draft_notice", None)
    if notice:
        (st.error if notice[0] == "error" else st.success)(notice[1])
    with st.expander("Brouillon local", expanded=False):
        if target.exists():
            st.caption(f"Un brouillon existe pour {month[5:]}/{month[:4]}.")
            overwrite = st.checkbox("Confirmer le remplacement du brouillon existant", key="cutoff_aae_confirm_overwrite")
        else:
            overwrite = False
        save_col, reset_col = st.columns(2)
        with save_col:
            if st.button("Enregistrer le brouillon", key="cutoff_aae_save_draft", type="primary"):
                if target.exists() and not overwrite:
                    st.warning("Confirmez le remplacement avant d'écraser le brouillon existant.", icon=":material/warning:")
                else:
                    try:
                        save_draft("AAE", month, st.session_state["cutoff_aae_rows"],
                                   st.session_state["cutoff_aae_custom_columns"], _draft_base(),
                                   custom_column_types=st.session_state["cutoff_aae_custom_column_types"], overwrite=overwrite)
                        st.success(f"Brouillon {month[5:]}/{month[:4]} enregistré.")
                    except DraftError as exc:
                        st.error(str(exc), icon=":material/error:")
        with reset_col:
            confirm_reset = st.checkbox("Confirmer la remise à zéro", key="cutoff_aae_confirm_reset")
            if st.button("Repartir de zéro", key="cutoff_aae_reset_draft"):
                if not confirm_reset:
                    st.warning("Confirmez la remise à zéro avant d'effacer la saisie en cours.", icon=":material/warning:")
                else:
                    st.session_state["cutoff_aae_rows"] = empty_aae_frame()
                    st.session_state["cutoff_aae_custom_columns"] = []
                    st.session_state["cutoff_aae_custom_column_types"] = {}
                    st.session_state["cutoff_aae_editor_version"] += 1
                    st.session_state["cutoff_aae_editor_base_version"] = -1
                    st.rerun()

def _persist_editor(edited: pd.DataFrame, referential: dict[str, Decimal]) -> pd.DataFrame:
    rows = edited.drop(columns=["Sélection", "Statut"], errors="ignore").copy(deep=True)
    if "Source" not in rows.columns:
        rows["Source"] = None
    for index, row in rows.iterrows():
        has_data = any(row.get(column) not in (None, "") and not pd.isna(row.get(column))
                       for column in ("Client", "Montant HT", "Code analytique"))
        if has_data and row.get("Source") in (None, ""):
            rows.at[index, "Source"] = "Manuel"
    computed = apply_aae(rows, referential)
    current = st.session_state["cutoff_aae_rows"]
    if not computed.equals(current):
        st.session_state["cutoff_aae_rows"] = computed
        # Preserve the widget identity so edits do not jump to row/column 1.
        st.session_state["cutoff_aae_editor_base"] = editor_frame(computed, st.session_state["cutoff_aae_custom_column_types"])
        st.session_state["cutoff_aae_editor_base_version"] = st.session_state["cutoff_aae_editor_version"]
        _invalidate()
    return computed


def _row_actions(edited: pd.DataFrame) -> None:
    selected = edited.index[edited.get("Sélection", False).fillna(False).astype(bool)].tolist()
    left, right = st.columns(2)
    duplicate = left.button("Dupliquer les lignes sélectionnées", key="cutoff_aae_duplicate_rows", disabled=not selected)
    delete = right.button("Supprimer les lignes sélectionnées", key="cutoff_aae_delete_rows", disabled=not selected)
    if duplicate or delete:
        rows = st.session_state["cutoff_aae_rows"]
        rows = pd.concat([rows, rows.loc[selected].copy()], ignore_index=True) if duplicate else rows.drop(index=selected).reset_index(drop=True)
        st.session_state["cutoff_aae_rows"] = rows
        st.session_state["cutoff_aae_editor_version"] += 1
        st.session_state["cutoff_aae_editor_base_version"] = -1
        _invalidate()
        st.rerun()


def _custom_columns() -> None:
    custom = list(st.session_state["cutoff_aae_custom_columns"])
    types = dict(st.session_state["cutoff_aae_custom_column_types"])
    with st.expander("Colonnes personnalisées", expanded=False):
        st.caption("Ces colonnes sont conservées dans la saisie AAE et ne sont pas reprises dans l'écriture comptable.")
        with st.form("cutoff_aae_add_column"):
            name = st.text_input("Nom de la colonne", placeholder="Commentaire")
            kind = st.selectbox("Type", ["texte", "nombre", "date"], key="cutoff_aae_column_type")
            if st.form_submit_button("Ajouter la colonne", type="primary"):
                try:
                    clean = normalize_custom_column_name(name, [*AAE_ALL_COLUMNS, *custom])
                    rows = st.session_state["cutoff_aae_rows"].copy()
                    rows[clean] = pd.Series([None] * len(rows), index=rows.index, dtype="object")
                    st.session_state["cutoff_aae_rows"] = rows
                    st.session_state["cutoff_aae_custom_columns"] = [*custom, clean]
                    st.session_state["cutoff_aae_custom_column_types"] = {**types, clean: kind}
                    st.session_state["cutoff_aae_editor_version"] += 1
                    st.session_state["cutoff_aae_editor_base_version"] = -1
                    _invalidate()
                    st.rerun()
                except ValueError as exc:
                    st.error(str(exc), icon=":material/error:")
        if custom:
            remove = st.selectbox("Colonne à supprimer", custom, key="cutoff_aae_remove_column")
            if st.button("Supprimer la colonne", key="cutoff_aae_delete_column"):
                st.session_state["cutoff_aae_rows"] = st.session_state["cutoff_aae_rows"].drop(columns=[remove], errors="ignore")
                st.session_state["cutoff_aae_custom_columns"] = [column for column in custom if column != remove]
                st.session_state["cutoff_aae_custom_column_types"] = {column: value for column, value in types.items() if column != remove}
                st.session_state["cutoff_aae_editor_version"] += 1
                st.session_state["cutoff_aae_editor_base_version"] = -1
                _invalidate()
                st.rerun()


@st.cache_data(show_spinner=False)
def _detect_cached(content: bytes, name: str, include_hidden: bool, sheet_name: str | None = None) -> DetectionResult:
    """Cache la détection : un rerun identique ne relit pas le classeur."""
    options = {"include_hidden": include_hidden}
    if sheet_name:
        options["sheet_name"] = sheet_name
    return detect(content, name, AAE_SPEC, options)


def merge_aae_frames(existing: pd.DataFrame, imported: pd.DataFrame, mode: str) -> pd.DataFrame:
    """Fusionne une importation en mode Remplacer ou Ajouter."""
    if mode not in {"Remplacer", "Ajouter"}:
        raise ValueError("Mode d'import AAE inconnu.")
    if mode == "Remplacer":
        return imported.copy(deep=True).reset_index(drop=True)
    columns = list(dict.fromkeys([*existing.columns, *imported.columns]))
    return pd.concat([existing.reindex(columns=columns), imported.reindex(columns=columns)], ignore_index=True)


def _mapping_from_choices(result: DetectionResult, choices: dict[str, str], include_hidden: bool) -> DetectionResult:
    """Applique le mapping validé puis redétecte les lignes."""
    if result.sheet is None or result.header_row is None:
        return result
    updated = deepcopy(result)
    headers = updated.sheet.values[updated.header_row - 1]
    mapping: dict[str, ColumnMapping] = {}
    for field in AAE_SPEC.champs:
        selected = choices.get(field.key, "")
        if not selected or selected == "— non mappé —":
            continue
        try:
            index = next(i for i, value in enumerate(headers) if str(value) == selected)
        except StopIteration:
            continue
        quality = updated.mapping.get(field.key).confidence if field.key in updated.mapping else 0.6
        mapping[field.key] = ColumnMapping(field.key, index, str(selected), quality,
                                            "vert" if quality >= 0.8 else "orange" if quality >= 0.5 else "rouge",
                                            quality, 0.0)
    indexes = [item.column_index for item in mapping.values()]
    if len(indexes) != len(set(indexes)):
        raise ValueError("Une colonne du fichier ne peut correspondre à plusieurs champs AAE.")
    rows, ignored, total_row, total_values = detect_rows(updated.sheet, updated.header_row, mapping, AAE_SPEC,
                                                         include_hidden=include_hidden)
    updated.mapping, updated.rows, updated.ignored_rows = mapping, rows, ignored
    updated.total_row, updated.total_values = total_row, total_values
    required = {field.key for field in AAE_SPEC.champs if field.obligatoire}
    if not required.issubset(mapping):
        updated.status = "mapping_incomplet"
    elif updated.type_detecte == "inconnu":
        updated.status = "type_incertain"
    elif updated.type_detecte != "aae":
        updated.status = "type_incompatible"
    else:
        updated.status = "pret"
    return updated


def _render_import(date_cloture: date, referential: dict[str, Decimal]) -> None:
    """Téléversement, rapport, mapping et confirmation explicite AAE."""
    with st.expander("Importer un fichier AAE", expanded=False):
        st.caption("Formats acceptés : Excel (.xlsx/.xlsm) ou CSV. Aucune ligne n'est ajoutée avant confirmation.")
        success = st.session_state.pop("cutoff_aae_import_success", None)
        if success:
            st.success(success, icon=":material/check_circle:")
        saved = st.session_state.get("cutoff_aae_import_report")
        if saved:
            with st.expander("Dernier rapport d'import", expanded=False):
                st.write(saved)
        version = st.session_state["cutoff_aae_uploader_version"]
        upload = st.file_uploader("Fichier AAE", type=["xlsx", "xlsm", "csv"], key=f"cutoff_aae_uploader_v{version}")
        include_hidden = st.checkbox("Inclure les lignes masquées (les signaler)", value=True, key="cutoff_aae_include_hidden")
        content = st.session_state.get("cutoff_aae_upload_content", b"")
        upload_name = st.session_state.get("cutoff_aae_upload_name", "")
        if upload is not None:
            content, upload_name = upload.getvalue(), upload.name
            st.session_state["cutoff_aae_upload_content"] = content
            st.session_state["cutoff_aae_upload_name"] = upload_name
            digest = hashlib.sha256(content + str(include_hidden).encode()).hexdigest()
            if digest != st.session_state.get("cutoff_aae_import_digest"):
                try:
                    st.session_state["cutoff_aae_import_result"] = _detect_cached(content, upload_name, include_hidden)
                    st.session_state["cutoff_aae_import_digest"] = digest
                    st.session_state["cutoff_aae_import_notice"] = None
                except (DetectionError, ValueError) as exc:
                    st.session_state["cutoff_aae_import_result"] = None
                    st.session_state["cutoff_aae_import_digest"] = digest
                    st.session_state["cutoff_aae_import_notice"] = str(exc)
        notice = st.session_state.pop("cutoff_aae_import_notice", None)
        if notice:
            st.error(f"Import impossible : {notice}", icon=":material/error:")
        result = st.session_state.get("cutoff_aae_import_result")
        if not isinstance(result, DetectionResult):
            return

        candidates = [item["sheet"] for item in result.sheet_candidates]
        if result.sheet_name and result.sheet_name not in candidates:
            candidates.insert(0, result.sheet_name)
        if len(candidates) > 1:
            selected_sheet = st.selectbox("Feuille détectée", candidates,
                                          index=candidates.index(result.sheet_name) if result.sheet_name in candidates else 0,
                                          key=f"cutoff_aae_import_sheet_{st.session_state.get('cutoff_aae_import_digest')}")
            if selected_sheet != result.sheet_name and st.button("Analyser cette feuille", key="cutoff_aae_reanalyze_sheet"):
                try:
                    st.session_state["cutoff_aae_import_result"] = _detect_cached(content, upload_name, include_hidden, selected_sheet)
                    st.rerun()
                except (DetectionError, ValueError) as exc:
                    st.error(f"Analyse impossible : {exc}", icon=":material/error:")
        st.write(f"**Type détecté :** {result.type_detecte or 'incertain'} · **Confiance :** {result.type_confiance:.0%}")
        st.write(f"**Feuille :** {result.sheet_name or 'à choisir'} · **En-tête :** {result.header_row or 'non trouvé'}")
        if result.type_detecte in {"fae", "pca"} or result.status == "type_incompatible":
            st.error("Ce fichier n'est pas un fichier AAE. L'import est bloqué.", icon=":material/block:")
        type_confirmed = True
        if result.status == "type_incertain":
            type_confirmed = st.checkbox("Je confirme que ce fichier est un fichier AAE", key="cutoff_aae_confirm_type")
            st.warning("Le type de feuille est incertain : confirmez explicitement avant de continuer.", icon=":material/warning:")
        if result.status == "mapping_incomplet":
            st.warning("Le mapping est incomplet. Sélectionnez les colonnes manquantes.", icon=":material/warning:")
        with st.expander("Correspondance des colonnes ›", expanded=False):
            if result.mapping:
                st.dataframe(pd.DataFrame([{"Champ": item.field, "Colonne": item.column_name,
                                            "Confiance": f"{item.confidence:.0%}", "État": item.status}
                                           for item in result.mapping.values()]), hide_index=True, width="stretch")
            if result.sheet is not None and result.header_row:
                headers = [str(value) for value in result.sheet.values[result.header_row - 1]]
                choices: dict[str, str] = {}
                with st.form("cutoff_aae_mapping_form"):
                    st.markdown("**Correspondance des colonnes**")
                    mapping_columns = st.columns(len(AAE_SPEC.champs), gap="small")
                    for column, field in zip(mapping_columns, AAE_SPEC.champs):
                        current = result.mapping.get(field.key)
                        options = ["— non mappé —", *headers]
                        default = headers.index(current.column_name) + 1 if current and current.column_name in headers else 0
                        with column:
                            choices[field.key] = st.selectbox(
                                f"{field.libelle}{' *' if field.obligatoire else ''}", options,
                                index=default,
                                key=f"cutoff_aae_mapping_{version}_{st.session_state.get('cutoff_aae_import_digest')}_{field.key}",
                            )
                    if st.form_submit_button("Valider le mapping", type="primary"):
                        try:
                            st.session_state["cutoff_aae_import_result"] = _mapping_from_choices(result, choices, include_hidden)
                            st.rerun()
                        except ValueError as exc:
                            st.error(str(exc), icon=":material/error:")
        st.write(f"Lignes lues : **{len(result.rows)}** · ignorées : **{len(result.ignored_rows)}** · ligne TOTAL : **{result.total_row or 'non repérée'}** · lignes masquées : **{len(result.hidden_rows)}**")
        if result.ignored_rows:
            with st.expander("Lignes ignorées", expanded=False):
                st.dataframe(pd.DataFrame(result.ignored_rows), hide_index=True, width="stretch")
        if result.alerts:
            with st.expander(f"Avertissements et contrôles ({len(result.alerts)}) ›", expanded=False):
                for alert in result.alerts:
                    st.warning(alert, icon=":material/warning:")
        default_account = st.selectbox("Compte par défaut si absent", list(ALLOWED_AAE_REVENUE_ACCOUNTS), key="cutoff_aae_default_account")
        conversion_failed = False
        preview = empty_aae_frame()
        preview_options: dict[str, Any] = {"warnings": [], "default_account": default_account, "confirm_type": type_confirmed}
        try:
            if result.status in {"pret", "type_incertain"} and type_confirmed:
                preview = apply_aae(to_aae_frame(result, options=preview_options), referential)
            controls = list(preview_options["warnings"])
            if len(preview):
                st.caption("Aperçu des 10 premières lignes normalisées")
                st.dataframe(preview.head(10), hide_index=True, width="stretch")
                report = reconcile(preview, result, referential)
                controls.extend(report["alerts"])
            for warning in preview_options["warnings"]:
                conversion_failed |= "conversion à vérifier" in warning
            if controls:
                with st.expander(f"Avertissements et contrôles ({len(controls)}) ›", expanded=False):
                    for message in controls:
                        st.warning(message, icon=":material/warning:")
        except (AaeImportError, ValueError) as exc:
            st.error(f"Normalisation impossible : {exc}", icon=":material/error:")
            conversion_failed = True
            report = {"alerts": []}
        non_empty = len(st.session_state["cutoff_aae_rows"]) > 0
        mode = st.radio("Mode d'import", ["Remplacer", "Ajouter"], index=1 if non_empty else 0, horizontal=True, key="cutoff_aae_import_mode")
        confirm_replace = st.checkbox("Je confirme le remplacement de la saisie existante", key="cutoff_aae_confirm_replace", disabled=mode != "Remplacer" or not non_empty)
        allowed = (not conversion_failed and result.status in {"pret", "type_incertain"} and type_confirmed and bool(result.rows)
                   and (mode != "Remplacer" or not non_empty or confirm_replace))
        if st.button("Importer dans la feuille de saisie", key="cutoff_aae_confirm_import", type="primary", disabled=not allowed):
            try:
                imported = apply_aae(to_aae_frame(result, options={"default_account": default_account, "warnings": [], "confirm_type": type_confirmed}), referential)
                merged = merge_aae_frames(st.session_state["cutoff_aae_rows"], imported, mode)
                st.session_state["cutoff_aae_rows"] = merged
                st.session_state["cutoff_aae_editor_version"] += 1
                st.session_state["cutoff_aae_editor_base_version"] = -1
                st.session_state["cutoff_aae_import_report"] = {
                    "Fichier": result.source_name, "Feuille": result.sheet_name, "En-tête": result.header_row,
                    "Type détecté": result.type_detecte, "Mapping": result.mapping,
                    "Confiance": {key: value.confidence for key, value in result.mapping.items()},
                    "Lignes importées": len(imported), "Lignes ignorées": result.ignored_rows,
                    "Alertes": result.alerts + preview_options["warnings"], "Rapprochement": report,
                }
                st.session_state["cutoff_aae_import_result"] = None
                st.session_state["cutoff_aae_import_digest"] = None
                st.session_state["cutoff_aae_uploader_version"] += 1
                st.session_state.pop("cutoff_aae_upload_content", None)
                _invalidate()
                st.session_state["cutoff_aae_import_success"] = f"{len(imported)} ligne(s) importée(s) dans la grille AAE."
                st.rerun()
            except (AaeImportError, ValueError) as exc:
                st.error(f"Import impossible : {exc}", icon=":material/error:")


def _preview_source(frame: pd.DataFrame, validation) -> pd.DataFrame:
    """Prépare les champs de filtrage liés à la position de la grille."""
    source = frame.copy(deep=True).reset_index(drop=True)
    source["Statut"] = validation.statuses.to_numpy()
    for column in ("Client", "Code analytique", "N° compte", "Source"):
        if column not in source.columns:
            source[column] = ""
        source[column] = source[column].fillna("").astype(str).str.strip()
    source["N° compte"] = source["N° compte"].str.replace(r"\.0$", "", regex=True)
    source["Origine"] = source["Source"].map(lambda value: "Import" if value.startswith("Import :") else "Manuel")
    return source


def filter_aae_journal(source: pd.DataFrame, journal: pd.DataFrame,
                       filters: dict[str, list[str]], kind: str = "Toutes") -> pd.DataFrame:
    """Filtre l'aperçu tout en conservant les attributs de contrôle."""
    mask = pd.Series(True, index=source.index)
    fields = {"client": "Client", "analytic": "Code analytique", "account": "N° compte",
              "status": "Statut", "source": "Origine"}
    for key, column in fields.items():
        if filters.get(key):
            mask &= source[column].isin(filters[key])
    if kind == "Valides":
        mask &= source["Statut"].isin(["valide", "valide_avertissement"])
    elif kind == "Invalides":
        mask &= source["Statut"].eq("invalide")
    selected = set(source.index[mask])
    positions = journal.attrs.get("source_positions", [])
    result = journal.iloc[[position for position, source_position in enumerate(positions)
                           if source_position in selected]].copy()
    result.attrs.update(journal.attrs)
    result.attrs["source_positions"] = [p for p in positions if p in selected]
    result.attrs["selected_source_positions"] = sorted(selected)
    return result


def _reset_aae_filters() -> None:
    for key in ("client", "analytic", "account", "status", "source", "kind"):
        st.session_state.pop(f"cutoff_aae_filter_{key}", None)


def render_aae_preview(computed: pd.DataFrame, date_cloture: date,
                       referential: dict[str, Decimal], *, show_processing: bool = False) -> None:
    """Valide les lignes et affiche automatiquement l'aperçu AAE filtrable."""
    with timed_processing(
        "cutoff_aae_last_processing_seconds",
        "Contrôles, génération et équilibrage de l’écriture AAE…",
        enabled=show_processing,
    ):
        validation = validate_aae(computed, date_cloture, referential)
        journal = build_aae_journal(computed, date_cloture, validation)
    balance = check_balance(journal)
    allowed = not validation.has_blocking and not journal.attrs.get("has_blocking", False) and balance["equilibre"]
    st.session_state["cutoff_aae_validation"] = validation
    st.session_state["cutoff_aae_journal"] = journal
    st.session_state["cutoff_aae_filtered_journal"] = journal
    render_processing_time("cutoff_aae_last_processing_seconds")
    counts = validation.statuses.value_counts()
    st.markdown("### Erreurs et avertissements")
    st.markdown(f"**Synthèse :** {counts.get('valide', 0)} valide(s) · "
                f"{counts.get('valide_avertissement', 0)} avec avertissement · "
                f"{counts.get('invalide', 0)} invalide(s)")
    if validation.errors:
        render_blocking_errors(validation.errors)
    if validation.warnings:
        with st.expander(f"Avertissements ({len(validation.warnings)})", expanded=False):
            for problem in validation.warnings:
                st.warning(f"Ligne {problem['line']} : {problem['message']}.")

    st.markdown("### Aperçu — Écriture comptable AAE")
    st.caption(f"{len(computed)} ligne(s) de saisie → {len(journal)} écriture(s). "
               f"Les lignes invalides ou à HT nul ne génèrent aucune écriture.")
    source = _preview_source(computed, validation)
    filters: dict[str, list[str]] = {}
    with st.expander("Filtres de l’aperçu AAE", expanded=True):
        columns = st.columns(6, gap="small")
        for column, (key, label) in zip(columns[:5], (("client", "Client"), ("analytic", "Code analytique"),
                                                      ("account", "N° compte"), ("status", "Statut"), ("source", "Source"))):
            options = sorted(value for value in source["Origine" if key == "source" else label].unique() if value)
            widget_key = f"cutoff_aae_filter_{key}"
            if widget_key in st.session_state:
                st.session_state[widget_key] = [value for value in st.session_state[widget_key] if value in options]
            filters[key] = column.multiselect(label, options, key=widget_key)
        kind = columns[5].selectbox("Lignes", ["Toutes", "Valides", "Invalides"], key="cutoff_aae_filter_kind")
        st.button("Réinitialiser les filtres", key="cutoff_aae_reset_filters", on_click=_reset_aae_filters)
    filtered = filter_aae_journal(source, journal, filters, kind)
    st.session_state["cutoff_aae_filtered_journal"] = filtered
    edited_filtered = editable_journal(filtered, "cutoff_aae_preview_journal")
    if not edited_filtered.equals(filtered):
        for column in edited_filtered.columns:
            journal.loc[edited_filtered.index, column] = edited_filtered[column]
        journal.attrs.update(filtered.attrs)
        filtered = edited_filtered
        st.session_state["cutoff_aae_journal"] = journal
        balance = check_balance(journal)
        allowed = (not validation.has_blocking
                   and not journal.attrs.get("has_blocking", False)
                   and balance["equilibre"])
        st.session_state["cutoff_aae_export_allowed"] = allowed
    left, right = st.columns(2)
    left.metric("Total débit général", f"{_money(balance['total_debit'])} €")
    right.metric("Total crédit général", f"{_money(balance['total_credit'])} €")
    subtotal = check_balance(filtered)
    st.caption(f"Sous-total filtré : débit {_money(subtotal['total_debit'])} € · "
               f"crédit {_money(subtotal['total_credit'])} € · {len(filtered)} écriture(s)")
    (st.success if balance["equilibre"] else st.error)(
        f"Écriture équilibrée : {'Oui' if balance['equilibre'] else 'Non'} · "
        f"Écart débit/crédit : {_money(balance['ecart'])} €",
        icon=":material/check_circle:" if balance["equilibre"] else ":material/error:",
    )
    if not allowed:
        st.warning("Export interdit : corrigez les erreurs bloquantes ou le déséquilibre.", icon=":material/lock:")
    render_aae_exports(computed, journal, filtered, date_cloture, allowed)


def render_aae_exports(rows: pd.DataFrame, journal: pd.DataFrame,
                       filtered: pd.DataFrame, closing: date, allowed: bool) -> None:
    """Prépare les téléchargements en mémoire sans modifier les données saisies."""
    st.markdown("### Exports AAE")
    respect_filters = st.checkbox("Respecter les filtres actifs", value=False, key="aae_export_filters")
    excel_labels = st.checkbox("Noms de colonnes Excel AAE", value=False, key="aae_export_labels")
    selected_rows = rows
    selected_journal = journal
    if respect_filters:
        selected_rows = rows.iloc[filtered.attrs.get("selected_source_positions", [])].copy()
        selected_journal = filtered
    payloads = {}
    if allowed:
        try:
            for mode in ("input", "ecriture", "both"):
                payloads[mode] = export_aae(
                    selected_rows, selected_journal, sheets=mode,
                    report=st.session_state.get("cutoff_aae_import_report"),
                    column_labels="excel" if excel_labels else "harmonise")
        except (AaeExportError, ValueError) as exc:
            st.error(f"Téléchargement impossible : {exc}")
            allowed = False
    prefix = f"Opencell_AAE_{closing:%Y-%m}"
    for column, (mode, label, suffix) in zip(st.columns(3), (
        ("input", "Télécharger les saisies AAE", "_saisies"),
        ("ecriture", "Télécharger l’écriture comptable AAE", "_ecritures"),
        ("both", "Télécharger les deux feuilles", ""),
    )):
        column.download_button(label, data=payloads.get(mode, b""),
                               file_name=f"{prefix}{suffix}.xlsx",
                               mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                               disabled=not allowed, key=f"aae_download_{mode}")


def render_aae(date_cloture: date) -> None:
    """Affiche la page AAE et sa grille manuelle."""
    init_aae_state()
    if st.session_state.get("cutoff_aae_closing_date") != date_cloture:
        st.session_state["cutoff_aae_closing_date"] = date_cloture
        _invalidate()
    referential = _referential()
    _load_draft_if_available(date_cloture)
    st.subheader("AAE — Avoirs à établir", anchor=False)
    st.caption(f"Mois de clôture : {date_cloture:%m/%Y} — Date de clôture : {date_cloture:%d/%m/%Y}")
    _render_import(date_cloture, referential)
    st.markdown('<div class="oc-cutoff-grid-title">Écritures AAE à saisir</div>', unsafe_allow_html=True)
    custom = list(st.session_state["cutoff_aae_custom_columns"])
    types = dict(st.session_state["cutoff_aae_custom_column_types"])
    version = st.session_state["cutoff_aae_editor_version"]
    if st.session_state.get("cutoff_aae_editor_base_version") != version:
        st.session_state["cutoff_aae_editor_base"] = editor_frame(st.session_state["cutoff_aae_rows"], types)
        st.session_state["cutoff_aae_editor_base_version"] = version
    # Le statut est calculé avant l'édition et affiché en lecture seule.
    validation_before = validate_aae(st.session_state["cutoff_aae_rows"], date_cloture, referential)
    base = st.session_state["cutoff_aae_editor_base"].copy()
    base["Statut"] = validation_before.statuses.to_numpy()
    edited = numbered_data_editor(
        base, key=f"cutoff_aae_editor_v{version}",
        num_rows="dynamic", hide_index=True, width="stretch", row_height=34,
        column_order=["Sélection", *AAE_COLUMNS, *custom, "Source", "Ligne fichier", "Statut"],
        column_config=_editor_config(custom, types),
        disabled=[*AAE_CALCULATED_COLUMNS, "Source", "Ligne fichier", "Statut"],
    )
    computed = _persist_editor(edited, referential)
    _row_actions(edited)
    _custom_columns()
    _draft_controls()
    totals = compute_totals(computed)
    st.markdown(
        f'<div class="oc-cutoff-total"><b>TOTAL AVOIRS À ÉTABLIR</b>'
        f'<span>Total HT : {_money(totals["total_ht"])} €</span>'
        f'<span>Total TVA : {_money(totals["total_tva"])} €</span>'
        f'<span>Total TTC : {_money(totals["total_ttc"])} €</span></div>',
        unsafe_allow_html=True,
    )
    if totals["coherent"]:
        st.success("Contrôle cohérent : Total TTC = Total HT + Total TVA.", icon=":material/check_circle:")
    else:
        st.error("Incohérence des totaux : Total TTC est différent de HT + TVA.", icon=":material/error:")
    validate_clicked = st.button(
        "Valider et générer l’écriture comptable",
        key="cutoff_aae_validate", type="primary", icon=":material/check_circle:",
        help="Contrôle les lignes et génère l’aperçu comptable. Toute modification nécessite une nouvelle validation.",
    )
    if validate_clicked:
        st.session_state["cutoff_aae_validated"] = True
        st.session_state["cutoff_aae_generation_requested"] = True
    if not st.session_state.get("cutoff_aae_validated", False):
        st.info("Modifiez les cellules si nécessaire, puis cliquez sur « Valider et générer l’écriture comptable ».", icon=":material/edit_document:")
        return
    render_aae_preview(
        computed,
        date_cloture,
        referential,
        show_processing=st.session_state.pop("cutoff_aae_generation_requested", False),
    )
    st.info("Cliquez sur les cellules pour saisir ou modifier les avoirs. La TVA et le TTC sont recalculés automatiquement.", icon=":material/edit_document:")
