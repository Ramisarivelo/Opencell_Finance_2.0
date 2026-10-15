"""Page Streamlit FNP : grille manuelle et total dynamique.

La page ne contient pas de règle de calcul métier. Elle prépare la vue de la
grille, conserve la saisie dans ``st.session_state`` et délègue les montants à
``opencell.cutoff.fnp``. L'import de fichier et les aperçus comptables sont
ajoutés dans les tâches suivantes.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from copy import deepcopy
import hashlib
from typing import Any

import pandas as pd
import streamlit as st
from opencell.ui.numbered_editor import numbered_data_editor

from opencell.cutoff.fnp import (apply_fnp, compute_totals,
                                 resolve_ht_priority)
from opencell.cutoff.detection import (ColumnMapping, DetectionError,
                                       DetectionResult, detect, detect_rows)
from opencell.cutoff.fnp_import import (FNP_SPEC, FnpImportError,
                                        reconcile, to_fnp_frame)
from opencell.cutoff.fnp_journal import (build_fnp_journal, check_balance,
                                         journal_export_allowed)
from opencell.cutoff.fnp_validation import validate_fnp
from opencell.cutoff.validation import ValidationResult
from opencell.cutoff.money import to_decimal, round_money
from opencell.export.excel import FnpExportError, export_fnp
from opencell.ui.cutoff_preview import editable_journal
from opencell.ui.cutoff_timing import render_processing_time, timed_processing
from opencell.ui.issue_display import render_blocking_errors
from opencell.cutoff.schema import (FNP_ALL_COLUMNS, FNP_COLUMNS,
                                    empty_fnp_frame,
                                    normalize_custom_column_name)


def init_fnp_state() -> None:
    """Initialise les clés FNP sans écraser une saisie existante."""
    defaults = {
        "cutoff_fnp_rows": empty_fnp_frame(),
        "cutoff_fnp_custom_columns": [],
        "cutoff_fnp_custom_column_types": {},
        "cutoff_fnp_editor_version": 0,
        "cutoff_fnp_editor_base_version": -1,
        "cutoff_fnp_closing_date": None,
        "cutoff_fnp_calculation_errors": [],
        "cutoff_fnp_import_result": None,
        "cutoff_fnp_import_digest": None,
        "cutoff_fnp_import_notice": None,
        "cutoff_fnp_import_report": None,
        "cutoff_fnp_upload_content": b"",
        "cutoff_fnp_upload_name": "",
        "cutoff_fnp_uploader_version": 0,
        "cutoff_fnp_ignore_hidden": False,
        "cutoff_fnp_import_mode": None,
        "cutoff_fnp_ref_balance_4081": None,
        "cutoff_fnp_validated": False,
    }
    for key, value in defaults.items():
        st.session_state.setdefault(key, value)


def recalculate_fnp_frame(
    source: pd.DataFrame,
    edited: pd.DataFrame | None,
    date_cloture: date,
    config: Any = None,
) -> pd.DataFrame:
    """Applique la priorité HT puis recalcule une copie du tableau.

    Cette fonction est volontairement indépendante de Streamlit. Elle permet
    de tester le comportement de la grille : modifier ``Montant HT`` efface
    l'expression ``Calcul HT`` de la même ligne, tandis qu'une modification de
    l'expression reste prioritaire sur l'ancien montant.
    """
    base = source.copy(deep=True)
    candidate = (edited if edited is not None else source).copy(deep=True)
    candidate = candidate.drop(columns=["Sélection"], errors="ignore")
    if not candidate.index.is_unique:
        candidate = candidate.reset_index(drop=True)
    if not base.index.is_unique:
        base = base.reset_index(drop=True)
    aligned = resolve_ht_priority(base, candidate)
    result = apply_fnp(aligned, date_cloture, config)
    result.attrs["fnp_calculation_errors"] = result.attrs.get("fnp_calculation_errors", [])
    return result


def apply_default_vat(frame: pd.DataFrame, rate: Decimal | int | float = Decimal("20")) -> pd.DataFrame:
    """Complète le taux TVA vide sur les lignes dont le HT est non nul."""
    result = frame.copy(deep=True)
    if "Taux TVA (%)" in result:
        result["Taux TVA (%)"] = result["Taux TVA (%)"].astype(object)
    default = Decimal(str(rate))
    if not Decimal("0") <= default <= Decimal("100"):
        raise ValueError("Le taux TVA par défaut doit être compris entre 0 et 100 %." )
    for index, row in result.iterrows():
        rate_value = _value_or_none(row.get("Taux TVA (%)"))
        amount = _value_or_none(row.get("Montant HT"))
        expression = _value_or_none(row.get("Calcul HT"))
        if rate_value in (None, "") and (amount not in (None, "", 0) or expression not in (None, "")):
            result.at[index, "Taux TVA (%)"] = default
    return result


def _value_or_none(value: Any) -> Any:
    if value is None or value is pd.NA or value is pd.NaT:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    return value


def editor_frame(rows: pd.DataFrame, custom_types: dict[str, str] | None = None) -> pd.DataFrame:
    """Prépare une vue typée pour ``st.data_editor`` sans convertir la source."""
    custom_types = custom_types or {}
    frame = rows.copy(deep=True).reset_index(drop=True)
    # Compatibilité avec les brouillons créés avant le renommage métier.
    if "Code analytique" not in frame.columns and "Analytique" in frame.columns:
        frame = frame.rename(columns={"Analytique": "Code analytique"})
    for column in frame.columns:
        if column in {"Montant HT", "TVA forcée", "TVA", "TTC"} or custom_types.get(column) == "nombre":
            values = frame[column].map(_value_or_none)
            frame[column] = pd.to_numeric(values, errors="coerce").astype("Float64")
        elif column == "Taux TVA (%)":
            frame[column] = pd.to_numeric(frame[column], errors="coerce").astype("Float64")
        elif column in {"Source", "Statut", "Description", "N° compte", "Code analytique", "Calcul HT", "Note"}:
            frame[column] = frame[column].map(_value_or_none).astype("string")
        elif custom_types.get(column) == "date":
            frame[column] = pd.to_datetime(frame[column], errors="coerce")
        else:
            frame[column] = frame[column].map(_value_or_none)
    frame.insert(0, "Sélection", False)
    return frame


def _editor_config(custom_columns: list[str], custom_types: dict[str, str]) -> dict[str, Any]:
    config: dict[str, Any] = {
        "Description": st.column_config.TextColumn("Description", width="large"),
        "N° compte": st.column_config.TextColumn("N° compte", help="Compte de charge complet, par exemple 606100"),
        "Code analytique": st.column_config.TextColumn("Code analytique", width="medium"),
        "Calcul HT": st.column_config.TextColumn(
            "Calcul HT", width="large",
            help="Expression, par exemple 15000/12*8 ou 15000/12*MOIS",
        ),
        "Montant HT": st.column_config.NumberColumn("Montant HT", format="%.2f"),
        "Taux TVA (%)": st.column_config.NumberColumn("Taux TVA (%)", format="%.2f", min_value=0, max_value=100),
        "TVA forcée": st.column_config.NumberColumn("TVA forcée", format="%.2f", min_value=0),
        "TVA": st.column_config.NumberColumn("TVA", format="%.2f", disabled=True),
        "TTC": st.column_config.NumberColumn("TTC", format="%.2f", disabled=True),
        "Note": st.column_config.TextColumn("Note", width="large"),
        "Source": st.column_config.TextColumn("Source", disabled=True),
        "Ligne fichier": st.column_config.NumberColumn("Ligne fichier", format="%d", disabled=True),
        "Statut": st.column_config.TextColumn("Statut", disabled=True),
    }
    for name in custom_columns:
        kind = custom_types.get(name, "texte")
        config[name] = (
            st.column_config.NumberColumn(name, format="%.2f") if kind == "nombre" else
            st.column_config.DateColumn(name, format="DD/MM/YYYY") if kind == "date" else
            st.column_config.TextColumn(name)
        )
    return config


def _set_manual_source(frame: pd.DataFrame) -> pd.DataFrame:
    """Marque les lignes saisies dans la grille sans écraser un import futur."""
    result = frame.copy(deep=True)
    if "Source" not in result:
        result["Source"] = pd.Series(dtype="string")
    protected = {"Source", "Ligne fichier", "Statut", "TVA", "TTC"}
    for index, row in result.iterrows():
        has_input = any(_value_or_none(row.get(column)) not in (None, "") for column in result.columns if column not in protected)
        if has_input and _value_or_none(row.get("Source")) in (None, ""):
            result.at[index, "Source"] = "Manuel"
    return result


@st.cache_data(show_spinner=False)
def _detect_cached(content: bytes, name: str, include_hidden: bool,
                   sheet_name: str | None = None) -> DetectionResult:
    """Détecte une fois par empreinte, option de lignes masquées et feuille."""
    options: dict[str, Any] = {"include_hidden": include_hidden}
    if sheet_name:
        options["sheet_name"] = sheet_name
    return detect(content, name, FNP_SPEC, options)


def merge_fnp_frames(existing: pd.DataFrame, imported: pd.DataFrame, mode: str) -> pd.DataFrame:
    """Fusionne deux saisies sans modifier les DataFrames d'origine."""
    if mode not in {"Remplacer", "Ajouter"}:
        raise ValueError("Mode d'import FNP inconnu.")
    if mode == "Remplacer":
        return imported.copy(deep=True).reset_index(drop=True)
    columns = list(dict.fromkeys([*existing.columns, *imported.columns]))
    return pd.concat([existing.reindex(columns=columns), imported.reindex(columns=columns)], ignore_index=True)


def _mapping_from_choices(result: DetectionResult, choices: dict[str, str], include_hidden: bool) -> DetectionResult:
    """Reconstruit le mapping après sélection manuelle des colonnes."""
    if result.sheet is None or result.header_row is None:
        return result
    updated = deepcopy(result)
    headers = updated.sheet.values[updated.header_row - 1]
    mapping: dict[str, ColumnMapping] = {}
    for field in FNP_SPEC.champs:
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
        raise ValueError("Une colonne du fichier ne peut correspondre à plusieurs champs FNP.")
    rows, ignored, total_row, total_values = detect_rows(
        updated.sheet, updated.header_row, mapping, FNP_SPEC, include_hidden=include_hidden
    )
    updated.mapping, updated.rows, updated.ignored_rows = mapping, rows, ignored
    updated.total_row, updated.total_values = total_row, total_values
    required = {field.key for field in FNP_SPEC.champs if field.obligatoire}
    if not required.issubset(mapping):
        updated.status = "mapping_incomplet"
    elif updated.type_detecte == "inconnu":
        updated.status = "type_incertain"
    elif updated.type_detecte != "fnp":
        updated.status = "type_incompatible"
    else:
        updated.status = "pret"
    return updated


def _render_import(date_cloture: date) -> None:
    """Téléversement, rapport et import explicite dans la grille FNP."""
    with st.expander("Importer un fichier FNP", expanded=False):
        st.caption("Formats acceptés : Excel (.xlsx/.xlsm/.xls si lisible) ou CSV. Aucune ligne n'est ajoutée avant confirmation.")
        success = st.session_state.pop("cutoff_fnp_import_success", None)
        if success:
            st.success(success, icon=":material/check_circle:")
        report = st.session_state.get("cutoff_fnp_import_report")
        if report:
            with st.expander("Dernier rapport d'import", expanded=False):
                st.write(report)
        st.info("La TVA et le TTC du fichier ne sont pas repris : ils sont recalculés. Une TVA divergente en dur est reprise comme TVA forcée.")
        version = st.session_state["cutoff_fnp_uploader_version"]
        upload = st.file_uploader(
            "Fichier FNP", type=["xlsx", "xlsm", "xls", "csv"],
            key=f"cutoff_fnp_uploader_v{version}",
        )
        ignore_hidden = st.checkbox("Ignorer les lignes masquées", value=False, key="cutoff_fnp_ignore_hidden")
        include_hidden = not ignore_hidden
        content = st.session_state.get("cutoff_fnp_upload_content", b"")
        upload_name = st.session_state.get("cutoff_fnp_upload_name", "")
        if upload is not None:
            content, upload_name = upload.getvalue(), upload.name
            st.session_state["cutoff_fnp_upload_content"] = content
            st.session_state["cutoff_fnp_upload_name"] = upload_name
            if len(content) > 100 * 1024 * 1024:
                st.session_state["cutoff_fnp_import_notice"] = ("error", "Le fichier dépasse la taille maximale de 100 Mo.")
            else:
                digest = hashlib.sha256(content + str(include_hidden).encode()).hexdigest()
                if digest != st.session_state.get("cutoff_fnp_import_digest"):
                    try:
                        st.session_state["cutoff_fnp_import_result"] = _detect_cached(content, upload_name, include_hidden)
                        st.session_state["cutoff_fnp_import_digest"] = digest
                        st.session_state["cutoff_fnp_import_notice"] = None
                    except (DetectionError, ValueError, OSError) as exc:
                        st.session_state["cutoff_fnp_import_result"] = None
                        st.session_state["cutoff_fnp_import_digest"] = digest
                        st.session_state["cutoff_fnp_import_notice"] = ("error", f"Fichier illisible : {exc}")
        notice = st.session_state.get("cutoff_fnp_import_notice")
        if notice:
            (st.error if notice[0] == "error" else st.warning)(notice[1], icon=":material/error:")
        result = st.session_state.get("cutoff_fnp_import_result")
        if not isinstance(result, DetectionResult):
            return

        candidates = [item["sheet"] for item in result.sheet_candidates]
        if result.sheet_name and result.sheet_name not in candidates:
            candidates.insert(0, result.sheet_name)
        if len(candidates) > 1:
            selected_sheet = st.selectbox(
                "Feuille détectée", candidates,
                index=candidates.index(result.sheet_name) if result.sheet_name in candidates else 0,
                key=f"cutoff_fnp_import_sheet_{st.session_state.get('cutoff_fnp_import_digest')}",
            )
            if selected_sheet != result.sheet_name and st.button("Analyser cette feuille", key="cutoff_fnp_reanalyze_sheet"):
                try:
                    st.session_state["cutoff_fnp_import_result"] = _detect_cached(content, upload_name, include_hidden, selected_sheet)
                    st.rerun()
                except (DetectionError, ValueError, OSError) as exc:
                    st.error(f"Analyse impossible : {exc}", icon=":material/error:")

        st.write(f"**Type détecté :** {result.type_detecte or 'incertain'} · **Confiance :** {result.type_confiance:.0%}")
        st.write(f"**Feuille :** {result.sheet_name or 'à choisir'} · **En-tête :** {result.header_row or 'non trouvé'}")
        if result.status == "type_incompatible":
            st.error("Ce fichier n'est pas un fichier FNP. L'import est bloqué.", icon=":material/block:")
        type_confirmed = result.status != "type_incertain"
        if result.status == "type_incertain":
            type_confirmed = st.checkbox("Je confirme que ce fichier est un fichier FNP", key="cutoff_fnp_confirm_type")
            st.warning("Le type est incertain : confirmez explicitement avant de continuer.", icon=":material/warning:")
        if result.status == "mapping_incomplet":
            st.warning("Le mapping est incomplet. Sélectionnez les colonnes obligatoires manquantes.", icon=":material/warning:")

        with st.expander("Correspondance des colonnes ›", expanded=False):
            if result.sheet is not None and result.header_row:
                headers = [str(value) for value in result.sheet.values[result.header_row - 1]]
                choices: dict[str, str] = {}
                with st.form("cutoff_fnp_mapping_form"):
                    mapping_columns = st.columns(len(FNP_SPEC.champs), gap="small")
                    for column, field in zip(mapping_columns, FNP_SPEC.champs):
                        current = result.mapping.get(field.key)
                        options = ["— non mappé —", *headers]
                        default = headers.index(current.column_name) + 1 if current and current.column_name in headers else 0
                        with column:
                            choices[field.key] = st.selectbox(
                                f"{field.libelle}{' *' if field.obligatoire else ''}", options,
                                index=default,
                                key=f"cutoff_fnp_mapping_{version}_{st.session_state.get('cutoff_fnp_import_digest')}_{field.key}",
                            )
                    if st.form_submit_button("Valider le mapping", type="primary"):
                        try:
                            st.session_state["cutoff_fnp_import_result"] = _mapping_from_choices(result, choices, include_hidden)
                            st.rerun()
                        except ValueError as exc:
                            st.error(str(exc), icon=":material/error:")
            if result.mapping:
                st.dataframe(pd.DataFrame([
                    {"Champ": item.field, "Colonne": item.column_name,
                     "Confiance": f"{item.confidence:.0%}", "État": item.status}
                    for item in result.mapping.values()
                ]), hide_index=True, width="stretch")

        st.write(f"Lignes détectées : **{len(result.rows)}** · ignorées : **{len(result.ignored_rows)}** · ligne TOTAL : **{result.total_row or 'non repérée'}** · lignes masquées : **{len(result.hidden_rows)}**")
        if result.ignored_rows:
            with st.expander("Lignes ignorées", expanded=False):
                st.dataframe(pd.DataFrame(result.ignored_rows), hide_index=True, width="stretch")
        if result.alerts:
            with st.expander(f"Alertes de détection ({len(result.alerts)}) ›", expanded=False):
                for alert in result.alerts:
                    st.warning(alert, icon=":material/warning:")

        conversion_failed = False
        preview = empty_fnp_frame()
        preview_options: dict[str, Any] = {"warnings": [], "confirm_type": type_confirmed, "tva_en_dur": "forcer"}
        try:
            if result.status in {"pret", "type_incertain"} and type_confirmed:
                imported_preview = to_fnp_frame(result, options=preview_options)
                preview = apply_fnp(imported_preview, date_cloture)
                reconciliation = reconcile(imported_preview, result, date_cloture)
                controls = [*preview_options["warnings"], *reconciliation["alerts"]]
                if controls:
                    with st.expander(f"Rapprochement et alertes ({len(controls)}) ›", expanded=False):
                        for message in controls:
                            st.warning(message, icon=":material/warning:")
                if len(preview):
                    st.caption("Aperçu des 10 premières lignes normalisées")
                    st.dataframe(editor_frame(preview.head(10)), hide_index=True, width="stretch")
        except (FnpImportError, ValueError, TypeError) as exc:
            st.error(f"Normalisation impossible : {exc}", icon=":material/error:")
            conversion_failed = True

        non_empty = len(st.session_state["cutoff_fnp_rows"]) > 0
        mode = st.radio("Mode d'import", ["Remplacer", "Ajouter"], index=1 if non_empty else 0,
                        horizontal=True, key="cutoff_fnp_import_mode")
        confirm = st.checkbox("Je confirme le remplacement de la saisie existante",
                              key="cutoff_fnp_import_confirm_replace",
                              disabled=mode != "Remplacer" or not non_empty)
        allowed = (not conversion_failed and result.status in {"pret", "type_incertain"}
                   and len(result.rows) > 0 and type_confirmed
                   and (mode != "Remplacer" or not non_empty or confirm))
        if st.button("Importer dans la feuille de saisie", key="cutoff_fnp_confirm_import",
                     type="primary", disabled=not allowed):
            try:
                imported = apply_fnp(to_fnp_frame(result, options={"warnings": [], "confirm_type": type_confirmed}), date_cloture)
                merged = merge_fnp_frames(st.session_state["cutoff_fnp_rows"], imported, mode)
                st.session_state["cutoff_fnp_rows"] = apply_fnp(merged, date_cloture)
                st.session_state["cutoff_fnp_import_report"] = {
                    "Fichier": result.source_name, "Feuille": result.sheet_name,
                    "Type": result.type_detecte, "En-tête": result.header_row,
                    "Lignes importées": len(imported), "Lignes ignorées": result.ignored_rows,
                    "Alertes": result.alerts + preview_options["warnings"],
                    "Rapprochement": reconcile(imported, result, date_cloture),
                }
                st.session_state["cutoff_fnp_editor_version"] += 1
                st.session_state["cutoff_fnp_editor_base_version"] = -1
                st.session_state["cutoff_fnp_uploader_version"] += 1
                st.session_state["cutoff_fnp_import_result"] = None
                st.session_state["cutoff_fnp_import_digest"] = None
                st.session_state.pop("cutoff_fnp_upload_content", None)
                st.session_state.pop("cutoff_fnp_upload_name", None)
                st.session_state["cutoff_fnp_import_success"] = f"{len(imported)} ligne(s) importée(s) dans la grille FNP."
                st.rerun()
            except (FnpImportError, ValueError, TypeError) as exc:
                st.error(f"Import impossible : {exc}", icon=":material/error:")


def _row_actions(edited: pd.DataFrame) -> None:
    if "Sélection" not in edited:
        return
    selected = edited.index[edited["Sélection"].fillna(False).astype(bool)].tolist()
    duplicate_col, delete_col = st.columns(2)
    duplicate = duplicate_col.button("Dupliquer les lignes sélectionnées", key="cutoff_fnp_duplicate_rows", disabled=not selected)
    delete = delete_col.button("Supprimer les lignes sélectionnées", key="cutoff_fnp_delete_rows", disabled=not selected)
    if duplicate or delete:
        rows = st.session_state["cutoff_fnp_rows"]
        if duplicate:
            rows = pd.concat([rows, rows.loc[selected].copy()], ignore_index=True)
        else:
            rows = rows.drop(index=selected).reset_index(drop=True)
        st.session_state["cutoff_fnp_rows"] = rows
        st.session_state["cutoff_fnp_editor_version"] += 1
        st.rerun()


def _custom_columns_controls() -> None:
    custom = list(st.session_state["cutoff_fnp_custom_columns"])
    custom_types = dict(st.session_state["cutoff_fnp_custom_column_types"])
    with st.expander("Colonnes personnalisées", expanded=False):
        st.caption("Elles restent dans la grille de saisie et ne sont pas envoyées dans l'écriture comptable.")
        with st.form("cutoff_fnp_add_column"):
            name = st.text_input("Nom de la colonne", placeholder="Commentaire")
            kind = st.selectbox("Type", ["texte", "nombre", "date"], key="cutoff_fnp_column_type")
            if st.form_submit_button("Ajouter la colonne", type="primary"):
                try:
                    clean = normalize_custom_column_name(name, [*FNP_ALL_COLUMNS, *custom])
                    rows = st.session_state["cutoff_fnp_rows"].copy()
                    rows[clean] = pd.Series(dtype="object")
                    st.session_state["cutoff_fnp_rows"] = rows
                    st.session_state["cutoff_fnp_custom_columns"] = [*custom, clean]
                    st.session_state["cutoff_fnp_custom_column_types"] = {**custom_types, clean: kind}
                    st.session_state["cutoff_fnp_editor_version"] += 1
                    st.rerun()
                except ValueError as exc:
                    st.error(str(exc), icon=":material/error:")
        if custom:
            remove = st.selectbox("Colonne à supprimer", custom, key="cutoff_fnp_remove_column")
            if st.button("Supprimer la colonne", key="cutoff_fnp_delete_column"):
                st.session_state["cutoff_fnp_rows"] = st.session_state["cutoff_fnp_rows"].drop(columns=[remove], errors="ignore")
                st.session_state["cutoff_fnp_custom_columns"] = [column for column in custom if column != remove]
                st.session_state["cutoff_fnp_custom_column_types"] = {column: value for column, value in custom_types.items() if column != remove}
                st.session_state["cutoff_fnp_editor_version"] += 1
                st.rerun()


def _render_totals(rows: pd.DataFrame, date_cloture: date) -> None:
    totals = compute_totals(rows)
    st.markdown("**TOTAL FACTURES NON PARVENUES**")
    columns = st.columns(3)
    for column, label, key in zip(columns, ("Total HT", "Total TVA", "Total TTC"), ("total_ht", "total_tva", "total_ttc")):
        with column:
            st.metric(label, f"{totals[key]:,.2f} €".replace(",", " ").replace(".", ","))
    if not totals["coherent"]:
        st.error("Incohérence : le TTC doit être égal au HT + TVA.", icon=":material/error:")
    errors = rows.attrs.get("fnp_calculation_errors", [])
    if any(error for error in errors):
        with st.expander("Erreurs de calcul", expanded=False):
            for line, error in enumerate(errors, 1):
                if error:
                    st.error(f"Ligne {line} : {error}")


def _render_validation(validation: ValidationResult) -> None:
    """Affiche les problèmes métier sans masquer les lignes valides."""
    counts = validation.statuses.value_counts().to_dict()
    valid = int(counts.get("valide", 0))
    warning = int(counts.get("valide_avertissement", 0))
    zero = int(counts.get("sans_fnp", 0))
    invalid = int(counts.get("invalide", 0))
    st.markdown(
        f"**Synthèse :** {valid} valide(s) · {warning} avec avertissement · "
        f"{zero} sans FNP · {invalid} invalide(s)"
    )
    if validation.errors:
        render_blocking_errors(validation.errors)
    if validation.warnings:
        with st.expander(f"Avertissements ({len(validation.warnings)}) ›", expanded=False):
            for problem in validation.warnings:
                st.warning(f"Ligne {problem['line']} : {problem['message']}.", icon=":material/warning:")
    infos = [problem for problem in validation.problems if problem["severity"] == "info"]
    if infos:
        with st.expander(f"Informations ({len(infos)}) ›", expanded=False):
            for problem in infos:
                st.caption(f"Ligne {problem['line']} : {problem['message']}")


def filter_fnp_frame(frame: pd.DataFrame, validation: ValidationResult,
                     filters: dict[str, Any] | None = None) -> pd.DataFrame:
    """Filtre les lignes source sans modifier la grille générale."""
    filters = filters or {}
    source = frame.copy(deep=True).reset_index(drop=True)
    if "Code analytique" not in source.columns and "Analytique" in source.columns:
        source = source.rename(columns={"Analytique": "Code analytique"})
    source["_statut"] = validation.statuses.reset_index(drop=True).astype("string")
    for column in ("Description", "Code analytique", "N° compte", "Source"):
        if column not in source:
            source[column] = ""
        source[column] = source[column].fillna("").astype(str).str.strip()
    mask = pd.Series(True, index=source.index)
    for column, key in (("Description", "description"), ("Code analytique", "analytic"),
                        ("N° compte", "account"), ("Source", "source"), ("_statut", "status")):
        values = filters.get(key) or []
        if values:
            mask &= source[column].isin(values)
    rates = filters.get("rate") or []
    if rates:
        numeric_rates = pd.to_numeric(source.get("Taux TVA (%)"), errors="coerce")
        mask &= numeric_rates.isin(rates)
    kind = filters.get("kind", "Toutes")
    if kind != "Toutes":
        mask &= source["_statut"].isin({
            "Valides": {"valide", "valide_avertissement"},
            "Invalides": {"invalide"},
        }[kind])
    return source.loc[mask].drop(columns=["_statut"])


def build_fnp_preview(frame: pd.DataFrame, date_cloture: date,
                      validation: ValidationResult | None = None) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Construit l'aperçu et son contrôle d'équilibre hors Streamlit."""
    if validation is None:
        validation = validate_fnp(frame, date_cloture)
    journal = build_fnp_journal(frame, date_cloture, validation)
    balance = check_balance(journal)
    return journal, {"validation": validation, "balance": balance,
                     "export_allowed": journal_export_allowed(journal) and balance["equilibre"]}


def filtered_fnp_journal(frame, date_cloture, validation, filters=None):
    """Conserve les statuts généraux : filtrer ne peut pas blanchir un doublon.

    La TVA globale est recalculée sur les seules lignes valides sélectionnées,
    puis le filtre de bloc est appliqué aux écritures (pas aux comptes source).
    """
    filters = filters or {}
    selected = filter_fnp_frame(frame, validation, filters)
    statuses = validation.statuses.reset_index(drop=True).loc[selected.index]
    subset_validation = ValidationResult(statuses=statuses, has_blocking=validation.has_blocking)
    result = build_fnp_journal(selected, date_cloture, subset_validation)
    block = filters.get("block", "Tous")
    if block == "Charges":
        result = result[result["Numéro de compte"].astype(str).str.startswith("6")].copy()
    elif block != "Tous":
        result = result[result["Numéro de compte"].astype(str).eq(block)].copy()
    return result


def reconciliation_4081(frame, reference):
    """Le solde est facultatif ; zéro est un solde renseigné, pas une absence."""
    balance = to_decimal(reference)
    total = compute_totals(frame)["total_ttc"]
    return {"solde_4081": balance, "total_ttc": total,
            "ecart_4081": None if balance is None else round_money(balance - total)}


def _money_fr(value):
    return f"{value:,.2f}".replace(",", " ").replace(".", ",") + " €"


def _reset_fnp_filters():
    for field in ("description", "analytic", "account", "source", "status", "block", "rate", "kind"):
        st.session_state.pop(f"cutoff_fnp_filter_{field}", None)


def _render_journal(frame: pd.DataFrame, date_cloture: date,
                    validation: ValidationResult, *, show_processing: bool = False) -> None:
    """Affiche l'écriture générale et un sous-total filtré."""
    with timed_processing(
        "cutoff_fnp_last_processing_seconds",
        "Contrôles, génération et équilibrage de l’écriture FNP…",
        enabled=show_processing,
    ):
        journal, report = build_fnp_preview(frame, date_cloture, validation)
    render_processing_time("cutoff_fnp_last_processing_seconds")
    balance = report["balance"]
    st.session_state["cutoff_fnp_validation"] = validation
    st.session_state["cutoff_fnp_journal"] = journal
    st.session_state["cutoff_fnp_export_allowed"] = report["export_allowed"]
    st.subheader("Aperçu — Écriture comptable FNP", anchor=False)
    if not report["export_allowed"]:
        st.error("Export de l'écriture interdit : corrigez les erreurs bloquantes ou le déséquilibre. L'aperçu contient uniquement les lignes valides.")
    if balance["equilibre"]:
        st.success(f"Écriture équilibrée : Oui · Écart débit/crédit : {_money_fr(balance['ecart'])}")
    else:
        st.error(f"Écriture équilibrée : Non · Écart débit/crédit : {_money_fr(balance['ecart'])}")
    metric_cols = st.columns(3)
    metric_cols[0].metric("Lignes dans la grille", len(frame))
    metric_cols[1].metric("Lignes d'écriture", len(journal))
    metric_cols[2].metric("Lignes source retenues", journal.attrs["retained_line_count"])
    totals = compute_totals(frame)
    total_cols = st.columns(4)
    for col, label, amount in zip(total_cols,
            ("Total débit général", "Total crédit général", "Total TTC de la grille", "Crédits du bloc 4081"),
            (balance["total_debit"], balance["total_credit"], totals["total_ttc"], balance["total_credit"])):
        col.metric(label, _money_fr(amount))
    st.caption("Les lignes sans FNP et invalides ne produisent pas d'écriture. Chaque ligne retenue produit une dette et une charge ; la TVA est regroupée en une ligne.")
    if totals["total_ttc"] != balance["total_credit"]:
        st.warning("Le TTC de la grille diffère des crédits 4081 : consultez les lignes invalides exclues de l'écriture.")

    with st.expander("Filtres de l'aperçu", expanded=False):
        columns = st.columns(5, gap="small")
        with columns[0]:
            descriptions = st.multiselect("Description", sorted(frame.get("Description", pd.Series(dtype=str)).dropna().astype(str).unique()), key="cutoff_fnp_filter_description")
        with columns[1]:
            analytics = st.multiselect("Code analytique", sorted(frame.get("Code analytique", pd.Series(dtype=str)).dropna().astype(str).unique()), key="cutoff_fnp_filter_analytic")
        with columns[2]:
            accounts = st.multiselect("Compte", sorted(frame.get("N° compte", pd.Series(dtype=str)).dropna().astype(str).unique()), key="cutoff_fnp_filter_account")
        with columns[3]:
            sources = st.multiselect("Source", sorted(frame.get("Source", pd.Series(dtype=str)).dropna().astype(str).unique()), key="cutoff_fnp_filter_source")
        with columns[4]:
            statuses = st.multiselect("Statut", sorted(validation.statuses.dropna().astype(str).unique()), key="cutoff_fnp_filter_status")
        second_row = st.columns(3)
        block = second_row[0].selectbox("Bloc comptable", ["Tous", "4081", "Charges", "445860"], key="cutoff_fnp_filter_block")
        rates = second_row[1].multiselect("Taux TVA (%)", sorted(pd.to_numeric(frame.get("Taux TVA (%)"), errors="coerce").dropna().unique()), key="cutoff_fnp_filter_rate")
        kind = second_row[2].selectbox("Lignes", ["Toutes", "Valides", "Invalides"], key="cutoff_fnp_filter_kind")
        st.button("Réinitialiser les filtres", key="cutoff_fnp_reset_filters", on_click=_reset_fnp_filters)
    filters = {
        "description": descriptions, "analytic": analytics, "account": accounts,
        "source": sources, "status": statuses, "rate": rates, "kind": kind, "block": block,
    }
    st.session_state["cutoff_fnp_active_filters"] = filters
    filtered_journal = filtered_fnp_journal(frame, date_cloture, validation, filters)
    filtered_balance = check_balance(filtered_journal)
    st.caption(f"Sous-total filtré ({len(filtered_journal)} écritures) : débit {_money_fr(filtered_balance['total_debit'])} · crédit {_money_fr(filtered_balance['total_credit'])}. Le contrôle d'équilibre porte sur l'écriture générale.")
    edited_filtered = editable_journal(filtered_journal, "cutoff_fnp_preview_journal")
    if not edited_filtered.equals(filtered_journal):
        # Keep the technical source position and make corrections effective
        # for the subsequent balance check and export.
        for column in edited_filtered.columns:
            journal.loc[edited_filtered.index, column] = edited_filtered[column]
        journal.attrs.update(filtered_journal.attrs)
        filtered_journal = edited_filtered
        st.session_state["cutoff_fnp_journal"] = journal
        balance = check_balance(journal)
        export_allowed = journal_export_allowed(journal)
        st.session_state["cutoff_fnp_export_allowed"] = export_allowed
    st.caption(f"Totaux généraux : débit {balance['total_debit']:,.2f} € · crédit {balance['total_credit']:,.2f} € · lignes exclues de l'écriture : {len(journal.attrs.get('excluded_lines', []))}".replace(",", " ").replace(".", ","))
    reference = st.number_input("Solde comptable du compte 4081 (optionnel)", value=None, step=0.01,
                               key="cutoff_fnp_ref_balance_4081", help="Écart = solde saisi − Total TTC de la grille.")
    reconciliation = reconciliation_4081(frame, reference)
    st.session_state["cutoff_fnp_reconciliation_4081"] = reconciliation
    export_report = dict(st.session_state.get("cutoff_fnp_import_report") or {})
    export_report["Rapprochement 4081"] = reconciliation
    st.session_state["cutoff_fnp_export_report"] = export_report
    if reconciliation["ecart_4081"] is not None:
        st.info(f"Écart avec le solde 4081 : {_money_fr(reconciliation['ecart_4081'])}")


def _render_exports(frame: pd.DataFrame, journal: pd.DataFrame,
                    date_cloture: date, validation: ValidationResult) -> None:
    """Prépare les trois téléchargements FNP en mémoire."""
    st.subheader("Exports FNP", anchor=False)
    report = dict(st.session_state.get("cutoff_fnp_export_report") or st.session_state.get("cutoff_fnp_import_report") or {})
    respect_filters = st.checkbox("Respecter les filtres actifs", value=False, key="cutoff_fnp_export_filtered")
    if respect_filters:
        filters = st.session_state.get("cutoff_fnp_active_filters", {})
        journal = filtered_fnp_journal(frame, date_cloture, validation, filters)
        frame = filter_fnp_frame(frame, validation, filters)
        report["Filtres actifs"] = filters
        st.caption("Les filtres source limitent les saisies ; le filtre de bloc limite l'écriture. Un bloc isolé déséquilibré ne peut pas être exporté comme écriture comptable.")
    input_bytes = None
    journal_bytes = None
    both_bytes = None
    try:
        input_bytes = export_fnp(frame, journal, sheets="input", report=report)
    except (FnpExportError, ValueError, TypeError) as exc:
        st.warning(f"Export des saisies désactivé : {exc}")
    export_error = None
    try:
        journal_bytes = export_fnp(frame, journal, sheets="ecriture", report=report)
        both_bytes = export_fnp(frame, journal, sheets="both", report=report)
    except (FnpExportError, ValueError, TypeError) as exc:
        export_error = str(exc)
    if export_error:
        st.warning(f"Export de l'écriture désactivé : {export_error}", icon=":material/warning:")
    suffix = date_cloture.strftime("%Y-%m")
    columns = st.columns(3)
    columns[0].download_button("Télécharger les saisies FNP", input_bytes or b"",
                               file_name=f"Opencell_FNP_{suffix}_saisies.xlsx",
                               mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                               disabled=input_bytes is None, key="cutoff_fnp_download_input")
    columns[1].download_button("Télécharger l'écriture comptable FNP", journal_bytes or b"",
                               file_name=f"Opencell_FNP_{suffix}_ecritures.xlsx",
                               mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                               disabled=journal_bytes is None, key="cutoff_fnp_download_journal")
    columns[2].download_button("Télécharger les deux feuilles", both_bytes or b"",
                               file_name=f"Opencell_FNP_{suffix}.xlsx",
                               mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                               disabled=both_bytes is None, key="cutoff_fnp_download_both")


def render_fnp(date_cloture: date) -> None:
    """Rend la page FNP pour le mois de clôture partagé."""
    init_fnp_state()
    previous_date = st.session_state.get("cutoff_fnp_closing_date")
    st.session_state["cutoff_fnp_closing_date"] = date_cloture
    st.subheader("FNP — Factures non parvenues", anchor=False)
    st.caption(f"Mois de clôture : {date_cloture:%m/%Y} — Date de clôture : {date_cloture:%d/%m/%Y}")
    if previous_date != date_cloture and len(st.session_state["cutoff_fnp_rows"]):
        st.session_state["cutoff_fnp_validated"] = False
        st.info("Le mois de clôture a changé : les expressions Calcul HT utilisant MOIS ont été recalculées.")

    _render_import(date_cloture)

    st.markdown('<div class="oc-cutoff-grid-title">Écritures FNP à saisir</div>', unsafe_allow_html=True)
    rows = st.session_state["cutoff_fnp_rows"]
    custom = list(st.session_state["cutoff_fnp_custom_columns"])
    custom_types = dict(st.session_state["cutoff_fnp_custom_column_types"])
    version = st.session_state["cutoff_fnp_editor_version"]
    if st.session_state.get("cutoff_fnp_editor_base_version") != version:
        st.session_state["cutoff_fnp_editor_base"] = editor_frame(rows, custom_types)
        st.session_state["cutoff_fnp_editor_base_version"] = version
    if st.button("Appliquer 20 % aux taux vides", key="cutoff_fnp_apply_default_vat"):
        updated = apply_default_vat(rows)
        if not updated.equals(rows):
            st.session_state["cutoff_fnp_rows"] = updated
            st.session_state["cutoff_fnp_editor_version"] += 1
            st.session_state["cutoff_fnp_editor_base_version"] = -1
            st.rerun()
    edited = numbered_data_editor(
        st.session_state["cutoff_fnp_editor_base"],
        key=f"cutoff_fnp_editor_v{version}",
        num_rows="dynamic", hide_index=True, width="stretch", row_height=34,
        column_order=["Sélection", *FNP_COLUMNS, *custom, "Source", "Ligne fichier", "Statut"],
        column_config=_editor_config(custom, custom_types),
        disabled=["TVA", "TTC", "Source", "Ligne fichier", "Statut"],
    )
    computed = recalculate_fnp_frame(rows, edited, date_cloture)
    computed = _set_manual_source(computed)
    validation = validate_fnp(computed, date_cloture)
    computed["Statut"] = validation.statuses.astype("string").to_numpy()
    if not computed.equals(st.session_state["cutoff_fnp_rows"]):
        st.session_state["cutoff_fnp_rows"] = computed
        st.session_state["cutoff_fnp_validated"] = False
        st.session_state["cutoff_fnp_editor_base"] = editor_frame(computed, custom_types)
        st.session_state["cutoff_fnp_editor_base_version"] = version
    _row_actions(edited)
    _custom_columns_controls()
    _render_totals(st.session_state["cutoff_fnp_rows"], date_cloture)
    current_rows = st.session_state["cutoff_fnp_rows"]
    current_validation = validate_fnp(current_rows, date_cloture)
    validate_clicked = st.button(
        "Valider et générer l’écriture comptable",
        key="cutoff_fnp_validate", type="primary", icon=":material/check_circle:",
        help="Contrôle les lignes et génère l’aperçu comptable. Toute modification nécessite une nouvelle validation.",
    )
    if validate_clicked:
        st.session_state["cutoff_fnp_validated"] = True
        st.session_state["cutoff_fnp_generation_requested"] = True
    if not st.session_state.get("cutoff_fnp_validated", False):
        st.info("Modifiez les cellules si nécessaire, puis cliquez sur « Valider et générer l’écriture comptable ».", icon=":material/edit_document:")
        return
    _render_validation(current_validation)
    _render_journal(
        current_rows,
        date_cloture,
        current_validation,
        show_processing=st.session_state.pop("cutoff_fnp_generation_requested", False),
    )
    current_journal = st.session_state.get("cutoff_fnp_journal")
    if not isinstance(current_journal, pd.DataFrame):
        current_journal = build_fnp_journal(current_rows, date_cloture, current_validation)
    _render_exports(current_rows, current_journal, date_cloture, current_validation)


__all__ = ["editor_frame", "init_fnp_state", "recalculate_fnp_frame", "render_fnp"]
