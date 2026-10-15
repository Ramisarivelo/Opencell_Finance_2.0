"""Indicateurs de durée communs aux traitements cut-off.

Le calcul est exécuté uniquement après l'action explicite « Valider et générer ».
Le spinner affiche le temps pendant le traitement et la dernière durée reste
visible après le rerun Streamlit pour rendre le résultat vérifiable.
"""
from __future__ import annotations

from contextlib import contextmanager
from time import perf_counter
from typing import Iterator

import streamlit as st


@contextmanager
def timed_processing(state_key: str, label: str, *, enabled: bool = True) -> Iterator[None]:
    """Exécute un traitement avec spinner chronométré et mémorisation en session."""
    started = perf_counter()
    try:
        if enabled:
            with st.spinner(label, show_time=True):
                yield
        else:
            yield
    finally:
        st.session_state[state_key] = round(perf_counter() - started, 2)


def render_processing_time(state_key: str) -> None:
    """Affiche la durée du dernier traitement lorsqu'elle est disponible."""
    elapsed = st.session_state.get(state_key)
    if elapsed is not None:
        st.caption(f":material/schedule: Dernier traitement : **{elapsed:.2f} seconde(s)**")


__all__ = ["timed_processing", "render_processing_time"]
