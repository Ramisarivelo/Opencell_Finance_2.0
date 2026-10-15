"""Affichage compact des erreurs de validation dans les pages Streamlit."""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

import streamlit as st


def render_blocking_errors(errors: Iterable[Mapping[str, Any]], *, label: str = "erreur(s) bloquante(s)", limit: int = 5) -> None:
    """Affiche au plus ``limit`` erreurs et replie le reste dans ``> Détails``."""
    items = list(errors)
    if not items:
        return
    with st.container(border=True):
        st.error(f"{len(items)} {label}", icon=":material/block:")
        for problem in items[:limit]:
            st.markdown(f"**Ligne {problem['line']}** : {problem['message']}.")
        remaining = items[limit:]
        if remaining:
            with st.expander(f"> Détails des erreurs ({len(remaining)})", expanded=False):
                for problem in remaining:
                    st.markdown(f"**Ligne {problem['line']}** : {problem['message']}.")


__all__ = ["render_blocking_errors"]
