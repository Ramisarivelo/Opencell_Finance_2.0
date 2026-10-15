"""Configuration d'authentification Pennylane, sans appel réseau.

La première phase utilise un Company API token dans un dossier de test. Le
mode lecture seule et le dry-run sont activés par défaut pour empêcher une
écriture accidentelle dans la comptabilité réelle.
"""
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
from typing import Mapping

from dotenv import dotenv_values

from .errors import PennylaneConfigurationError, PennylanePermissionError


DEFAULT_BASE_URL = "https://app.pennylane.com/api/external/v2"


def _boolean(value: object, default: bool) -> bool:
    if value is None or str(value).strip() == "":
        return default
    normalized = str(value).strip().lower()
    if normalized in {"1", "true", "yes", "oui", "on"}:
        return True
    if normalized in {"0", "false", "no", "non", "off"}:
        return False
    raise PennylaneConfigurationError(f"Valeur booléenne Pennylane invalide : {value!r}.")


@dataclass(frozen=True)
class PennylaneSettings:
    """Paramètres non sensibles et secret API chargé depuis l'environnement."""

    base_url: str = DEFAULT_BASE_URL
    api_token: str | None = None
    company_id: str | None = None
    environment: str = "sandbox"
    read_only: bool = True
    dry_run: bool = True
    allow_production_writes: bool = False

    def validate(self, *, for_write: bool = False) -> None:
        """Vérifie le minimum requis avant une opération Pennylane."""
        if not self.api_token:
            raise PennylaneConfigurationError("PENNYLANE_API_TOKEN est absent.")
        if not self.company_id:
            raise PennylaneConfigurationError("PENNYLANE_COMPANY_ID est absent.")
        if self.environment not in {"sandbox", "production"}:
            raise PennylaneConfigurationError("PENNYLANE_ENV doit être sandbox ou production.")
        if for_write and self.read_only:
            raise PennylanePermissionError("Le connecteur est en lecture seule (PENNYLANE_READ_ONLY=true).")
        if for_write and self.dry_run:
            raise PennylanePermissionError("Le connecteur est en simulation (PENNYLANE_DRY_RUN=true).")
        if for_write and self.environment == "production" and not self.allow_production_writes:
            raise PennylanePermissionError("Publication en production non activée : PENNYLANE_ALLOW_PRODUCTION_WRITES=true requis.")

    def headers(self) -> dict[str, str]:
        """Prépare les en-têtes sans exposer le token dans un log."""
        self.validate()
        return {"Authorization": f"Bearer {self.api_token}", "Accept": "application/json"}


def load_settings(env_file: str | Path | None = None,
                  environ: Mapping[str, str] | None = None) -> PennylaneSettings:
    """Charge la configuration sans modifier ``os.environ``.

    ``environ`` est prévu pour les tests. Les valeurs explicites de cet
    argument sont prioritaires, puis viennent le fichier `.env`, puis le
    processus courant.
    """
    values: dict[str, object] = {}
    if env_file:
        path = Path(env_file)
        if path.is_file():
            values.update({key: value for key, value in dotenv_values(path).items() if value is not None})
    values.update(os.environ)
    if environ is not None:
        values.update(environ)
    return PennylaneSettings(
        base_url=str(values.get("PENNYLANE_BASE_URL") or DEFAULT_BASE_URL).rstrip("/"),
        api_token=values.get("PENNYLANE_API_TOKEN") or None,
        company_id=values.get("PENNYLANE_COMPANY_ID") or None,
        environment=str(values.get("PENNYLANE_ENV") or "sandbox").strip().lower(),
        read_only=_boolean(values.get("PENNYLANE_READ_ONLY"), True),
        dry_run=_boolean(values.get("PENNYLANE_DRY_RUN"), True),
        allow_production_writes=_boolean(values.get("PENNYLANE_ALLOW_PRODUCTION_WRITES"), False),
    )
