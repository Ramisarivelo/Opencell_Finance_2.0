"""Numérotation de présentation des grilles de saisie cut-off."""
from __future__ import annotations

import streamlit as st


def numbered_data_editor(data, **kwargs):
    """Affiche le numéro de ligne utilisé par les erreurs, sans l'exporter."""
    column = "N° ligne"
    view = data.copy(deep=True)
    view.insert(0, column, range(1, len(view) + 1))
    options = dict(kwargs)
    options["column_order"] = [column, *options.get("column_order", list(data.columns))]
    config = dict(options.get("column_config", {}))
    config[column] = st.column_config.NumberColumn(
        column, format="%d", width="small", disabled=True,
        help="Numéro correspondant à Ligne N dans les erreurs de validation.",
    )
    options["column_config"] = config
    disabled = options.get("disabled", [])
    options["disabled"] = True if disabled is True else [column, *(disabled or [])]
    edited = st.data_editor(view, **options)
    return edited.drop(columns=[column], errors="ignore")


__all__ = ["numbered_data_editor"]
