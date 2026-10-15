"""Helpers for the editable accounting preview used by all cut-off pages."""
from __future__ import annotations

import pandas as pd
import streamlit as st


def editable_journal(journal: pd.DataFrame, key: str) -> pd.DataFrame:
    """Render the journal as an editable grid and keep user edits in session.

    ``Ligne source`` remains technical metadata and is hidden from the grid;
    every other displayed column can be corrected before export.  The caller
    remains responsible for rechecking balance and validation after edits.
    """
    previous = st.session_state.get(key)
    if (isinstance(previous, pd.DataFrame)
            and list(previous.columns) == list(journal.columns)
            and len(previous) == len(journal)):
        working = previous.copy(deep=True)
        working.attrs.update(journal.attrs)
    else:
        working = journal.copy(deep=True)
    view = working.drop(columns=["Ligne source"], errors="ignore")
    edited = st.data_editor(
        view,
        key=f"{key}_editor",
        hide_index=True,
        width="stretch",
        column_config={
            "Date": st.column_config.DateColumn(format="DD/MM/YYYY"),
            "Débit": st.column_config.NumberColumn(format="%.2f"),
            "Crédit": st.column_config.NumberColumn(format="%.2f"),
            "Libellé de ligne": st.column_config.TextColumn(width="large"),
        },
    )
    if not edited.equals(view):
        updated = working.copy(deep=True)
        for column in view.columns:
            updated.loc[edited.index, column] = edited[column]
        updated.attrs.update(working.attrs)
        working = updated
    st.session_state[key] = working.copy(deep=True)
    return working
