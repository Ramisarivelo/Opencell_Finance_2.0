"""Orchestration des règles métier Opencell après extraction Pennylane."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any, Mapping

import pandas as pd

from opencell.cutoff.aae import apply_aae
from opencell.cutoff.aae_journal import build_aae_journal, check_balance as check_aae_balance
from opencell.cutoff.aae_validation import validate_aae
from opencell.cutoff.cca import apply_cca
from opencell.cutoff.cca_journal import build_cca_journal, check_balance as check_cca_balance
from opencell.cutoff.cca_validation import validate_cca
from opencell.cutoff.fae import apply_computations
from opencell.cutoff.journal import build_fae_journal, check_balance as check_fae_balance
from opencell.cutoff.validation import validate_fae
from opencell.cutoff.fnp import apply_fnp
from opencell.cutoff.fnp_journal import build_fnp_journal, check_balance as check_fnp_balance
from opencell.cutoff.fnp_validation import validate_fnp
from opencell.cutoff.pca import apply_pca
from opencell.cutoff.pca_journal import build_pca_journal, check_balance as check_pca_balance
from opencell.cutoff.pca_validation import validate_pca


@dataclass(frozen=True)
class ProcessingResult:
    cutoff_type: str
    frame: pd.DataFrame
    validation: Any
    journal: pd.DataFrame
    balance: Mapping[str, Any]
    export_allowed: bool


def process_cutoff(cutoff_type: str, frame: pd.DataFrame, closing_date: date,
                   *, vat_referential: Mapping[str, Decimal] | None = None) -> ProcessingResult:
    """Calcule, valide et génère un journal sans aucun appel Pennylane."""
    code = str(cutoff_type).upper()
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("frame doit être un DataFrame.")
    if "Statut synchronisation" in frame and frame["Statut synchronisation"].isin(
        {"deleted", "deleted_pending_review"}
    ).any():
        raise ValueError("Lignes supprimées conservées pour audit : retirez-les de la sélection de génération après revue comptable.")
    reference = vat_referential or {}
    if code == "PCA":
        computed = apply_pca(frame.copy(deep=True), closing_date)
        validation = validate_pca(computed, closing_date)
        journal = build_pca_journal(computed, closing_date, validation)
        balance = check_pca_balance(journal)
    elif code == "FAE":
        computed = apply_computations(frame.copy(deep=True), reference)
        validation = validate_fae(computed, closing_date, reference)
        journal = build_fae_journal(computed, closing_date, validation)
        balance = check_fae_balance(journal)
    elif code == "AAE":
        computed = apply_aae(frame.copy(deep=True), reference)
        validation = validate_aae(computed, closing_date, reference)
        journal = build_aae_journal(computed, closing_date, validation)
        balance = check_aae_balance(journal)
    elif code == "CCA":
        computed = apply_cca(frame.copy(deep=True), closing_date)
        validation = validate_cca(computed, closing_date)
        journal = build_cca_journal(computed, closing_date, validation)
        balance = check_cca_balance(journal)
    elif code == "FNP":
        computed = apply_fnp(frame.copy(deep=True), closing_date)
        validation = validate_fnp(computed, closing_date)
        journal = build_fnp_journal(computed, closing_date, validation)
        balance = check_fnp_balance(journal)
    else:
        raise ValueError(f"Type de cut-off inconnu : {cutoff_type!r}.")
    has_blocking = bool(getattr(validation, "has_blocking", False) or journal.attrs.get("has_blocking", False))
    return ProcessingResult(code, computed, validation, journal, balance,
                            not has_blocking and bool(balance.get("equilibre", False)))


__all__ = ["ProcessingResult", "process_cutoff"]
