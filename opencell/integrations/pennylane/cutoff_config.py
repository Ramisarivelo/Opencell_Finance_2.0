"""Configuration métier du connecteur Pennylane pour les cut-offs.

Cette tâche ne réalise aucun appel réseau et ne modifie aucune donnée distante.
Elle valide uniquement le périmètre demandé avant l'extraction : module,
société, période, journaux, comptes, documents et politique d'extourne.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Iterable, Mapping

from .errors import PennylaneConfigurationError, PennylanePermissionError


CUTOFF_MODULES = frozenset({"FAE", "PCA", "CCA", "AAE", "FNP"})
EXTORNE_MODES = frozenset({"accounting_software", "opencell"})


def _date(value: date | datetime | str, field_name: str) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip()
    try:
        return date.fromisoformat(text)
    except ValueError as exc:
        raise PennylaneConfigurationError(
            f"{field_name} doit être une date ISO AAAA-MM-JJ : {value!r}."
        ) from exc


def _values(values: Iterable[str] | str | None) -> tuple[str, ...]:
    if values is None:
        return ()
    if isinstance(values, str):
        values = values.split(",")
    return tuple(dict.fromkeys(str(value).strip() for value in values if str(value).strip()))


@dataclass(frozen=True)
class CutoffPennylaneConfig:
    """Périmètre validé d'une extraction de cut-off.

    ``read_only`` et ``dry_run`` restent vrais par défaut. La configuration
    refuse donc toute écriture tant que la phase de cadrage n'est pas dépassée.
    """

    module: str
    company_id: str
    closing_period: date | datetime | str
    journal_codes: tuple[str, ...] = field(default_factory=tuple)
    allowed_accounts: tuple[str, ...] = field(default_factory=tuple)
    document_types: tuple[str, ...] = field(default_factory=tuple)
    status: tuple[str, ...] = field(default_factory=tuple)
    search_start: date | datetime | str | None = None
    search_end: date | datetime | str | None = None
    extourne_mode: str = "accounting_software"
    read_only: bool = True
    dry_run: bool = True

    def __post_init__(self) -> None:
        module = str(self.module).strip().upper()
        company = str(self.company_id).strip()
        period = _date(self.closing_period, "closing_period")
        start = _date(self.search_start, "search_start") if self.search_start is not None else None
        end = _date(self.search_end, "search_end") if self.search_end is not None else None
        extourne = str(self.extourne_mode).strip().lower()

        if module not in CUTOFF_MODULES:
            allowed = ", ".join(sorted(CUTOFF_MODULES))
            raise PennylaneConfigurationError(
                f"Module de cut-off inconnu : {module!r}. Valeurs autorisées : {allowed}."
            )
        if not company:
            raise PennylaneConfigurationError(
                "company_id est obligatoire : renseignez l'identifiant de la société Pennylane."
            )
        if extourne not in EXTORNE_MODES:
            raise PennylaneConfigurationError(
                "extourne_mode doit être 'accounting_software' ou 'opencell'."
            )
        if start is not None and end is not None and start > end:
            raise PennylaneConfigurationError(
                "search_start doit être antérieure ou égale à search_end."
            )
        if start is not None and period < start:
            raise PennylaneConfigurationError(
                "closing_period est antérieure à search_start. Vérifiez la période."
            )
        if end is not None and period > end:
            raise PennylaneConfigurationError(
                "closing_period est postérieure à search_end. Vérifiez la période."
            )
        if not self.read_only and self.dry_run is False:
            raise PennylanePermissionError(
                "Les écritures distantes ne sont pas activées pendant la tâche 1. "
                "Conservez read_only=True et dry_run=True."
            )

        object.__setattr__(self, "module", module)
        object.__setattr__(self, "company_id", company)
        object.__setattr__(self, "closing_period", period)
        object.__setattr__(self, "search_start", start)
        object.__setattr__(self, "search_end", end)
        object.__setattr__(self, "extourne_mode", extourne)
        object.__setattr__(self, "journal_codes", _values(self.journal_codes))
        object.__setattr__(self, "allowed_accounts", _values(self.allowed_accounts))
        object.__setattr__(self, "document_types", _values(self.document_types))
        object.__setattr__(self, "status", _values(self.status))

    @property
    def closing_period_iso(self) -> str:
        return self.closing_period.isoformat()  # type: ignore[union-attr]

    def validate_for_extraction(self) -> None:
        """Vérifie que le périmètre peut être transmis à l'extracteur."""
        if not self.company_id or not self.closing_period:
            raise PennylaneConfigurationError(
                "Une société et un mois de clôture sont obligatoires avant extraction."
            )

    def validate_for_write(self) -> None:
        """Refuse explicitement l'écriture tant que la tâche 1 est active."""
        raise PennylanePermissionError(
            "Écriture Pennylane indisponible pendant la tâche 1 : "
            "validation comptable, idempotence et recette requises."
        )

    def to_dict(self) -> dict[str, object]:
        return {
            "module": self.module,
            "company_id": self.company_id,
            "closing_period": self.closing_period_iso,
            "journal_codes": list(self.journal_codes),
            "allowed_accounts": list(self.allowed_accounts),
            "document_types": list(self.document_types),
            "status": list(self.status),
            "search_start": self.search_start.isoformat() if self.search_start else None,
            "search_end": self.search_end.isoformat() if self.search_end else None,
            "extourne_mode": self.extourne_mode,
            "read_only": self.read_only,
            "dry_run": self.dry_run,
        }

    @classmethod
    def from_mapping(cls, values: Mapping[str, object]) -> "CutoffPennylaneConfig":
        required = ("module", "company_id", "closing_period")
        missing = [name for name in required if not str(values.get(name, "")).strip()]
        if missing:
            raise PennylaneConfigurationError(
                "Configuration incomplète. Champs manquants : " + ", ".join(missing) + "."
            )
        return cls(
            module=str(values["module"]),
            company_id=str(values["company_id"]),
            closing_period=values["closing_period"],  # type: ignore[arg-type]
            journal_codes=values.get("journal_codes", ()),  # type: ignore[arg-type]
            allowed_accounts=values.get("allowed_accounts", ()),  # type: ignore[arg-type]
            document_types=values.get("document_types", ()),  # type: ignore[arg-type]
            status=values.get("status", ()),  # type: ignore[arg-type]
            search_start=values.get("search_start"),  # type: ignore[arg-type]
            search_end=values.get("search_end"),  # type: ignore[arg-type]
            extourne_mode=str(values.get("extourne_mode", "accounting_software")),
            read_only=bool(values.get("read_only", True)),
            dry_run=bool(values.get("dry_run", True)),
        )


__all__ = ["CUTOFF_MODULES", "EXTORNE_MODES", "CutoffPennylaneConfig"]
