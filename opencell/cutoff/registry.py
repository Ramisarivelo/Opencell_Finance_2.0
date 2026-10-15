"""Registre indépendant de l'interface pour les écritures de cut-off."""
from __future__ import annotations
from dataclasses import dataclass
from collections.abc import Callable
from typing import Any

Renderer = Callable[..., Any]

@dataclass(frozen=True)
class ActionCutoff:
    code: str
    label: str
    available: bool = False
    renderer: Renderer | None = None
    domain: str = "ventes"

ACTIONS = (
    # PCA est désormais disponible au niveau du registre. Le rendu reste
    # injecté par la couche UI via register_renderer, sans importer Streamlit.
    ActionCutoff("PCA", "Produits constatés d'avance", True, None, "ventes"),
    ActionCutoff("FAE", "Factures à établir", True, None, "ventes"),
    ActionCutoff("AAE", "Avoirs à établir", True, None, "ventes"),
    # Le renderer sera injecté par l'UI à la tâche 7. Le registre expose déjà
    # l'action pour que le nombre de boutons soit piloté par cette source.
    ActionCutoff("CCA", "Charges constatées d'avance", True, None, "achats"),
    # Le renderer FNP sera injecté lorsque la page sera développée. L'action
    # est néanmoins enregistrée dès le socle afin que le sélecteur soit piloté
    # exclusivement par ce registre.
    ActionCutoff("FNP", "Factures non parvenues", True, None, "achats"),
)
BY_CODE = {item.code: item for item in ACTIONS}

def action(code: str) -> ActionCutoff:
    try:
        return BY_CODE[str(code).upper()]
    except KeyError as exc:
        raise ValueError(f"Action de cut-off inconnue : {code!r}.") from exc


def register_renderer(code: str, renderer: Renderer) -> None:
    """Injecte un rendu UI sans importer Streamlit dans ce registre."""
    if not callable(renderer):
        raise TypeError("Le rendu doit être appelable.")
    current = action(code)
    BY_CODE[current.code] = ActionCutoff(current.code, current.label, current.available, renderer, current.domain)
