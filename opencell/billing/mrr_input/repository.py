"""Contrat minimal du stockage MRR Input 3.0."""
from __future__ import annotations
from typing import Protocol


class RepositoryConflict(RuntimeError):
    """La révision attendue n'est plus celle enregistrée."""


class ImmutableVersionError(RuntimeError):
    """Une version validée ou archivée ne peut pas être modifiée."""


class DuplicateValueError(ValueError):
    """Une valeur mensuelle existe déjà pour une clé métier."""


class MRRRepository(Protocol):
    def close(self) -> None: ...
