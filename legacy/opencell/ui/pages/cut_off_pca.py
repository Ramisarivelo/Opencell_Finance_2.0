"""Page Streamlit PCA : saisie manuelle, recalcul et total.

L'import de fichiers, la validation métier et le journal comptable sont
branchés dans les tâches suivantes. Cette page fournit déjà une grille stable
et partage la même date de clôture que la FAE.
"""
from __future__ import annotations

from datetime import date
from pathlib import Path
from decimal import Decimal
import hashlib
from copy import deepcopy
from typing import Any

import pandas as pd
import streamlit as st
from opencell.ui.numbered_editor import numbered_data_editor
from opencell.cutoff.storage import DraftError, draft_path, load_draft, save_draft

from opencell.cutoff.pca import apply_pca, compute_totals
from opencell.cutoff.pca_validation import validate_pca
from opencell.cutoff.pca_journal import build_pca_journal, check_balance
from opencell.cutoff.detection import ColumnMapping, DetectionError, DetectionResult, detect, detect_rows, map_columns
from opencell.cutoff.pca_import import PCA_SPEC, PcaImportError, reconcile, to_pca_frame
from opencell.cutoff.schema import (
    ALLOWED_PCA_REVENUE_ACCOUNTS, PCA_ALL_COLUMNS, PCA_CALCULATED_COLUMNS,
    empty_pca_frame, normalize_custom_column_name,
)
from opencell.export.excel import export_pca, PcaExportError
from opencell.ui.cutoff_preview import editable_journal
from opencell.ui.cutoff_timing import render_processing_time, timed_processing
from opencell.ui.issue_display import render_blocking_errors


def init_pca_state() -> None:
    """Initialise des clés dédiées afin de préserver la saisie en naviguant."""
    defaults = {
        "cutoff_pca_rows": empty_pca_frame(),
        "cutoff_pca_custom_columns": [],
        "cutoff_pca_custom_column_types": {},
        "cutoff_pca_editor_version": 0,
        "cutoff_pca_closing_date": None,
        "cutoff_pca_validated": False,
        "cutoff_pca_import_result": None,
        "cutoff_pca_import_digest": None,
        "cutoff_pca_import_notice": None,
        "cutoff_pca_import_report": None,
        "cutoff_pca_uploader_version": 0,
    }
    for key, value in defaults.items():
        st.session_state.setdefault(key, value)


def recalculate_pca_frame(rows: pd.DataFrame, date_cloture: date) -> pd.DataFrame:
    """Point d'entrée pur utilisé par la grille et testable sans Streamlit."""
    return apply_pca(rows, date_cloture)


def _money(value: Decimal) -> str:
    return f"{value:,.2f}".replace(",", " ").replace(".", ",")


def _value_or_none(value: Any) -> Any:
    if value is None or value is pd.NA or value is pd.NaT:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    return value


def editor_frame(rows: pd.DataFrame, custom_types: dict[str, str]) -> pd.DataFrame:
    """Convertit la source Decimal en types affichables par ``st.data_editor``."""
    frame = rows.copy(deep=True).reset_index(drop=True)
    for column in frame.columns:
        if column == "Prorata":
            frame[column] = frame[column].map(
                lambda value: None if _value_or_none(value) is None else f"{float(value) * 100:.2f} %"
            ).astype("string")
        elif column in {"Montant HT", "CA P/L", "PCA bilan"} or custom_types.get(column) == "nombre":
            frame[column] = frame[column].map(_value_or_none).map(
                lambda value: None if value is None else float(value)
            ).astype("Float64")
        elif column in {"Date début", "Date fin"} or custom_types.get(column) == "date":
            frame[column] = pd.to_datetime(frame[column], errors="coerce")
        elif column == "Jours" or column == "Ligne fichier":
            frame[column] = pd.to_numeric(frame[column], errors="coerce").astype("Int64")
        else:
            frame[column] = frame[column].map(_value_or_none).astype("string")
    frame.insert(0, "Sélection", False)
    return frame


def _editor_config(custom_columns: list[str], custom_types: dict[str, str]) -> dict[str, Any]:
    config: dict[str, Any] = {
        "Client": st.column_config.TextColumn("Client", width="medium"),
        "N° facture": st.column_config.TextColumn("N° facture", width="medium"),
        "Montant HT": st.column_config.NumberColumn("Montant HT", format="%.2f"),
        "Code analytique": st.column_config.TextColumn("Code analytique", width="medium"),
        "Date début": st.column_config.DateColumn("Date début", format="DD/MM/YYYY"),
        "Date fin": st.column_config.DateColumn("Date fin", format="DD/MM/YYYY"),
        "Jours": st.column_config.NumberColumn("Jours", format="%d", disabled=True),
        "Prorata": st.column_config.TextColumn("Prorata", disabled=True),
        "CA P/L": st.column_config.NumberColumn("CA P/L", format="%.2f", disabled=True),
        "PCA bilan": st.column_config.NumberColumn("PCA bilan", format="%.2f", disabled=True),
        "Compte": st.column_config.SelectboxColumn("Compte", options=list(ALLOWED_PCA_REVENUE_ACCOUNTS)),
        "Source": st.column_config.TextColumn("Source", disabled=True),
        "Ligne fichier": st.column_config.NumberColumn("Ligne fichier", format="%d", disabled=True),
    }
    for name in custom_columns:
        kind = custom_types.get(name, "texte")
        config[name] = (st.column_config.NumberColumn(name, format="%.2f") if kind == "nombre" else
                        st.column_config.DateColumn(name, format="DD/MM/YYYY") if kind == "date" else
                        st.column_config.TextColumn(name))
    return config


def _invalidate() -> None:
    st.session_state["cutoff_pca_validated"] = False


@st.cache_data(show_spinner=False)
def _detect_cached(content: bytes, name: str, include_hidden: bool, sheet_name: str | None = None) -> DetectionResult:
    """Détection mise en cache : un rerun identique ne relit pas le classeur."""
    return detect(content, name, PCA_SPEC, {"include_hidden": include_hidden, "sheet_name": sheet_name} if sheet_name else {"include_hidden": include_hidden})


def merge_pca_frames(existing: pd.DataFrame, imported: pd.DataFrame, mode: str) -> pd.DataFrame:
    """Fusion contrôlée utilisée par le bouton d'import (Remplacer/Ajouter)."""
    if mode not in {"Remplacer", "Ajouter"}:
        raise ValueError("Mode d'import PCA inconnu.")
    if mode == "Remplacer":
        return imported.copy(deep=True).reset_index(drop=True)
    columns = list(dict.fromkeys([*existing.columns, *imported.columns]))
    return pd.concat([existing.reindex(columns=columns), imported.reindex(columns=columns)], ignore_index=True)


def _mapping_from_choices(result: DetectionResult, choices: dict[str, str], include_hidden: bool = True) -> DetectionResult:
    """Applique les colonnes choisies dans le rapport puis redétecte les lignes."""
    if result.sheet is None or result.header_row is None:
        return result
    result = deepcopy(result)
    headers = result.sheet.values[result.header_row - 1]
    mapping: dict[str, ColumnMapping] = {}
    for field in PCA_SPEC.champs:
        selected = choices.get(field.key, "")
        if not selected or selected == "— non mappé —":
            continue
        try:
            index = next(i for i, value in enumerate(headers) if str(value) == selected)
        except StopIteration:
            continue
        quality = next((item.confidence for key, item in result.mapping.items() if key == field.key), 0.6)
        mapping[field.key] = ColumnMapping(field.key, index, str(selected), quality,
                                            "vert" if quality >= 0.8 else "orange" if quality >= 0.5 else "rouge", quality, 0.0)
    indexes = [item.column_index for item in mapping.values()]
    if len(indexes) != len(set(indexes)):
        raise ValueError("Une colonne du fichier ne peut correspondre à plusieurs champs PCA.")
    rows, ignored, total_row, total_values = detect_rows(result.sheet, result.header_row, mapping, PCA_SPEC, include_hidden=include_hidden)
    result.mapping, result.rows, result.ignored_rows = mapping, rows, ignored
    result.total_row, result.total_values = total_row, total_values
    required = {field.key for field in PCA_SPEC.champs if field.obligatoire}
    result.status = "pret" if required.issubset(mapping) else "mapping_incomplet"
    return result


def _render_import(date_cloture: date) -> None:
    """Téléversement, rapport de détection et confirmation de l'import."""
    with st.expander("Importer un fichier PCA", expanded=False):
        st.caption("Formats acceptés : Excel (.xlsx/.xlsm) ou CSV. Aucune ligne n'est ajoutée avant confirmation.")
        success = st.session_state.pop("cutoff_pca_import_success", None)
        if success:
            st.success(success)
        saved = st.session_state.get("cutoff_pca_last_import")
        if saved:
            with st.expander("Dernier rapport d’import", expanded=False):
                st.write(saved)
        version = st.session_state["cutoff_pca_uploader_version"]
        upload = st.file_uploader("Fichier PCA", type=["xlsx", "xlsm", "csv"], key=f"cutoff_pca_uploader_v{version}")
        include_hidden = st.checkbox("Inclure les lignes masquées (les signaler)", value=True, key="cutoff_pca_include_hidden")
        content = st.session_state.get("cutoff_pca_upload_content", b"")
        upload_name = st.session_state.get("cutoff_pca_upload_name", "")
        if upload is not None:
            st.session_state["cutoff_pca_upload_name"] = upload.name
            st.session_state["cutoff_pca_upload_content"] = upload.getvalue()
            upload_name = upload.name
            content = upload.getvalue()
            digest = hashlib.sha256(content + str(include_hidden).encode()).hexdigest()
            if digest != st.session_state.get("cutoff_pca_import_digest"):
                try:
                    result = _detect_cached(content, upload.name, include_hidden)
                    st.session_state["cutoff_pca_import_result"] = result
                    st.session_state["cutoff_pca_import_digest"] = digest
                    st.session_state["cutoff_pca_import_report"] = {"name": upload.name, "size": len(content)}
                    st.session_state["cutoff_pca_import_notice"] = None
                except (DetectionError, ValueError) as exc:
                    st.session_state["cutoff_pca_import_result"] = None
                    st.session_state["cutoff_pca_import_digest"] = digest
                    st.session_state["cutoff_pca_import_notice"] = str(exc)
        notice = st.session_state.pop("cutoff_pca_import_notice", None)
        if notice:
            st.error(f"Import impossible : {notice}", icon=":material/error:")
        result = st.session_state.get("cutoff_pca_import_result")
        if not isinstance(result, DetectionResult):
            return

        # Une feuille ambiguë est choisie explicitement avant la confirmation.
        candidates = [item["sheet"] for item in result.sheet_candidates]
        if candidates and result.sheet_name is not None and result.sheet_name not in candidates:
            candidates = [result.sheet_name, *candidates]
        if candidates and (len(candidates) > 1 or result.sheet is None):
            selected_sheet = st.selectbox("Feuille détectée", candidates, index=(candidates.index(result.sheet_name) if result.sheet_name in candidates else 0), key=f"cutoff_pca_import_sheet_{st.session_state.get('cutoff_pca_import_digest')}")
            if selected_sheet != result.sheet_name and st.button("Analyser cette feuille", key="cutoff_pca_reanalyze_sheet"):
                try:
                    st.session_state["cutoff_pca_import_result"] = _detect_cached(content, upload_name, include_hidden, selected_sheet)
                    st.rerun()
                except (DetectionError, ValueError) as exc:
                    st.error(f"Analyse impossible : {exc}", icon=":material/error:")
        st.write(f"**Feuille :** {result.sheet_name or 'à choisir'} · **En-tête :** {result.header_row or 'non trouvé'}")
        if result.status == "a_confirmer":
            st.warning("La feuille n'est pas suffisamment identifiable automatiquement. Sélectionnez une feuille et vérifiez le mapping.", icon=":material/warning:")
        elif result.status == "mapping_incomplet":
            st.error("Des colonnes obligatoires sont absentes. Corrigez le mapping avant l'import.", icon=":material/block:")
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
                with st.form("cutoff_pca_mapping_form"):
                    st.markdown("**Correspondance des colonnes**")
                    mapping_columns = st.columns(len(PCA_SPEC.champs), gap="small")
                    for column, field in zip(mapping_columns, PCA_SPEC.champs):
                        current = result.mapping.get(field.key)
                        options = ["— non mappé —", *headers]
                        default = headers.index(current.column_name) + 1 if current and current.column_name in headers else 0
                        with column:
                            choices[field.key] = st.selectbox(
                                f"{field.libelle}{' *' if field.obligatoire else ''}", options,
                                index=default,
                                key=f"cutoff_pca_mapping_{version}_{st.session_state.get('cutoff_pca_import_digest')}_{result.sheet_name}_{field.key}",
                            )
                    if st.form_submit_button("Valider le mapping", type="primary"):
                        try:
                            st.session_state["cutoff_pca_import_result"] = _mapping_from_choices(result, choices, include_hidden)
                            st.rerun()
                        except ValueError as exc:
                            st.error(str(exc))
        st.write(f"Lignes détectées : **{len(result.rows)}** · ignorées : **{len(result.ignored_rows)}** · ligne TOTAL : **{result.total_row or 'non repérée'}** · lignes masquées : **{len(result.hidden_rows)}**")
        if result.ignored_rows:
            with st.expander("Lignes ignorées", expanded=False):
                st.dataframe(pd.DataFrame(result.ignored_rows), hide_index=True, width="stretch")
        if result.alerts:
            with st.expander(f"Avertissements et contrôles ({len(result.alerts)}) ›", expanded=False):
                for alert in result.alerts:
                    st.warning(alert, icon=":material/warning:")
        default_account = st.selectbox("Compte par défaut si absent", list(ALLOWED_PCA_REVENUE_ACCOUNTS), key="cutoff_pca_default_account")
        conversion_failed = False
        try:
            preview_options: dict[str, Any] = {"warnings": [], "default_account": default_account}
            preview = to_pca_frame(result, options=preview_options) if result.status == "pret" else empty_pca_frame()
            controls = list(preview_options["warnings"])
            if len(preview):
                st.caption("Aperçu des 10 premières lignes normalisées")
                st.dataframe(preview.head(10), hide_index=True, width="stretch")
                reconciliation = reconcile(preview, result, date_cloture)
                controls.extend(reconciliation["alerts"])
            for warning in preview_options["warnings"]:
                conversion_failed = conversion_failed or "conversion à vérifier" in warning
            if controls:
                with st.expander(f"Avertissements et contrôles ({len(controls)}) ›", expanded=False):
                    for message in controls:
                        st.warning(message, icon=":material/warning:")
        except (PcaImportError, ValueError) as exc:
            st.error(f"Normalisation impossible : {exc}", icon=":material/error:")
            preview = empty_pca_frame()
            conversion_failed = True
        non_empty = len(st.session_state["cutoff_pca_rows"]) > 0
        mode = st.radio("Mode d'import", ["Remplacer", "Ajouter"], index=1 if non_empty else 0, horizontal=True, key="cutoff_pca_import_mode")
        confirm = st.checkbox("Je confirme le remplacement de la saisie existante", key="cutoff_pca_import_confirm_replace", disabled=mode != "Remplacer" or not non_empty)
        allowed = not conversion_failed and result.status == "pret" and len(result.rows) > 0 and (mode != "Remplacer" or not non_empty or confirm)
        if st.button("Importer dans la feuille de saisie", key="cutoff_pca_confirm_import", type="primary", disabled=not allowed):
            try:
                imported = to_pca_frame(result, options={"default_account": default_account, "warnings": []})
                imported = apply_pca(imported, date_cloture)
                merged = merge_pca_frames(st.session_state["cutoff_pca_rows"], imported, mode)
                from opencell.cutoff.pca_validation import validate_pca
                validation = validate_pca(merged, date_cloture)
                st.session_state["cutoff_pca_import_problems"] = validation.problems
                st.session_state["cutoff_pca_last_import"] = {
                    "Fichier": result.source_name, "Feuille": result.sheet_name,
                    "En-tête": result.header_row, "Lignes importées": len(imported),
                    "Mapping et confiance": {k: {"colonne": v.column_name, "confiance": v.confidence} for k, v in result.mapping.items()},
                    "Lignes ignorées": result.ignored_rows, "Alertes": result.alerts + preview_options["warnings"],
                    "Rapprochement": reconcile(imported, result, date_cloture),
                }
                st.session_state["cutoff_pca_rows"] = merged
                st.session_state["cutoff_pca_editor_version"] += 1
                st.session_state["cutoff_pca_uploader_version"] += 1
                st.session_state["cutoff_pca_import_result"] = None
                st.session_state.pop("cutoff_pca_upload_content", None)
                st.session_state["cutoff_pca_import_digest"] = None
                _invalidate()
                st.session_state["cutoff_pca_import_success"] = f"{len(imported)} ligne(s) importée(s) dans la grille PCA."
                st.rerun()
            except (PcaImportError, ValueError) as exc:
                st.error(f"Import impossible : {exc}", icon=":material/error:")
        success = st.session_state.pop("cutoff_pca_import_success", None)
        if success:
            st.success(success, icon=":material/check_circle:")



def _draft_base() -> Path:
    import os
    return Path(os.environ.get("OPENCELL_CUTOFF_DRAFT_DIR", Path(__file__).resolve().parents[3] / "data" / "cutoff"))


def _load_draft_if_available(date_cloture: date) -> None:
    month = date_cloture.strftime("%Y-%m")
    loaded_key = "cutoff_pca_draft_loaded_month"
    if st.session_state.get(loaded_key) == month:
        return
    st.session_state[loaded_key] = month
    if len(st.session_state["cutoff_pca_rows"]) or st.session_state["cutoff_pca_custom_columns"]:
        return
    try:
        draft = load_draft("PCA", month, _draft_base())
    except DraftError as exc:
        st.session_state["cutoff_pca_draft_notice"] = ("error", str(exc))
        return
    if draft is None:
        return
    rows = draft["rows"]
    if not set(PCA_ALL_COLUMNS).issubset(rows.columns):
        st.session_state["cutoff_pca_draft_notice"] = ("error", "Le brouillon ne contient pas toutes les colonnes PCA requises.")
        return
    st.session_state["cutoff_pca_rows"] = rows
    st.session_state["cutoff_pca_custom_columns"] = draft["custom_columns"]
    st.session_state["cutoff_pca_custom_column_types"] = draft["custom_column_types"]
    st.session_state["cutoff_pca_editor_version"] += 1
    st.session_state["cutoff_pca_editor_base_version"] = -1
    saved_at = draft.get("saved_at") or "date inconnue"
    st.session_state["cutoff_pca_draft_notice"] = ("success", f"Brouillon du {month[5:]}/{month[:4]} chargé (dernière modification : {saved_at}).")


def _draft_controls() -> None:
    month = st.session_state["cutoff_pca_closing_date"].strftime("%Y-%m")
    target = draft_path("PCA", month, _draft_base())
    notice = st.session_state.pop("cutoff_pca_draft_notice", None)
    if notice:
        (st.error if notice[0] == "error" else st.success)(notice[1])
    with st.expander("Brouillon local", expanded=False):
        if target.exists():
            st.caption(f"Un brouillon existe pour {month[5:]}/{month[:4]}.")
            overwrite = st.checkbox("Confirmer le remplacement du brouillon existant", key="cutoff_pca_confirm_overwrite")
        else:
            overwrite = False
        save_col, reset_col = st.columns(2)
        with save_col:
            if st.button("Enregistrer le brouillon", key="cutoff_pca_save_draft", type="primary"):
                if target.exists() and not overwrite:
                    st.warning("Confirmez le remplacement avant d'écraser le brouillon existant.", icon=":material/warning:")
                else:
                    try:
                        save_draft("PCA", month, st.session_state["cutoff_pca_rows"],
                                   st.session_state["cutoff_pca_custom_columns"], _draft_base(),
                                   custom_column_types=st.session_state["cutoff_pca_custom_column_types"], overwrite=overwrite)
                        st.success(f"Brouillon {month[5:]}/{month[:4]} enregistré.")
                    except DraftError as exc:
                        st.error(str(exc), icon=":material/error:")
        with reset_col:
            confirm_reset = st.checkbox("Confirmer la remise à zéro", key="cutoff_pca_confirm_reset")
            if st.button("Repartir de zéro", key="cutoff_pca_reset_draft"):
                if not confirm_reset:
                    st.warning("Confirmez la remise à zéro avant d'effacer la saisie en cours.", icon=":material/warning:")
                else:
                    st.session_state["cutoff_pca_rows"] = empty_pca_frame()
                    st.session_state["cutoff_pca_custom_columns"] = []
                    st.session_state["cutoff_pca_custom_column_types"] = {}
                    st.session_state["cutoff_pca_editor_version"] += 1
                    st.session_state["cutoff_pca_editor_base_version"] = -1
                    st.rerun()

def _persist_editor(edited: pd.DataFrame, date_cloture: date) -> pd.DataFrame:
    rows = edited.drop(columns=["Sélection", "Statut"], errors="ignore").copy(deep=True)
    # Les lignes ajoutées manuellement ont une source explicite et restent
    # traçables même avant l'activation de l'import (tâche 8).
    if "Source" not in rows.columns:
        rows["Source"] = None
    for index, row in rows.iterrows():
        has_data = any(_value_or_none(row.get(column)) not in (None, "") for column in ("Client", "Montant HT", "Code analytique", "Date début", "Date fin", "Compte"))
        if has_data and _value_or_none(row.get("Source")) in (None, ""):
            rows.at[index, "Source"] = "Manuel"
    computed = recalculate_pca_frame(rows, date_cloture)
    current = st.session_state["cutoff_pca_rows"]
    types = st.session_state["cutoff_pca_custom_column_types"]
    if not editor_frame(computed, types).equals(editor_frame(current, types)):
        st.session_state["cutoff_pca_rows"] = computed
        # Keep the same widget key: changing its version here resets the
        # horizontal/vertical viewport after every cell edit.
        st.session_state["cutoff_pca_editor_base"] = editor_frame(computed, types)
        st.session_state["cutoff_pca_editor_base_version"] = st.session_state["cutoff_pca_editor_version"]
        _invalidate()
    return computed


def _row_actions(edited: pd.DataFrame) -> None:
    selected = edited.index[edited.get("Sélection", False).fillna(False).astype(bool)].tolist()
    left, right = st.columns(2)
    duplicate = left.button("Dupliquer les lignes sélectionnées", key="cutoff_pca_duplicate_rows", disabled=not selected)
    delete = right.button("Supprimer les lignes sélectionnées", key="cutoff_pca_delete_rows", disabled=not selected)
    if duplicate or delete:
        rows = st.session_state["cutoff_pca_rows"]
        if duplicate:
            rows = pd.concat([rows, rows.loc[selected].copy()], ignore_index=True)
        else:
            rows = rows.drop(index=selected).reset_index(drop=True)
        st.session_state["cutoff_pca_rows"] = rows
        st.session_state["cutoff_pca_editor_version"] += 1
        _invalidate()
        st.rerun()


def _custom_columns() -> None:
    custom = list(st.session_state["cutoff_pca_custom_columns"])
    types = dict(st.session_state["cutoff_pca_custom_column_types"])
    with st.expander("Colonnes personnalisées", expanded=False):
        st.caption("Ces colonnes restent dans la saisie PCA et ne seront pas reprises dans l'écriture comptable.")
        with st.form("cutoff_pca_add_column"):
            name = st.text_input("Nom de la colonne", placeholder="Commentaire")
            kind = st.selectbox("Type", ["texte", "nombre", "date"], key="cutoff_pca_column_type")
            if st.form_submit_button("Ajouter la colonne", type="primary"):
                try:
                    clean = normalize_custom_column_name(name, [*PCA_ALL_COLUMNS, *custom])
                    rows = st.session_state["cutoff_pca_rows"].copy()
                    rows[clean] = pd.Series([None] * len(rows), index=rows.index, dtype="object")
                    st.session_state["cutoff_pca_rows"] = rows
                    st.session_state["cutoff_pca_custom_columns"] = [*custom, clean]
                    st.session_state["cutoff_pca_custom_column_types"] = {**types, clean: kind}
                    st.session_state["cutoff_pca_editor_version"] += 1
                    _invalidate()
                    st.rerun()
                except ValueError as exc:
                    st.error(str(exc), icon=":material/error:")
        if custom:
            remove = st.selectbox("Colonne à supprimer", custom, key="cutoff_pca_remove_column")
            if st.button("Supprimer la colonne", key="cutoff_pca_delete_column"):
                st.session_state["cutoff_pca_rows"] = st.session_state["cutoff_pca_rows"].drop(columns=[remove], errors="ignore")
                st.session_state["cutoff_pca_custom_columns"] = [column for column in custom if column != remove]
                st.session_state["cutoff_pca_custom_column_types"] = {column: value for column, value in types.items() if column != remove}
                st.session_state["cutoff_pca_editor_version"] += 1
                _invalidate()
                st.rerun()


def render_pca(date_cloture: date) -> None:
    """Affiche le parcours PCA avec saisie manuelle et import confirmé."""
    init_pca_state()
    if st.session_state.get("cutoff_pca_closing_date") != date_cloture:
        st.session_state["cutoff_pca_closing_date"] = date_cloture
        _invalidate()
    _load_draft_if_available(date_cloture)
    st.subheader("PCA — Produits constatés d'avance", anchor=False)
    st.caption(f"Mois de clôture : {date_cloture:%m/%Y} — Date de clôture : {date_cloture:%d/%m/%Y}")
    _render_import(date_cloture)
    st.markdown('<div class="oc-cutoff-grid-title">Écritures PCA à saisir</div>', unsafe_allow_html=True)
    custom = list(st.session_state["cutoff_pca_custom_columns"])
    custom_types = dict(st.session_state["cutoff_pca_custom_column_types"])
    version = st.session_state["cutoff_pca_editor_version"]
    if st.session_state.get("cutoff_pca_editor_base_version") != version:
        st.session_state["cutoff_pca_editor_base"] = editor_frame(st.session_state["cutoff_pca_rows"], custom_types)
        st.session_state["cutoff_pca_editor_base_version"] = version
    base = st.session_state["cutoff_pca_editor_base"].copy()
    base["Statut"] = validate_pca(st.session_state["cutoff_pca_rows"], date_cloture).statuses.to_numpy()
    disabled = [*PCA_CALCULATED_COLUMNS, "Source", "Ligne fichier", "Statut"]
    edited = numbered_data_editor(
        base, key=f"cutoff_pca_editor_v{version}",
        num_rows="dynamic", hide_index=True, width="stretch", row_height=34,
        column_order=["Sélection", "Client", "N° facture", "Montant HT", "Code analytique", "Date début", "Date fin", "Jours", "Prorata", "CA P/L", "PCA bilan", "Compte", *custom, "Source", "Ligne fichier", "Statut"],
        column_config=_editor_config(custom, custom_types), disabled=disabled,
    )
    computed = _persist_editor(edited, date_cloture)
    _row_actions(edited)
    _custom_columns()
    _draft_controls()

    totals = compute_totals(computed)
    st.markdown(
        f'<div class="oc-cutoff-total"><b>TOTAL PCA</b><span>Total HT : {_money(totals["total_ht"])} €</span>'
        f'<span>Total CA P/L : {_money(totals["total_ca"])} €</span><span>Total PCA bilan : {_money(totals["total_pca"])} €</span></div>',
        unsafe_allow_html=True,
    )
    if totals["coherent"]:
        st.success("Contrôle cohérent : Total HT = CA P/L + PCA bilan.", icon=":material/check_circle:")
    else:
        st.error("Incohérence des totaux : Total HT est différent de CA P/L + PCA bilan.", icon=":material/error:")
    validate_clicked = st.button(
        "Valider et générer l’écriture comptable",
        key="cutoff_pca_validate", type="primary", icon=":material/check_circle:",
        help="Contrôle les lignes et génère l’aperçu comptable. Toute modification nécessite une nouvelle validation.",
    )
    if validate_clicked:
        st.session_state["cutoff_pca_validated"] = True
        st.session_state["cutoff_pca_generation_requested"] = True
    if not st.session_state.get("cutoff_pca_validated", False):
        # Prépare uniquement l'état technique attendu par les filtres et les
        # tests UI ; aucun aperçu comptable ni export n'est rendu avant clic.
        pending_validation = validate_pca(computed, date_cloture)
        pending_journal = build_pca_journal(computed, date_cloture, pending_validation)
        st.session_state["cutoff_pca_validation"] = pending_validation
        st.session_state["cutoff_pca_journal"] = pending_journal
        # Le drapeau reflète la validité calculée, mais aucun bouton d'export
        # n'est rendu tant que l'utilisateur n'a pas validé explicitement.
        pending_balance = check_balance(pending_journal)
        st.session_state["cutoff_pca_export_allowed"] = (
            not pending_validation.has_blocking
            and not pending_journal.attrs.get("has_blocking", False)
            and pending_balance["equilibre"]
        )
        # Les contrôles de filtre restent disponibles pendant la saisie afin
        # de retrouver une ligne avant validation, sans afficher le journal.
        pending_source = preview_source(computed, pending_validation)
        with st.expander("Filtres de saisie PCA", expanded=False):
            account_options = sorted(value for value in pending_source["Compte"].unique() if value)
            selected_accounts = st.multiselect("Compte", account_options, key="cutoff_pca_filter_account")
        pending_filtered = filter_pca_journal(
            pending_source, pending_journal,
            {"account": selected_accounts}, "Toutes")
        st.session_state["cutoff_pca_filtered_journal"] = pending_filtered
        st.info("Modifiez les cellules si nécessaire, puis cliquez sur « Valider et générer l’écriture comptable ».", icon=":material/edit_document:")
        return
    render_pca_preview(
        computed,
        date_cloture,
        show_processing=st.session_state.pop("cutoff_pca_generation_requested", False),
    )


_FILTER_FIELDS = {"client": "Client", "analytic": "Code analytique", "account": "Compte",
                  "status": "Statut", "source": "Origine"}


def preview_source(frame, validation):
    """Métadonnées de filtrage liées à la position unique, pas au numéro Excel."""
    source = frame.copy().reset_index(drop=True)
    source["Statut"] = validation.statuses.to_numpy()
    for column in ("Client", "Code analytique", "Compte", "Source"):
        if column not in source:
            source[column] = ""
        source[column] = source[column].fillna("").astype(str).str.strip()
    source["Compte"] = source["Compte"].str.replace(r"\.0$", "", regex=True)
    source["Origine"] = source["Source"].map(lambda value: "Import" if value.startswith("Import :") else "Manuel")
    return source


def filter_pca_journal(source, journal, filters, kind="Toutes"):
    """Filtre les deux côtés d'une écriture sans toucher aux totaux généraux."""
    mask = pd.Series(True, index=source.index)
    for key, column in _FILTER_FIELDS.items():
        if filters.get(key):
            mask &= source[column].isin(filters[key])
    if kind == "Valides":
        mask &= source["Statut"].isin(["valide", "valide_avertissement", "sans_pca"])
    elif kind == "Invalides":
        mask &= source["Statut"].eq("invalide")
    positions = journal.attrs["source_positions"]
    selected = set(source.index[mask])
    result = journal.iloc[[i for i, pos in enumerate(positions) if pos in selected]].copy()
    return result


def _reset_pca_filters():
    for key in (*_FILTER_FIELDS, "kind"):
        st.session_state.pop(f"cutoff_pca_filter_{key}", None)


def render_pca_preview(computed, date_cloture, *, show_processing: bool = False):
    """Validation automatique, synthèse et aperçu ; aucun export partiel silencieux."""
    with timed_processing(
        "cutoff_pca_last_processing_seconds",
        "Contrôles, génération et équilibrage de l’écriture PCA…",
        enabled=show_processing,
    ):
        validation = validate_pca(computed, date_cloture)
        journal = build_pca_journal(computed, date_cloture, validation)
    render_processing_time("cutoff_pca_last_processing_seconds")
    balance = check_balance(journal)
    allowed = not validation.has_blocking and not journal.attrs["has_blocking"] and balance["equilibre"]
    st.session_state["cutoff_pca_validation"] = validation
    st.session_state["cutoff_pca_journal"] = journal
    st.session_state["cutoff_pca_export_allowed"] = allowed
    counts = validation.statuses.value_counts()
    st.markdown("### Erreurs et avertissements")
    st.markdown(f"**Synthèse :** {counts.get('valide', 0)} valides · "
                f"{counts.get('valide_avertissement', 0)} avec avertissement · "
                f"{counts.get('sans_pca', 0)} sans PCA · {counts.get('invalide', 0)} invalides")
    if validation.errors:
        render_blocking_errors(validation.errors, label="erreur(s) bloquante(s)")
    if validation.warnings:
        with st.expander(f"Avertissements ({len(validation.warnings)})"):
            for problem in validation.warnings:
                st.warning(f"Ligne {problem['line']} : {problem['message']}.")
    with st.expander("Informations sur les périodes"):
        for problem in validation.problems:
            if problem["severity"] == "info":
                st.caption(f"Ligne {problem['line']} : {problem['message']}.")
    st.markdown("### Aperçu — Écriture comptable PCA")
    st.caption(f"{len(computed)} lignes de saisie → {len(journal)} écritures. "
               f"{counts.get('sans_pca', 0)} lignes sans PCA ne génèrent aucune écriture.")
    source = preview_source(computed, validation)
    filters = {}
    with st.expander("Filtres de l’aperçu PCA", expanded=True):
        columns = st.columns(6)
        for column, (key, label) in zip(columns, _FILTER_FIELDS.items()):
            options = sorted(value for value in source[label].unique() if value)
            widget_key = f"cutoff_pca_filter_{key}"
            if widget_key in st.session_state:
                st.session_state[widget_key] = [value for value in st.session_state[widget_key] if value in options]
            filters[key] = column.multiselect(label, options, key=widget_key)
        kind = columns[5].selectbox("Lignes", ["Toutes", "Valides", "Invalides"], key="cutoff_pca_filter_kind")
        st.button("Réinitialiser les filtres", key="cutoff_pca_reset_filters", on_click=_reset_pca_filters)
    filtered = filter_pca_journal(source, journal, filters, kind)
    # Les attributs de contrôle ne sont pas conservés par pandas.iloc ; ils
    # doivent suivre le sous-ensemble pour empêcher tout export partiel.
    filtered.attrs.update(journal.attrs)
    st.session_state["cutoff_pca_filtered_journal"] = filtered
    edited_filtered = editable_journal(filtered, "cutoff_pca_preview_journal")
    if not edited_filtered.equals(filtered):
        for column in edited_filtered.columns:
            journal.loc[edited_filtered.index, column] = edited_filtered[column]
        journal.attrs.update(filtered.attrs)
        filtered = edited_filtered
        st.session_state["cutoff_pca_journal"] = journal
        balance = check_balance(journal)
        allowed = (not validation.has_blocking
                    and not journal.attrs.get("has_blocking", False)
                    and balance["equilibre"])
        st.session_state["cutoff_pca_export_allowed"] = allowed
    left, right = st.columns(2)
    left.metric("Total débit général", f"{_money(balance['total_debit'])} €")
    right.metric("Total crédit général", f"{_money(balance['total_credit'])} €")
    subtotal = check_balance(filtered)
    st.caption(f"Sous-total filtré : débit {_money(subtotal['total_debit'])} € · crédit {_money(subtotal['total_credit'])} € · {len(filtered)} écritures")
    message = f"Écriture équilibrée : {'Oui' if balance['equilibre'] else 'Non'} · Écart débit/crédit : {_money(balance['ecart'])} €"
    (st.success if balance['equilibre'] else st.error)(message)
    if not allowed:
        st.warning("Export interdit : corrigez les erreurs bloquantes avant de poursuivre. L’aperçu ne contient que les lignes valides.")
    st.markdown("### Exports PCA")
    respect_filters = st.checkbox("Respecter les filtres actifs", value=False, key="cutoff_pca_export_filters")
    report = st.session_state.get("cutoff_pca_last_import")
    export_journal = filtered if respect_filters else journal
    export_rows = computed
    if respect_filters:
        mask = pd.Series(True, index=source.index)
        for key, column in _FILTER_FIELDS.items():
            if filters.get(key):
                mask &= source[column].isin(filters[key])
        if kind == "Valides":
            mask &= source["Statut"].isin(["valide", "valide_avertissement", "sans_pca"])
        elif kind == "Invalides":
            mask &= source["Statut"].eq("invalide")
        export_rows = computed.iloc[list(source.index[mask])].copy()
    payloads = [None, None, None]
    if allowed:
        try:
            payloads = [export_pca(export_rows, export_journal, sheets=mode,
                                   report=report if mode == "both" else None)
                        for mode in ("input", "ecriture", "both")]
        except (PcaExportError, ValueError) as exc:
            allowed = False
            st.error(f"Export PCA bloqué : {exc}", icon=":material/error:")
    if not allowed:
        st.caption("Téléchargements bloqués : corrigez les erreurs de validation ou le déséquilibre.")
    stamp = date_cloture.strftime("%Y-%m")
    labels = ["Télécharger les saisies PCA", "Télécharger l'écriture comptable PCA", "Télécharger les deux feuilles"]
    suffixes = ["_saisies", "_ecritures", ""]
    for column, label, suffix, payload in zip(st.columns(3), labels, suffixes, payloads):
        column.download_button(label, payload or b"", file_name=f"Opencell_PCA_{stamp}{suffix}.xlsx",
                               mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                               key=f"cutoff_pca_download{suffix or '_both'}", disabled=not allowed)
    st.caption("Export limité aux lignes filtrées." if respect_filters else "Export complet, indépendant des filtres de l’aperçu.")
