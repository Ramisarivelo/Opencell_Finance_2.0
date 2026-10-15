"""Page Streamlit CCA : grille manuelle et total dynamique.

La page orchestre le moteur pur ``cca.py`` et l'import avec confirmation.
Les filtres avancés et les exports viennent ensuite ; aucune règle
métier n'est dupliquée dans l'interface.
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

from opencell.cutoff.cca import apply_cca, compute_totals
from opencell.cutoff.cca_validation import validate_cca
from opencell.cutoff.cca_journal import build_cca_journal, check_balance
from opencell.cutoff.cca_import import CCA_SPEC, CcaImportError, reconcile, to_cca_frame
from opencell.cutoff.detection import ColumnMapping, DetectionError, DetectionResult, detect, detect_rows
from opencell.export.excel import CcaExportError, export_cca
from opencell.ui.cutoff_preview import editable_journal
from opencell.ui.cutoff_timing import render_processing_time, timed_processing
from opencell.ui.issue_display import render_blocking_errors
from opencell.cutoff.schema import (
    CCA_ALL_COLUMNS, CCA_CALCULATED_COLUMNS, empty_cca_frame,
    normalize_custom_column_name,
)


def init_cca_state() -> None:
    """Initialise les clés CCA sans écraser une saisie existante."""
    defaults = {
        "cutoff_cca_rows": empty_cca_frame(),
        "cutoff_cca_custom_columns": [],
        "cutoff_cca_custom_column_types": {},
        "cutoff_cca_editor_version": 0,
        "cutoff_cca_editor_base_version": -1,
        "cutoff_cca_closing_date": None,
        "cutoff_cca_validation": None,
        "cutoff_cca_validated": False,
        "cutoff_cca_import_result": None,
        "cutoff_cca_import_digest": None,
        "cutoff_cca_import_notice": None,
        "cutoff_cca_import_report": None,
        "cutoff_cca_upload_content": b"",
        "cutoff_cca_upload_name": "",
        "cutoff_cca_uploader_version": 0,
    }
    for key, value in defaults.items():
        st.session_state.setdefault(key, value)


def recalculate_cca_frame(rows: pd.DataFrame, date_cloture: date, config: Any = None) -> pd.DataFrame:
    """Point d'entrée pur de la grille, testable sans Streamlit."""
    return apply_cca(rows, date_cloture, config)


def _value_or_none(value: Any) -> Any:
    if value is None or value is pd.NA or value is pd.NaT:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    return value


def _money(value: Decimal) -> str:
    return f"{value:,.2f}".replace(",", " ").replace(".", ",")


def editor_frame(rows: pd.DataFrame, custom_types: dict[str, str] | None = None) -> pd.DataFrame:
    """Prépare une vue éditable sans modifier la source Decimal."""
    custom_types = custom_types or {}
    frame = rows.copy(deep=True).reset_index(drop=True)
    for column in frame.columns:
        if column == "Date facture":
            def display_invoice(value: Any) -> str | None:
                value = _value_or_none(value)
                if value is None:
                    return None
                if isinstance(value, str):
                    return value.strip()
                if hasattr(value, "strftime"):
                    return value.strftime("%d/%m/%Y")
                return str(value)
            frame[column] = frame[column].map(display_invoice).astype("string")
        elif column == "Prorata":
            frame[column] = frame[column].map(
                lambda value: None if _value_or_none(value) is None else f"{float(value) * 100:.2f} %"
            ).astype("string")
        elif column in {"Montant HT", "CCA", "Charge de l'exercice", "CCA forcé"} or custom_types.get(column) == "nombre":
            frame[column] = frame[column].map(_value_or_none).map(
                lambda value: None if value is None else float(value)
            ).astype("Float64")
        elif column in {"Date début", "Date fin"} or custom_types.get(column) == "date":
            frame[column] = pd.to_datetime(frame[column], errors="coerce")
        elif column in {"Jours période", "Jours restants", "Ligne fichier"}:
            frame[column] = pd.to_numeric(frame[column], errors="coerce").astype("Int64")
        else:
            frame[column] = frame[column].map(_value_or_none).astype("string")
    frame.insert(0, "Sélection", False)
    return frame


def _editor_config(custom_columns: list[str], custom_types: dict[str, str]) -> dict[str, Any]:
    config: dict[str, Any] = {
        "Date facture": st.column_config.TextColumn("Date facture", help="JJ/MM/AAAA ou FNP"),
        "Fournisseur": st.column_config.TextColumn("Fournisseur", width="large"),
        "Date début": st.column_config.DateColumn("Date début", format="DD/MM/YYYY"),
        "Date fin": st.column_config.DateColumn("Date fin", format="DD/MM/YYYY"),
        "N° compte": st.column_config.TextColumn("N° compte", help="Compte de charge de classe 6"),
        "Montant HT": st.column_config.NumberColumn("Montant HT", format="%.2f"),
        "Analytique": st.column_config.TextColumn("Analytique", width="medium"),
        "Jours période": st.column_config.NumberColumn("Jours période", format="%d", disabled=True),
        "Jours restants": st.column_config.NumberColumn("Jours restants", format="%d", disabled=True),
        "Prorata": st.column_config.TextColumn("Prorata", disabled=True),
        "CCA": st.column_config.NumberColumn("CCA", format="%.2f", disabled=True),
        "Charge de l'exercice": st.column_config.NumberColumn("Charge de l'exercice", format="%.2f", disabled=True),
        "CCA forcé": st.column_config.NumberColumn("CCA forcé", format="%.2f", help="Montant manuel avec justification dans Note"),
        "Note": st.column_config.TextColumn("Note", width="large"),
        "Source": st.column_config.TextColumn("Source", disabled=True),
        "Ligne fichier": st.column_config.NumberColumn("Ligne fichier", format="%d", disabled=True),
        "Statut": st.column_config.TextColumn("Statut", disabled=True),
    }
    for name in custom_columns:
        kind = custom_types.get(name, "texte")
        config[name] = (st.column_config.NumberColumn(name, format="%.2f") if kind == "nombre" else
                        st.column_config.DateColumn(name, format="DD/MM/YYYY") if kind == "date" else
                        st.column_config.TextColumn(name))
    return config


def _invalidate() -> None:
    st.session_state["cutoff_cca_validation"] = None


@st.cache_data(show_spinner=False)
def _detect_cached(content: bytes, name: str, include_hidden: bool, sheet_name: str | None = None) -> DetectionResult:
    """Évite de relire le même classeur à chaque rerun Streamlit."""
    options: dict[str, Any] = {"include_hidden": include_hidden}
    if sheet_name:
        options["sheet_name"] = sheet_name
    return detect(content, name, CCA_SPEC, options)


def merge_cca_frames(existing: pd.DataFrame, imported: pd.DataFrame, mode: str) -> pd.DataFrame:
    """Fusionne une importation sans modifier les DataFrames reçus."""
    if mode not in {"Remplacer", "Ajouter"}:
        raise ValueError("Mode d'import CCA inconnu.")
    if mode == "Remplacer":
        return imported.copy(deep=True).reset_index(drop=True)
    columns = list(dict.fromkeys([*existing.columns, *imported.columns]))
    return pd.concat([existing.reindex(columns=columns), imported.reindex(columns=columns)], ignore_index=True)


def _mapping_from_choices(result: DetectionResult, choices: dict[str, str], include_hidden: bool) -> DetectionResult:
    """Reconstruit la détection après modification manuelle du mapping."""
    if result.sheet is None or result.header_row is None:
        return result
    updated = deepcopy(result)
    headers = updated.sheet.values[updated.header_row - 1]
    mapping: dict[str, ColumnMapping] = {}
    for field in CCA_SPEC.champs:
        selected = choices.get(field.key, "")
        if not selected or selected == "— non mappé —":
            continue
        try:
            index = next(i for i, value in enumerate(headers) if str(value) == selected)
        except StopIteration:
            continue
        quality = updated.mapping.get(field.key).confidence if field.key in updated.mapping else 0.6
        mapping[field.key] = ColumnMapping(
            field.key, index, str(selected), quality,
            "vert" if quality >= 0.8 else "orange" if quality >= 0.5 else "rouge",
            quality, 0.0,
        )
    indexes = [item.column_index for item in mapping.values()]
    if len(indexes) != len(set(indexes)):
        raise ValueError("Une colonne du fichier ne peut correspondre à plusieurs champs CCA.")
    rows, ignored, total_row, total_values = detect_rows(
        updated.sheet, updated.header_row, mapping, CCA_SPEC, include_hidden=include_hidden
    )
    updated.mapping, updated.rows, updated.ignored_rows = mapping, rows, ignored
    updated.total_row, updated.total_values = total_row, total_values
    required = {field.key for field in CCA_SPEC.champs if field.obligatoire}
    if not required.issubset(mapping):
        updated.status = "mapping_incomplet"
    elif updated.type_detecte == "inconnu":
        updated.status = "type_incertain"
    elif updated.type_detecte != "cca":
        updated.status = "type_incompatible"
    else:
        updated.status = "pret"
    return updated


def _render_import(date_cloture: date) -> None:
    """Téléversement, rapport et confirmation explicite de l'import CCA."""
    with st.expander("Importer un fichier CCA", expanded=False):
        st.caption("Formats acceptés : Excel (.xlsx/.xlsm) ou CSV. Aucune ligne n'est ajoutée avant confirmation.")
        success = st.session_state.pop("cutoff_cca_import_success", None)
        if success:
            st.success(success, icon=":material/check_circle:")
        report = st.session_state.get("cutoff_cca_import_report")
        if report:
            with st.expander("Dernier rapport d’import", expanded=False):
                st.write(report)
        st.caption("Les montants CCA du fichier servent au rapprochement uniquement : ils sont recalculés à la clôture choisie.")
        version = st.session_state["cutoff_cca_uploader_version"]
        upload = st.file_uploader("Fichier CCA", type=["xlsx", "xlsm", "csv"], key=f"cutoff_cca_uploader_v{version}")
        ignore_hidden = st.checkbox("Ignorer les lignes masquées", value=False, key="cutoff_cca_ignore_hidden")
        include_hidden = not ignore_hidden
        content = st.session_state.get("cutoff_cca_upload_content", b"")
        upload_name = st.session_state.get("cutoff_cca_upload_name", "")
        if upload is not None:
            content, upload_name = upload.getvalue(), upload.name
            st.session_state["cutoff_cca_upload_content"] = content
            st.session_state["cutoff_cca_upload_name"] = upload_name
            digest = hashlib.sha256(content + str(include_hidden).encode()).hexdigest()
            if digest != st.session_state.get("cutoff_cca_import_digest"):
                try:
                    st.session_state["cutoff_cca_import_result"] = _detect_cached(content, upload_name, include_hidden)
                    st.session_state["cutoff_cca_import_digest"] = digest
                    st.session_state["cutoff_cca_import_notice"] = None
                except (DetectionError, ValueError) as exc:
                    st.session_state["cutoff_cca_import_result"] = None
                    st.session_state["cutoff_cca_import_digest"] = digest
                    st.session_state["cutoff_cca_import_notice"] = str(exc)
        notice = st.session_state.get("cutoff_cca_import_notice")
        if notice:
            st.error(f"Import impossible : {notice}", icon=":material/error:")
        result = st.session_state.get("cutoff_cca_import_result")
        if not isinstance(result, DetectionResult):
            return

        candidates = [item["sheet"] for item in result.sheet_candidates]
        if result.sheet_name and result.sheet_name not in candidates:
            candidates.insert(0, result.sheet_name)
        if len(candidates) > 1:
            selected_sheet = st.selectbox(
                "Feuille détectée", candidates,
                index=candidates.index(result.sheet_name) if result.sheet_name in candidates else 0,
                key=f"cutoff_cca_import_sheet_{st.session_state.get('cutoff_cca_import_digest')}",
            )
            if selected_sheet != result.sheet_name and st.button("Analyser cette feuille", key="cutoff_cca_reanalyze_sheet"):
                try:
                    st.session_state["cutoff_cca_import_result"] = _detect_cached(content, upload_name, include_hidden, selected_sheet)
                    st.rerun()
                except (DetectionError, ValueError) as exc:
                    st.error(f"Analyse impossible : {exc}", icon=":material/error:")

        st.write(f"**Type détecté :** {result.type_detecte or 'incertain'} · **Confiance :** {result.type_confiance:.0%}")
        st.write(f"**Feuille :** {result.sheet_name or 'à choisir'} · **En-tête :** {result.header_row or 'non trouvé'}")
        if result.status == "type_incompatible":
            st.error("Ce fichier n'est pas un fichier CCA. L'import est bloqué.", icon=":material/block:")
        type_confirmed = result.status != "type_incertain"
        if result.status == "type_incertain":
            type_confirmed = st.checkbox("Je confirme que ce fichier est un fichier CCA", key="cutoff_cca_confirm_type")
            st.warning("Le type de feuille est incertain : confirmez explicitement avant de continuer.", icon=":material/warning:")
        if result.status == "mapping_incomplet":
            st.warning("Le mapping est incomplet. Sélectionnez les colonnes obligatoires manquantes.", icon=":material/warning:")
        with st.expander("Correspondance des colonnes ›", expanded=False):
            if result.mapping:
                st.dataframe(pd.DataFrame([
                    {"Champ": item.field, "Colonne": item.column_name,
                     "Confiance": f"{item.confidence:.0%}", "État": item.status}
                    for item in result.mapping.values()
                ]), hide_index=True, width="stretch")
            if result.sheet is not None and result.header_row:
                headers = [str(value) for value in result.sheet.values[result.header_row - 1]]
                choices: dict[str, str] = {}
                with st.form("cutoff_cca_mapping_form"):
                    st.markdown("**Correspondance des colonnes**")
                    mapping_columns = st.columns(len(CCA_SPEC.champs), gap="small")
                    for column, field in zip(mapping_columns, CCA_SPEC.champs):
                        current = result.mapping.get(field.key)
                        options = ["— non mappé —", *headers]
                        default = headers.index(current.column_name) + 1 if current and current.column_name in headers else 0
                        with column:
                            choices[field.key] = st.selectbox(
                                f"{field.libelle}{' *' if field.obligatoire else ''}", options,
                                index=default,
                                key=f"cutoff_cca_mapping_{version}_{st.session_state.get('cutoff_cca_import_digest')}_{field.key}",
                            )
                    if st.form_submit_button("Valider le mapping", type="primary"):
                        try:
                            st.session_state["cutoff_cca_import_result"] = _mapping_from_choices(result, choices, include_hidden)
                            st.rerun()
                        except ValueError as exc:
                            st.error(str(exc), icon=":material/error:")
        st.write(f"Lignes détectées : **{len(result.rows)}** · ignorées : **{len(result.ignored_rows)}** · ligne TOTAL : **{result.total_row or 'non repérée'}** · lignes masquées : **{len(result.hidden_rows)}**")
        if result.ignored_rows:
            with st.expander("Lignes ignorées", expanded=False):
                st.dataframe(pd.DataFrame(result.ignored_rows), hide_index=True, width="stretch")
        if result.alerts:
            with st.expander(f"Avertissements et contrôles ({len(result.alerts)}) ›", expanded=False):
                for alert in result.alerts:
                    st.warning(alert, icon=":material/warning:")
        conversion_failed = False
        preview = empty_cca_frame()
        preview_options: dict[str, Any] = {"warnings": [], "confirm_type": type_confirmed}
        try:
            if result.status in {"pret", "type_incertain"} and type_confirmed:
                imported_preview = to_cca_frame(result, options=preview_options)
                preview = apply_cca(imported_preview, date_cloture)
                reconciliation = reconcile(imported_preview, result, date_cloture)
                controls = [*preview_options["warnings"], *reconciliation["alerts"]]
                if controls:
                    with st.expander(f"Avertissements et contrôles ({len(controls)}) ›", expanded=False):
                        for message in controls:
                            st.warning(message, icon=":material/warning:")
                if len(preview):
                    st.caption("Aperçu des 10 premières lignes normalisées")
                    st.dataframe(editor_frame(preview.head(10)), hide_index=True, width="stretch")
        except (CcaImportError, ValueError) as exc:
            st.error(f"Normalisation impossible : {exc}", icon=":material/error:")
            conversion_failed = True

        non_empty = len(st.session_state["cutoff_cca_rows"]) > 0
        mode = st.radio("Mode d'import", ["Remplacer", "Ajouter"], index=1 if non_empty else 0,
                        horizontal=True, key="cutoff_cca_import_mode")
        confirm = st.checkbox(
            "Je confirme le remplacement de la saisie existante",
            key="cutoff_cca_import_confirm_replace",
            disabled=mode != "Remplacer" or not non_empty,
        )
        allowed = (not conversion_failed and result.status in {"pret", "type_incertain"} and len(result.rows) > 0
                   and type_confirmed and (mode != "Remplacer" or not non_empty or confirm))
        if st.button("Importer dans la feuille de saisie", key="cutoff_cca_confirm_import", type="primary", disabled=not allowed):
            try:
                imported = apply_cca(to_cca_frame(result, options={"warnings": [], "confirm_type": type_confirmed}), date_cloture)
                merged = merge_cca_frames(st.session_state["cutoff_cca_rows"], imported, mode)
                st.session_state["cutoff_cca_rows"] = apply_cca(merged, date_cloture)
                st.session_state["cutoff_cca_import_report"] = {
                    "Fichier": result.source_name, "Feuille": result.sheet_name,
                    "En-tête": result.header_row, "Lignes importées": len(imported),
                    "Lignes ignorées": result.ignored_rows, "Alertes": result.alerts + preview_options["warnings"],
                    "Rapprochement": reconcile(imported, result, date_cloture),
                }
                st.session_state["cutoff_cca_editor_version"] += 1
                st.session_state["cutoff_cca_editor_base_version"] = -1
                st.session_state["cutoff_cca_uploader_version"] += 1
                st.session_state["cutoff_cca_import_result"] = None
                st.session_state["cutoff_cca_import_digest"] = None
                st.session_state.pop("cutoff_cca_upload_content", None)
                st.session_state.pop("cutoff_cca_upload_name", None)
                _invalidate()
                st.session_state["cutoff_cca_import_success"] = f"{len(imported)} ligne(s) importée(s) dans la grille CCA."
                st.rerun()
            except (CcaImportError, ValueError) as exc:
                st.error(f"Import impossible : {exc}", icon=":material/error:")



def _draft_base() -> Path:
    import os
    return Path(os.environ.get("OPENCELL_CUTOFF_DRAFT_DIR", Path(__file__).resolve().parents[3] / "data" / "cutoff"))


def _load_draft_if_available(date_cloture: date) -> None:
    month = date_cloture.strftime("%Y-%m")
    loaded_key = "cutoff_cca_draft_loaded_month"
    if st.session_state.get(loaded_key) == month:
        return
    st.session_state[loaded_key] = month
    if len(st.session_state["cutoff_cca_rows"]) or st.session_state["cutoff_cca_custom_columns"]:
        return
    try:
        draft = load_draft("CCA", month, _draft_base())
    except DraftError as exc:
        st.session_state["cutoff_cca_draft_notice"] = ("error", str(exc))
        return
    if draft is None:
        return
    rows = draft["rows"]
    if not set(CCA_ALL_COLUMNS).issubset(rows.columns):
        st.session_state["cutoff_cca_draft_notice"] = ("error", "Le brouillon ne contient pas toutes les colonnes CCA requises.")
        return
    st.session_state["cutoff_cca_rows"] = rows
    st.session_state["cutoff_cca_custom_columns"] = draft["custom_columns"]
    st.session_state["cutoff_cca_custom_column_types"] = draft["custom_column_types"]
    st.session_state["cutoff_cca_editor_version"] += 1
    st.session_state["cutoff_cca_editor_base_version"] = -1
    saved_at = draft.get("saved_at") or "date inconnue"
    st.session_state["cutoff_cca_draft_notice"] = ("success", f"Brouillon du {month[5:]}/{month[:4]} chargé (dernière modification : {saved_at}).")


def _draft_controls() -> None:
    month = st.session_state["cutoff_cca_closing_date"].strftime("%Y-%m")
    target = draft_path("CCA", month, _draft_base())
    notice = st.session_state.pop("cutoff_cca_draft_notice", None)
    if notice:
        (st.error if notice[0] == "error" else st.success)(notice[1])
    with st.expander("Brouillon local", expanded=False):
        if target.exists():
            st.caption(f"Un brouillon existe pour {month[5:]}/{month[:4]}.")
            overwrite = st.checkbox("Confirmer le remplacement du brouillon existant", key="cutoff_cca_confirm_overwrite")
        else:
            overwrite = False
        save_col, reset_col = st.columns(2)
        with save_col:
            if st.button("Enregistrer le brouillon", key="cutoff_cca_save_draft", type="primary"):
                if target.exists() and not overwrite:
                    st.warning("Confirmez le remplacement avant d'écraser le brouillon existant.", icon=":material/warning:")
                else:
                    try:
                        save_draft("CCA", month, st.session_state["cutoff_cca_rows"],
                                   st.session_state["cutoff_cca_custom_columns"], _draft_base(),
                                   custom_column_types=st.session_state["cutoff_cca_custom_column_types"], overwrite=overwrite)
                        st.success(f"Brouillon {month[5:]}/{month[:4]} enregistré.")
                    except DraftError as exc:
                        st.error(str(exc), icon=":material/error:")
        with reset_col:
            confirm_reset = st.checkbox("Confirmer la remise à zéro", key="cutoff_cca_confirm_reset")
            if st.button("Repartir de zéro", key="cutoff_cca_reset_draft"):
                if not confirm_reset:
                    st.warning("Confirmez la remise à zéro avant d'effacer la saisie en cours.", icon=":material/warning:")
                else:
                    st.session_state["cutoff_cca_rows"] = empty_cca_frame()
                    st.session_state["cutoff_cca_custom_columns"] = []
                    st.session_state["cutoff_cca_custom_column_types"] = {}
                    st.session_state["cutoff_cca_editor_version"] += 1
                    st.session_state["cutoff_cca_editor_base_version"] = -1
                    st.rerun()

def _persist_editor(edited: pd.DataFrame, date_cloture: date) -> pd.DataFrame:
    rows = edited.drop(columns=["Sélection", "Statut"], errors="ignore").copy(deep=True)
    if "Source" not in rows.columns:
        rows["Source"] = None
    for index, row in rows.iterrows():
        has_data = any(_value_or_none(row.get(column)) not in (None, "")
                       for column in ("Fournisseur", "Montant HT", "Analytique", "Date début", "Date fin"))
        if has_data and _value_or_none(row.get("Source")) in (None, ""):
            rows.at[index, "Source"] = "Manuel"
    computed = recalculate_cca_frame(rows, date_cloture)
    current = st.session_state["cutoff_cca_rows"]
    custom_types = st.session_state["cutoff_cca_custom_column_types"]
    if not editor_frame(computed, custom_types).equals(editor_frame(current, custom_types)):
        st.session_state["cutoff_cca_rows"] = computed
        # The key stays stable during cell edits, preserving the viewport.
        st.session_state["cutoff_cca_editor_base"] = editor_frame(computed, custom_types)
        st.session_state["cutoff_cca_editor_base_version"] = st.session_state["cutoff_cca_editor_version"]
        _invalidate()
    return computed


def _row_actions(edited: pd.DataFrame) -> None:
    selected = edited.index[edited.get("Sélection", False).fillna(False).astype(bool)].tolist()
    left, right = st.columns(2)
    duplicate = left.button("Dupliquer les lignes sélectionnées", key="cutoff_cca_duplicate_rows", disabled=not selected)
    delete = right.button("Supprimer les lignes sélectionnées", key="cutoff_cca_delete_rows", disabled=not selected)
    if duplicate or delete:
        rows = st.session_state["cutoff_cca_rows"]
        rows = (pd.concat([rows, rows.loc[selected].copy()], ignore_index=True)
                if duplicate else rows.drop(index=selected).reset_index(drop=True))
        st.session_state["cutoff_cca_rows"] = rows
        st.session_state["cutoff_cca_editor_version"] += 1
        st.session_state["cutoff_cca_editor_base_version"] = -1
        _invalidate()
        st.rerun()


def _custom_columns() -> None:
    custom = list(st.session_state["cutoff_cca_custom_columns"])
    types = dict(st.session_state["cutoff_cca_custom_column_types"])
    with st.expander("Colonnes personnalisées", expanded=False):
        st.caption("Ces colonnes restent dans la saisie CCA et ne sont pas reprises dans l'écriture comptable.")
        with st.form("cutoff_cca_add_column"):
            name = st.text_input("Nom de la colonne", placeholder="Commentaire")
            kind = st.selectbox("Type", ["texte", "nombre", "date"], key="cutoff_cca_column_type")
            if st.form_submit_button("Ajouter la colonne", type="primary"):
                try:
                    clean = normalize_custom_column_name(name, [*CCA_ALL_COLUMNS, *custom])
                    rows = st.session_state["cutoff_cca_rows"].copy()
                    rows[clean] = pd.Series([None] * len(rows), index=rows.index, dtype="object")
                    st.session_state["cutoff_cca_rows"] = rows
                    st.session_state["cutoff_cca_custom_columns"] = [*custom, clean]
                    st.session_state["cutoff_cca_custom_column_types"] = {**types, clean: kind}
                    st.session_state["cutoff_cca_editor_version"] += 1
                    st.session_state["cutoff_cca_editor_base_version"] = -1
                    _invalidate()
                    st.rerun()
                except ValueError as exc:
                    st.error(str(exc), icon=":material/error:")
        if custom:
            remove = st.selectbox("Colonne à supprimer", custom, key="cutoff_cca_remove_column")
            if st.button("Supprimer la colonne", key="cutoff_cca_delete_column"):
                st.session_state["cutoff_cca_rows"] = st.session_state["cutoff_cca_rows"].drop(columns=[remove], errors="ignore")
                st.session_state["cutoff_cca_custom_columns"] = [column for column in custom if column != remove]
                st.session_state["cutoff_cca_custom_column_types"] = {column: value for column, value in types.items() if column != remove}
                st.session_state["cutoff_cca_editor_version"] += 1
                st.session_state["cutoff_cca_editor_base_version"] = -1
                _invalidate()
                st.rerun()



_FILTER_FIELDS = {
    "supplier": "Fournisseur",
    "analytic": "Analytique",
    "account": "N° compte",
    "status": "Statut",
    "source": "Origine",
}


def preview_source(frame: pd.DataFrame, validation: Any) -> pd.DataFrame:
    """Prépare les métadonnées de filtre sans modifier la grille source."""
    source = frame.copy(deep=True).reset_index(drop=True)
    source["Statut"] = validation.statuses.to_numpy()
    for column in ("Fournisseur", "Analytique", "N° compte", "Source"):
        if column not in source.columns:
            source[column] = ""
        source[column] = source[column].fillna("").astype(str).str.strip()
    source["N° compte"] = source["N° compte"].str.replace(r"\.0$", "", regex=True)
    source["Origine"] = source["Source"].map(
        lambda value: "Import" if value.startswith("Import :") else ("Manuel" if value else "")
    )
    return source


def filter_cca_journal(source: pd.DataFrame, journal: pd.DataFrame,
                       filters: dict[str, list[str]], kind: str = "Toutes") -> pd.DataFrame:
    """Filtre les deux blocs du journal par position source, sans altérer le général."""
    mask = pd.Series(True, index=source.index)
    for key, column in _FILTER_FIELDS.items():
        values = filters.get(key) or []
        if values:
            mask &= source[column].isin(values)
    if kind == "Valides":
        mask &= source["Statut"].isin(["valide", "valide_avertissement", "sans_cca"])
    elif kind == "Invalides":
        mask &= source["Statut"].eq("invalide")
    selected = set(source.index[mask])
    positions = journal.attrs.get("source_positions", [])
    result = journal.iloc[[i for i, pos in enumerate(positions) if pos in selected]].copy()
    result.attrs.update(journal.attrs)
    result.attrs["source_positions"] = [pos for pos in positions if pos in selected]
    result.attrs["selected_source_positions"] = sorted(selected)
    return result


def _reset_cca_filters() -> None:
    for key in (*_FILTER_FIELDS, "kind"):
        st.session_state.pop(f"cutoff_cca_filter_{key}", None)


def render_cca_preview(computed: pd.DataFrame, date_cloture: date, *, show_processing: bool = False) -> None:
    """Valide la grille et affiche le journal CCA filtrable automatiquement."""
    with timed_processing(
        "cutoff_cca_last_processing_seconds",
        "Contrôles, génération et équilibrage de l’écriture CCA…",
        enabled=show_processing,
    ):
        validation = validate_cca(computed, date_cloture)
        journal = build_cca_journal(computed, date_cloture, validation)
    balance = check_balance(journal)
    allowed = not validation.has_blocking and not journal.attrs.get("has_blocking", False) and balance["equilibre"]
    st.session_state["cutoff_cca_validation"] = validation
    st.session_state["cutoff_cca_journal"] = journal
    st.session_state["cutoff_cca_export_allowed"] = allowed
    render_processing_time("cutoff_cca_last_processing_seconds")
    counts = validation.statuses.value_counts()

    st.markdown("### Erreurs et avertissements")
    st.markdown(
        f"**Synthèse :** {counts.get('valide', 0)} valide(s) · "
        f"{counts.get('valide_avertissement', 0)} avec avertissement · "
        f"{counts.get('sans_cca', 0)} sans CCA · {counts.get('invalide', 0)} invalide(s)"
    )
    if validation.errors:
        render_blocking_errors(validation.errors)
    if validation.warnings:
        with st.expander(f"Avertissements ({len(validation.warnings)})", expanded=False):
            for problem in validation.warnings:
                st.warning(f"Ligne {problem['line']} : {problem['message']}.")
    infos = [problem for problem in validation.problems if problem["severity"] == "info"]
    if infos:
        with st.expander("Informations sur les périodes", expanded=False):
            for problem in infos:
                st.caption(f"Ligne {problem['line']} : {problem['message']}.")

    st.markdown("### Aperçu — Écriture comptable CCA")
    st.caption(
        f"{len(computed)} ligne(s) de saisie → {len(journal)} écriture(s). "
        f"Les lignes sans CCA ou invalides ne génèrent aucune écriture."
    )
    source = preview_source(computed, validation)
    filters: dict[str, list[str]] = {}
    with st.expander("Filtres de l’aperçu CCA", expanded=True):
        columns = st.columns(6, gap="small")
        for column, (key, label) in zip(columns[:5], _FILTER_FIELDS.items()):
            options = sorted(value for value in source[label].unique() if value)
            widget_key = f"cutoff_cca_filter_{key}"
            if widget_key in st.session_state:
                st.session_state[widget_key] = [value for value in st.session_state[widget_key] if value in options]
            filters[key] = column.multiselect(label, options, key=widget_key)
        kind = columns[5].selectbox("Lignes", ["Toutes", "Valides", "Invalides"], key="cutoff_cca_filter_kind")
        st.button("Réinitialiser les filtres", key="cutoff_cca_reset_filters", on_click=_reset_cca_filters)
    filtered = filter_cca_journal(source, journal, filters, kind)
    st.session_state["cutoff_cca_filtered_journal"] = filtered
    edited_filtered = editable_journal(filtered, "cutoff_cca_preview_journal")
    if not edited_filtered.equals(filtered):
        for column in edited_filtered.columns:
            journal.loc[edited_filtered.index, column] = edited_filtered[column]
        journal.attrs.update(filtered.attrs)
        filtered = edited_filtered
        st.session_state["cutoff_cca_journal"] = journal
        balance = check_balance(journal)
        allowed = (not validation.has_blocking
                   and not journal.attrs.get("has_blocking", False)
                   and balance["equilibre"])
        st.session_state["cutoff_cca_export_allowed"] = allowed

    left, right = st.columns(2)
    left.metric("Total débit général", f"{_money(balance['total_debit'])} €")
    right.metric("Total crédit général", f"{_money(balance['total_credit'])} €")
    subtotal = check_balance(filtered)
    st.caption(
        f"Sous-total filtré : débit {_money(subtotal['total_debit'])} € · "
        f"crédit {_money(subtotal['total_credit'])} € · {len(filtered)} écriture(s)"
    )
    (st.success if balance["equilibre"] else st.error)(
        f"Écriture équilibrée : {'Oui' if balance['equilibre'] else 'Non'} · "
        f"Écart débit/crédit : {_money(balance['ecart'])} €",
        icon=":material/check_circle:" if balance["equilibre"] else ":material/error:",
    )
    if not allowed:
        st.warning("Écriture non publiable : corrigez les erreurs bloquantes ou le déséquilibre.", icon=":material/lock:")



def render_cca_exports(rows: pd.DataFrame, date_cloture: date) -> None:
    """Expose les trois exports CCA en mémoire, désactivés si non publiables."""
    journal = st.session_state.get("cutoff_cca_journal")
    filtered = st.session_state.get("cutoff_cca_filtered_journal")
    allowed = bool(st.session_state.get("cutoff_cca_export_allowed", False))
    if not isinstance(journal, pd.DataFrame) or not isinstance(filtered, pd.DataFrame):
        return
    st.markdown("### Exports CCA")
    respect_filters = st.checkbox("Respecter les filtres actifs", value=False, key="cutoff_cca_export_filters")
    selected_positions = filtered.attrs.get("selected_source_positions", list(range(len(rows)))) if respect_filters else list(range(len(rows)))
    selected_rows = rows.iloc[selected_positions].copy() if selected_positions else rows.iloc[0:0].copy()
    selected_journal = filtered if respect_filters else journal
    payloads: dict[str, bytes] = {}
    if allowed:
        try:
            for mode in ("input", "ecriture", "both"):
                payloads[mode] = export_cca(
                    selected_rows, selected_journal, sheets=mode,
                    report=st.session_state.get("cutoff_cca_import_report") if mode == "both" else None,
                )
        except (CcaExportError, ValueError) as exc:
            st.error(f"Téléchargement CCA bloqué : {exc}", icon=":material/error:")
            allowed = False
    if not allowed:
        st.caption("Téléchargements bloqués : corrigez les erreurs de validation ou le déséquilibre.")
    prefix = f"Opencell_CCA_{date_cloture:%Y-%m}"
    buttons = (("input", "Télécharger les saisies CCA", "_saisies"),
               ("ecriture", "Télécharger l’écriture comptable CCA", "_ecritures"),
               ("both", "Télécharger les deux feuilles", ""))
    for column, (mode, label, suffix) in zip(st.columns(3), buttons):
        column.download_button(
            label, data=payloads.get(mode, b""),
            file_name=f"{prefix}{suffix}.xlsx",
            mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            disabled=not allowed, key=f"cutoff_cca_download_{mode}",
        )
    st.caption("Export limité aux lignes filtrées." if respect_filters else "Export complet, indépendant des filtres.")


def render_cca(date_cloture: date) -> None:
    """Affiche la page CCA et sa grille de saisie manuelle."""
    init_cca_state()
    if st.session_state.get("cutoff_cca_closing_date") != date_cloture:
        st.session_state["cutoff_cca_closing_date"] = date_cloture
        _invalidate()
    _load_draft_if_available(date_cloture)
    st.subheader("CCA — Charges constatées d'avance", anchor=False)
    st.caption(f"Mois de clôture : {date_cloture:%m/%Y} — Date de clôture : {date_cloture:%d/%m/%Y}")
    _render_import(date_cloture)
    st.markdown('<div class="oc-cutoff-grid-title">Écritures CCA à saisir</div>', unsafe_allow_html=True)
    custom = list(st.session_state["cutoff_cca_custom_columns"])
    custom_types = dict(st.session_state["cutoff_cca_custom_column_types"])
    version = st.session_state["cutoff_cca_editor_version"]
    if st.session_state.get("cutoff_cca_editor_base_version") != version:
        st.session_state["cutoff_cca_editor_base"] = editor_frame(st.session_state["cutoff_cca_rows"], custom_types)
        st.session_state["cutoff_cca_editor_base_version"] = version
    base = st.session_state["cutoff_cca_editor_base"].copy()
    validation = validate_cca(st.session_state["cutoff_cca_rows"], date_cloture)
    base["Statut"] = validation.statuses.to_numpy()
    disabled = [*CCA_CALCULATED_COLUMNS, "Source", "Ligne fichier", "Statut"]
    order = ["Sélection", *CCA_ALL_COLUMNS[:7], *CCA_CALCULATED_COLUMNS, "CCA forcé", "Note", *custom, "Source", "Ligne fichier", "Statut"]
    edited = numbered_data_editor(base, key=f"cutoff_cca_editor_v{version}", num_rows="dynamic",
                            hide_index=True, width="stretch", row_height=34,
                            column_order=order, column_config=_editor_config(custom, custom_types),
                            disabled=disabled)
    computed = _persist_editor(edited, date_cloture)
    _row_actions(edited)
    _custom_columns()
    _draft_controls()

    totals = compute_totals(computed)
    st.markdown(
        f'<div class="oc-cutoff-total"><b>TOTAL CHARGES CONSTATÉES D’AVANCE</b>'
        f'<span>Total HT : {_money(totals["total_ht"])} €</span>'
        f'<span>Total CCA : {_money(totals["total_cca"])} €</span>'
        f'<span>Total charge : {_money(totals["total_charge"])} €</span></div>',
        unsafe_allow_html=True,
    )
    if totals["coherent"]:
        st.success("Contrôle cohérent : Total HT = CCA + charge de l’exercice.", icon=":material/check_circle:")
    else:
        st.error("Incohérence des totaux : Total HT est différent de CCA + charge de l’exercice.", icon=":material/error:")
    validate_clicked = st.button(
        "Valider et générer l’écriture comptable",
        key="cutoff_cca_validate", type="primary", icon=":material/check_circle:",
        help="Contrôle les lignes et génère l’aperçu comptable. Toute modification nécessite une nouvelle validation.",
    )
    if validate_clicked:
        st.session_state["cutoff_cca_validated"] = True
        st.session_state["cutoff_cca_generation_requested"] = True
    if not st.session_state.get("cutoff_cca_validated", False):
        st.info("Modifiez les cellules si nécessaire, puis cliquez sur « Valider et générer l’écriture comptable ».", icon=":material/edit_document:")
        return
    render_cca_preview(
        computed,
        date_cloture,
        show_processing=st.session_state.pop("cutoff_cca_generation_requested", False),
    )
    render_cca_exports(computed, date_cloture)
