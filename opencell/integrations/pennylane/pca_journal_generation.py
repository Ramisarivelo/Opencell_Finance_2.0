"""Génération contrôlée du journal PCA à partir des calculs validés."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any

import pandas as pd

from opencell.cutoff.pca_journal import (
    PcaJournalConfig,
    build_pca_journal,
    check_balance,
    journal_export_allowed,
)
from opencell.cutoff.pca_validation import validate_pca


@dataclass(frozen=True)
class PcaJournalResult:
    frame: pd.DataFrame
    journal: pd.DataFrame
    validation: Any
    balance: dict[str, Any]
    export_allowed: bool
    warnings: tuple[str, ...]


def generate_pca_journal(frame: pd.DataFrame, closing_date: date, *, pca_account: str = "4871",
                         journal_code: str = "SIT", product_account: str = "706",
                         include_zero_pca: bool = False) -> PcaJournalResult:
    """Valide et génère un journal PCA équilibré.

    ``4871`` reste la valeur du moteur existant ; le compte peut être changé
    explicitement après validation comptable. Aucun bloc d'extourne n'est créé.
    """
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Un DataFrame est attendu pour le journal PCA.")
    prepared = frame.copy(deep=True)
    warnings: list[str] = []
    if "Compte" not in prepared.columns:
        prepared["Compte"] = product_account
        warnings.append(f"Compte produit absent : valeur par défaut {product_account} appliquée.")
    else:
        missing = prepared["Compte"].isna() | prepared["Compte"].astype(str).str.strip().eq("")
        if missing.any():
            prepared.loc[missing, "Compte"] = product_account
            warnings.append(f"{int(missing.sum())} compte(s) produit absent(s) : valeur {product_account} appliquée.")
    validation = validate_pca(prepared, closing_date)
    config = PcaJournalConfig(journal_code=journal_code, pca_account=str(pca_account),
                              ignore_zero_pca=not include_zero_pca)
    journal = build_pca_journal(prepared, closing_date, validation, config)
    balance = check_balance(journal)
    export_allowed = journal_export_allowed(journal) and bool(balance.get("equilibre"))
    if not balance.get("equilibre"):
        warnings.append("Journal déséquilibré : export interdit.")
    if getattr(validation, "has_blocking", False):
        warnings.append("Validation PCA bloquante : aperçu conservé, export interdit.")
    journal.attrs["export_allowed"] = export_allowed
    journal.attrs["pca_account"] = str(pca_account)
    journal.attrs["product_account"] = str(product_account)
    journal.attrs["journal_code"] = str(journal_code)
    return PcaJournalResult(prepared, journal, validation, balance, export_allowed, tuple(warnings))


__all__ = ["PcaJournalResult", "generate_pca_journal"]
