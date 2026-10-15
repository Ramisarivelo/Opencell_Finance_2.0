"""Resolve the explicitly configured resource folder and existing local layout."""
import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def user_data_directory():
    """Return the per-user business-data directory used by desktop builds."""
    configured = os.environ.get("OPENCELL_USER_DATA_DIR")
    if configured:
        return Path(configured).expanduser().resolve()
    documents = Path.home() / "Documents"
    return documents / "Opencell_MRR"


def mrr_directory():
    configured = os.environ.get("OPENCELL_MRR_DIR")
    if configured:
        return Path(configured).expanduser().resolve()
    user_dir = user_data_directory()
    if user_dir.is_dir():
        return user_dir / "data"
    original = PROJECT_ROOT / "MRR"
    relocated = PROJECT_ROOT.parent / "non" / "MRR"
    return original if original.is_dir() or not relocated.is_dir() else relocated


REFERENTIAL_NAME = "referentiel_forecast.xlsx"


def referential_path():
    """Référentiel Forecast : OPENCELL_REFERENTIEL, puis dossier utilisateur, puis dossier MRR.

    Le référentiel contient des données clients réelles : il n'est jamais versionné.
    """
    configured = os.environ.get("OPENCELL_REFERENTIEL")
    if configured:
        path = Path(configured).expanduser().resolve()
        return path if path.is_file() else None
    for folder in (user_data_directory(), mrr_directory()):
        candidate = folder / REFERENTIAL_NAME
        if candidate.is_file():
            return candidate
    return None


def referential_template():
    """Modèle vide du référentiel (en-têtes seulement), livré avec l'application."""
    return PROJECT_ROOT / "MRR" / "referentiel_forecast_modele.xlsx"
