"""Filtre d'éligibilité PCA à partir des lignes Customer invoice."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Mapping

from opencell.cutoff.parsing import parse_amount
from opencell.cutoff.schema import ALLOWED_PCA_REVENUE_ACCOUNTS

from .pca_period_parser import parse_pca_line


RETAINED_PERIODICITIES = frozenset({"quarterly", "semiannual", "annual"})
CUSTOM_PERIODICITY = "custom"


@dataclass(frozen=True)
class PcaFilterResult:
    all_rows: tuple[dict[str, Any], ...]
    eligible_rows: tuple[dict[str, Any], ...]
    excluded_rows: tuple[dict[str, Any], ...]
    quarantine_rows: tuple[dict[str, Any], ...]

    @property
    def counts(self) -> dict[str, int]:
        return {
            "input": len(self.all_rows),
            "eligible": len(self.eligible_rows),
            "excluded_monthly": len(self.excluded_rows),
            "quarantine": len(self.quarantine_rows),
        }


def _incomplete_reason(row: Mapping[str, Any]) -> str:
    """Contrôle les champs bloquants de publication avant l'éligibilité."""
    if not str(row.get("Client") or "").strip():
        return "client absent"
    try:
        amount = parse_amount(row.get("Montant HT"))
    except ValueError:
        return "montant HT invalide"
    if amount is None:
        return "montant HT absent"
    if str(row.get("Compte") or "").strip() not in ALLOWED_PCA_REVENUE_ACCOUNTS:
        return "compte de produit non autorisé"
    return ""


def apply_pca_filter(rows: Iterable[Mapping[str, Any]]) -> PcaFilterResult:
    """Classe chaque ligne une seule fois et conserve sa provenance brute.

    Règle retenue : toute période non mensuelle explicite est éligible, y
    compris une durée non calendaire (``custom``), car la règle métier est de
    retenir tout ce qui n'est pas mensuel. La quarantaine reste réservée aux
    périodes absentes ou ambiguës et aux lignes qui ne peuvent pas être
    publiées (client, montant HT ou compte absent).
    """
    all_rows: list[dict[str, Any]] = []
    eligible: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    quarantine: list[dict[str, Any]] = []
    for row in rows:
        parsed = parse_pca_line(row)
        periodicity = parsed.get("PCA_Periodicity")
        enriched = dict(parsed)
        status = parsed.get("PCA_Period_Status")
        reason = str(parsed.get("PCA_Period_Reason") or "")
        if status != "recognized":
            enriched.update({
                "PCA_Eligibility": "quarantine",
                "PCA_Eligibility_Reason": "période absente ou ambiguë"
                + (f" ({reason})" if reason else ""),
            })
            quarantine.append(enriched)
        elif periodicity == "monthly":
            enriched.update({"PCA_Eligibility": "excluded",
                             "PCA_Eligibility_Reason": "facturation mensuelle exclue du PCA"})
            excluded.append(enriched)
        elif periodicity in RETAINED_PERIODICITIES or periodicity == CUSTOM_PERIODICITY:
            incomplete = _incomplete_reason(enriched)
            if incomplete:
                enriched.update({"PCA_Eligibility": "quarantine",
                                 "PCA_Eligibility_Reason": f"{incomplete} : ligne non publiable"})
                quarantine.append(enriched)
            elif periodicity == CUSTOM_PERIODICITY:
                enriched.update({"PCA_Eligibility": "eligible",
                                 "PCA_Eligibility_Reason": "durée explicite non mensuelle retenue à contrôle"})
                eligible.append(enriched)
            else:
                enriched.update({"PCA_Eligibility": "eligible",
                                 "PCA_Eligibility_Reason": "périodicité non mensuelle retenue"})
                eligible.append(enriched)
        else:
            enriched.update({"PCA_Eligibility": "quarantine",
                             "PCA_Eligibility_Reason": "périodicité non reconnue"})
            quarantine.append(enriched)
        all_rows.append(enriched)
    return PcaFilterResult(tuple(all_rows), tuple(eligible), tuple(excluded), tuple(quarantine))


__all__ = ["CUSTOM_PERIODICITY", "PcaFilterResult", "RETAINED_PERIODICITIES", "apply_pca_filter"]
