"""Styles complémentaires au thème ``.streamlit/config.toml`` et composants HTML.

Le thème Streamlit porte les couleurs, la police et les rayons. Ce module ne
contient que ce que la configuration ne sait pas exprimer : le bandeau, le
suivi des étapes, les surfaces du navigateur et les ajustements mobiles.
"""
from html import escape

import streamlit as st

CSS = """
<style>
:root{
  --oc-red:#CF1428; --oc-red-dark:#A90F20; --oc-ink:#1A1416; --oc-muted:#6B5157;
  --oc-line:#E8DADD; --oc-tint:#FBEFF1; --oc-ok:#1E7F4F; --oc-warn:#9A6415;
}
::selection{background:#F6C9CF;color:var(--oc-ink)}
:focus-visible{outline:2px solid var(--oc-red)!important;outline-offset:2px}
[data-testid="stMainBlockContainer"]{padding-top:4rem;max-width:1280px}
[data-testid="stCheckbox"] label p{white-space:normal}
[data-testid="stElementToolbar"]{display:none!important}
[data-testid="stMetricValue"],[data-testid="stDataFrame"]{font-variant-numeric:tabular-nums}

/* Bandeau d'en-tête */
.st-key-hero{background:#171717;border-radius:16px;padding:22px 28px 24px;gap:6px;margin-bottom:.5rem}
.st-key-hero [data-testid="stMarkdownContainer"]{margin-bottom:0}
.st-key-hero h1{color:#fff;margin:0;padding:0;line-height:1.2}
.st-key-hero p{color:#E9D5D9;margin:0;font-size:.95rem;max-width:68ch}
.oc-rule{display:block;width:40px;height:3px;background:var(--oc-red);border-radius:2px;margin:0 0 8px}

/* Sections d'étapes */
[class*="st-key-step-"]{padding-top:1.25rem;gap:.75rem}
[class*="st-key-step-"] h3{margin-bottom:0}
.oc-file{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem 1rem;padding:12px 16px;
  background:#fff;border:1px solid var(--oc-line);border-radius:12px;font-size:.92rem;color:var(--oc-muted)}
.oc-file strong{color:var(--oc-ink);font-weight:620;word-break:break-all}
.oc-muted{color:var(--oc-muted);font-size:.9rem;margin:0}
.oc-list{margin:.25rem 0 0;padding-left:1.1rem;color:var(--oc-ink);font-size:.92rem;line-height:1.55}
.oc-list li{margin:.15rem 0}

/* Indicateurs : restent sur une ligne, même sur mobile */
.st-key-kpis [data-testid="stHorizontalBlock"]{flex-wrap:nowrap;gap:10px}
.st-key-kpis [data-testid="stColumn"]{min-width:0;width:auto;flex:1 1 0}
div[data-testid="stMetric"]{background:#fff;border:1px solid var(--oc-line);border-radius:12px;padding:14px 16px}
[data-testid="stMetricLabel"] p{color:var(--oc-muted);font-size:.8rem;font-weight:550}
[data-testid="stMetricValue"]{white-space:nowrap}

/* Navigation par modules (barre latérale) */
/* Logo centré ; le bouton de réduction reste à droite sans décaler le logo. */
[data-testid="stSidebarHeader"]{position:relative;justify-content:center;padding-bottom:.5rem}
[data-testid="stSidebarHeader"] [data-testid="stSidebarLogo"]{margin:0 auto}
[data-testid="stSidebarHeader"] [data-testid="stSidebarCollapseButton"]{position:absolute;right:.5rem;top:50%;transform:translateY(-50%)}
[data-testid="stSidebarHeader"] img{height:22px}

/* Barre réduite (écrans larges) : rail de 64 px avec le « O » et les icônes des modules. */
@media (min-width:641px){
  /* Le rail passe sous l'en-tête Streamlit (z-index 999990), qui porte le « O » et le bouton d'ouverture. */
  [data-testid="stSidebar"][aria-expanded="false"]{width:64px!important;min-width:64px!important;max-width:64px!important;
    transform:none!important;left:0!important;visibility:visible!important;overflow:hidden;z-index:999989!important}
  [data-testid="stSidebar"][aria-expanded="false"] > div{width:64px!important}
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarContent"]{padding:0!important;overflow:hidden}
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarNav"],
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarNavItems"]{width:64px!important;padding-left:0;padding-right:0}
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarHeader"],
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarUserContent"],
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stNavSectionHeader"] span,
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarNavLink"] > span:has([data-testid="stMarkdownContainer"]),
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarNavSeparator"]{display:none!important}
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarNav"]{padding-top:4.9rem!important}
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stNavSectionHeader"]{height:1px;margin:.6rem 12px;padding:0;
    background:var(--oc-line);overflow:hidden}
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarNavLink"]{justify-content:center;
    padding:9px 0;margin:2px 10px}
  [data-testid="stSidebar"][aria-expanded="false"] [data-testid="stSidebarNavLink"]::after{content:none!important}
  /* Le « O » (icône de st.logo) se place en tête du rail, le bouton d'ouverture juste dessous. */
  [data-testid="stHeaderLogo"]{position:fixed;top:10px;left:18px;height:28px}
  [data-testid="stExpandSidebarButton"]{position:fixed;top:42px;left:19px}
  [data-testid="stSidebar"][aria-expanded="false"] ~ section [data-testid="stMainBlockContainer"]{padding-left:3rem}
}
[data-testid="stNavSectionHeader"]{color:var(--oc-muted);font-size:.72rem;font-weight:650;margin-top:1rem}
[data-testid="stSidebarNavLink"]{border-radius:8px;padding-top:5px;padding-bottom:5px}
[data-testid="stSidebarNavLink"] span,[data-testid="stSidebarNavLink"] [data-testid="stMarkdownContainer"],[data-testid="stSidebarNavLink"] p{white-space:normal;text-overflow:clip;overflow:visible;line-height:1.3}
[data-testid="stSidebarNavLink"][aria-current="page"] span{color:var(--oc-ink);font-weight:620}
.oc-context{margin:1.25rem 0 .75rem;padding:12px 14px;border:1px solid var(--oc-line);border-radius:12px;background:#FBF8F8}
.oc-context p{margin:0 0 .5rem;font-size:.82rem;font-weight:650;color:var(--oc-ink)}
.oc-context dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 12px;margin:0;font-size:.8rem}
.oc-context dt{color:var(--oc-muted)}
.oc-context dd{margin:0;color:var(--oc-ink);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* En-tête d'étapes (page Base de facturation) */
/* Le conteneur Streamlit parent a la taille exacte du bloc : c'est lui qui colle en haut. */
[data-testid="stLayoutWrapper"]:has(> .st-key-stepper){position:sticky;top:3.75rem;z-index:20;background:#FBF8F8;padding:.35rem 0 .5rem;margin:-.35rem 0 -.5rem}
.oc-stepper{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;margin:0;padding:5px;list-style:none;
  background:#fff;border:1px solid var(--oc-line);border-radius:12px;box-shadow:0 2px 8px rgba(40,15,20,.05)}
.oc-stepper li{min-width:0}
.oc-stepper a{display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:8px;text-decoration:none;
  color:var(--oc-muted);transition:background .15s ease}
.oc-stepper a:hover{background:#FBF3F4;text-decoration:none}
.oc-stepper li.is-current a{background:var(--oc-tint);color:var(--oc-ink)}
.oc-stepper .oc-dot{flex:none;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:.74rem;
  font-weight:700;border:1.5px solid #D9C5C9;color:var(--oc-muted);background:#fff}
.oc-stepper li.is-current .oc-dot{border-color:var(--oc-red);color:var(--oc-red)}
.oc-stepper li.is-done .oc-dot{background:var(--oc-ok);border-color:var(--oc-ok);color:#fff}
.oc-stepper li.is-error .oc-dot{background:var(--oc-red);border-color:var(--oc-red);color:#fff}
.oc-stepper svg{width:12px;height:12px}
.oc-stepper .oc-label{min-width:0;font-size:.88rem;font-weight:600;line-height:1.25}
.oc-stepper small{display:block;font-weight:450;font-size:.76rem;color:var(--oc-muted);margin-top:1px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
[id="charger-le-mrr"],[id="controler-les-donnees"],[id="parametrer"],[id="generer-et-exporter"]{scroll-margin-top:9rem}

/* Module en préparation */
.st-key-soon{background:#fff;border:1px solid var(--oc-line);border-radius:14px;padding:22px 24px;max-width:760px}
.oc-cutoff-grid-title{background:#F5230D;color:#fff;font-weight:700;padding:9px 12px;border-radius:8px 8px 0 0;margin-top:8px;letter-spacing:.01em}
.oc-cutoff-total{display:flex;gap:28px;align-items:center;background:#fff;border:1px solid var(--oc-line);border-top:0;padding:11px 14px;margin-bottom:14px;color:var(--oc-ink);font-variant-numeric:tabular-nums}
.oc-cutoff-total b{color:var(--oc-red-dark);margin-right:auto}

@media (max-width:640px){
  [data-testid="stLayoutWrapper"]:has(> .st-key-stepper){top:3.5rem}
  .oc-stepper a{flex-direction:column;align-items:center;gap:4px;padding:6px 4px;text-align:center}
  .oc-stepper .oc-label{font-size:.72rem}
  .oc-stepper small{display:none}
  [data-testid="stMainBlockContainer"]{padding-top:3.5rem}
  .st-key-kpis [data-testid="stMetricValue"]{font-size:1.05rem!important}
  .st-key-kpis [data-testid="stMetricLabel"] p{font-size:.72rem}
  .st-key-hero{padding:18px 18px 20px;border-radius:14px}
  .st-key-hero h1{font-size:1.35rem!important}
  [data-testid="stMetricValue"]{font-size:1.2rem!important}
  div[data-testid="stMetric"]{padding:10px 12px}
}
</style>
"""

_ICONS = {
    "done": '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.3l2.2 2.2 4.8-5" fill="none" '
            'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    "error": '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.5v4.2M6 9.2v.1" fill="none" '
             'stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
}
_STATE_LABELS = {"done": "terminé", "current": "en cours", "error": "à corriger", "todo": "à venir"}


def apply():
    st.markdown(CSS, unsafe_allow_html=True)


def hero(title: str, text: str):
    """Bandeau noir d'en-tête ; le titre reste un vrai ``st.title``."""
    with st.container(key="hero"):
        st.markdown('<span class="oc-rule"></span>', unsafe_allow_html=True)
        st.title(title, anchor=False)
        st.markdown(f"<p>{escape(text)}</p>", unsafe_allow_html=True)


def stepper(items):
    """En-tête d'étapes horizontal : ``items`` = [(libellé, état, détail, ancre)].

    Chaque étape mène à sa section (ancre) et affiche son état : terminée, en cours,
    à corriger ou à venir.
    """
    rows = []
    for number, (label, state, detail, anchor) in enumerate(items, 1):
        mark = _ICONS.get(state, str(number))
        note = f"<small>{escape(detail)}</small>" if detail else ""
        current = ' aria-current="step"' if state == "current" else ""
        rows.append(f'<li class="is-{state}"><a href="#{anchor}"{current} '
                    f'aria-label="Étape {number} : {escape(label)}, {_STATE_LABELS[state]}">'
                    f'<span class="oc-dot">{mark}</span><span class="oc-label">{escape(label)}{note}</span></a></li>')
    return '<nav aria-label="Étapes de la base de facturation"><ol class="oc-stepper">' + "".join(rows) + "</ol></nav>"


def context_card(title, rows):
    items = "".join(f'<dt>{escape(label)}</dt><dd title="{escape(str(value))}">{escape(str(value))}</dd>'
                    for label, value in rows)
    return f'<div class="oc-context" role="status"><p>{escape(title)}</p><dl>{items}</dl></div>'


def upcoming_badges(urls):
    """Pastille « Bientôt » sur les modules annoncés de la navigation."""
    if not urls:
        return
    selectors = ",".join(f'[data-testid="stSidebarNavLink"][href$="/{url}"]' for url in urls)
    st.markdown(f"""<style>
    {selectors.replace(",", " span,") + " span"}{{color:var(--oc-muted)!important}}
    {selectors.replace(",", "::after,") + "::after"}{{content:"Bientôt";margin-left:auto;padding:1px 8px;border-radius:999px;
      background:#F4EDEE;color:var(--oc-muted);font-size:.68rem;font-weight:600;white-space:nowrap}}
    </style>""", unsafe_allow_html=True)


def file_summary(name: str, facts):
    parts = "".join(f"<span>{escape(str(fact))}</span>" for fact in facts)
    st.markdown(f'<div class="oc-file"><strong>{escape(name)}</strong>{parts}</div>', unsafe_allow_html=True)


def bullet_list(items):
    st.markdown('<ul class="oc-list">' + "".join(f"<li>{escape(i)}</li>" for i in items) + "</ul>",
                unsafe_allow_html=True)
