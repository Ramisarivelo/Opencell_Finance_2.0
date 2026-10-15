"""Coquille de l'application : navigation par modules, contexte partagé, erreurs.

La barre latérale liste les modules par domaine (voir ``modules.py``) ; chaque page
porte son propre parcours. Sous le menu, le bloc « Dossier en cours » rappelle ce
que les modules partagent : MRR chargé, mois de clôture, référentiel et mode.
"""
from pathlib import Path
import logging

import streamlit as st

from .. import __version__
from . import theme
from .format import fr_month
from .modules import HOME, MODULES, SECTIONS

LOGO = Path(__file__).resolve().parents[1] / "assets" / "logo.svg"
LOGO_ICON = Path(__file__).resolve().parents[1] / "assets" / "logo_o.svg"  # le « O » seul, barre réduite


def reset_session():
    for key in list(st.session_state.keys()):
        del st.session_state[key]


def navigation():
    pages = {section: [] for section in SECTIONS}
    for module in MODULES:
        pages[module.section].append(st.Page(module.page_path, title=module.title, icon=module.icon,
                                             url_path=module.url, default=module is HOME))
    return st.navigation({section: items for section, items in pages.items() if items}, position="sidebar")


def session_context():
    """Bloc « Dossier en cours », rendu après la page pour refléter son état final."""
    name = st.session_state.get("mrr_name")
    forecast = st.session_state.get("forecast")
    referential = st.session_state.get("referential")
    closing = st.session_state.get("closing_month") or (forecast or {}).get("metadata", {}).get("closing_month")
    rows = [("MRR", name or "Aucun fichier chargé")]
    if name:
        rows += [("Clôture", fr_month(closing) or "À préciser"),
                 ("Référentiel", getattr(referential, "source_name", None) or "Aucun"),
                 ("Mode", "HT" if st.session_state.get("ht_mode", True) else "Strict"),
                 ("Base", "Générée" if forecast else "Non générée")]
    with st.sidebar:
        st.markdown(theme.context_card("Dossier en cours", rows), unsafe_allow_html=True)
        if name:
            st.button("Recommencer", icon=":material/restart_alt:", on_click=reset_session, key="reset",
                      help="Efface le fichier chargé, les paramètres et les résultats de tous les modules.",
                      width="stretch")
        st.caption(f"Opencell · version {__version__}")


def run():
    st.set_page_config(page_title="Opencell · Finance", page_icon=":material/receipt_long:", layout="wide")
    st.logo(str(LOGO), icon_image=str(LOGO_ICON), size="medium")
    theme.apply()
    theme.upcoming_badges([module.url for module in MODULES if not module.live])
    page = navigation()
    try:
        page.run()
    except ValueError as exc:
        st.error(f"Le traitement ne peut pas continuer : {exc}", icon=":material/error:")
    except Exception:
        logging.getLogger("opencell").exception("Application error")
        st.error("Le traitement n’a pas pu aboutir. Vérifiez les fichiers chargés et réessayez. "
                 "Le détail technique est dans le journal de l’application.", icon=":material/error:")
    finally:
        session_context()
