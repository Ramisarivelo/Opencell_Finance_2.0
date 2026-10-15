"""Page d'attente commune aux modules annoncés mais pas encore livrés."""
import streamlit as st

from . import theme
from .format import fr_month
from .modules import BY_KEY, HOME


def render(key: str):
    module = BY_KEY[key]
    theme.hero(module.title, module.summary)
    with st.container(key="soon"):
        st.subheader("Module en préparation", anchor=False)
        st.markdown('<p class="oc-muted">Ce module n’est pas encore branché à l’application. Prévu :</p>',
                    unsafe_allow_html=True)
        theme.bullet_list(module.features)
        if module.depends_on:
            source = BY_KEY[module.depends_on]
            forecast = st.session_state.get("forecast")
            if forecast:
                closing = fr_month(forecast["metadata"].get("closing_month"))
                st.caption(f":material/check_circle: La {source.title.lower()} est générée "
                           f"(clôture {closing}) : elle alimentera ce module.")
            else:
                st.caption(f":material/info: Ce module s’appuiera sur la {source.title.lower()} : "
                           "générez-la d’abord.")
        if st.button(f"Aller à la {HOME.title.lower()}", icon=":material/arrow_back:", key="back_to_billing"):
            st.switch_page(HOME.page_path)
