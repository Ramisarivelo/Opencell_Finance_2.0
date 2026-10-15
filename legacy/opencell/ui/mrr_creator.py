"""Création MRR : blocs Excel synchronisés dans chacun des trois scénarios."""
from hashlib import sha256

import pandas as pd
import streamlit as st

from opencell.billing.mrr_sections import (FIELDS, BLOCKS, new_scenario, add_line, amounts,
                                          calculated_blocks, build_sections_reader)
from opencell.billing.workflow import issue_table
from .mrr_form_controls import identity_columns, text_rule, business_name, project_code

RESULT_KEYS = ("forecast", "excel_bytes", "generation_fingerprint", "results_cache",
               "mrr_creator_reader", "mrr_creator_validated_digest", "mrr_section_errors")
LABELS = {"end_customer": "End customer", "project_code": "Project Code", "project_name": "Project Name",
          "revenue_subcategory": "Revenue sub-category", "deal_status": "Deal Status",
          "billing_mode": "Billing Mode", "annual_renewal_date": "Renouvellement annuel",
          "billing_start_date": "Début de facturation"}


def _changed():
    for key in RESULT_KEYS:
        st.session_state.pop(key, None)
    st.rerun()


def _grid(identity, values):
    view = identity.join(values)
    for column in FIELDS:
        if column in ("annual_renewal_date", "billing_start_date"):
            view[column] = pd.to_datetime(view[column])
        else:
            view[column] = view[column].astype("string")
    return view


def _editor(view, code, block, months, disabled):
    config = {c: st.column_config.TextColumn(label) for c, label in LABELS.items()}
    config.update(identity_columns('PS' if block == 'Professional Services' else 'SU', legacy=True))
    config['project_name'] = st.column_config.TextColumn('Project Name', validate=text_rule('name')[0])
    config["billing_mode"] = st.column_config.SelectboxColumn("Billing Mode", options=["Monthly", "Annual", "Semi-annual", "Quarterly"])
    for c in ("annual_renewal_date", "billing_start_date"):
        config[c] = st.column_config.DateColumn(LABELS[c], format="DD/MM/YYYY")
    for m in months:
        config[m] = st.column_config.NumberColumn(pd.Timestamp(m).strftime("%m/%Y"), format="%.2f", min_value=0)
    fingerprint = sha256(view.to_json(date_format="iso").encode()).hexdigest()[:16]
    edited = st.data_editor(view, key=f"mrr_sections_{code}_{block}_{fingerprint}",
                          hide_index=True, width="stretch", num_rows="fixed", column_config=config, disabled=disabled)
    # Refuser l'édition fautive avant toute mutation, sans toucher aux anciennes lignes.
    for idx in edited.index:
        for field in ('end_customer', 'project_code', 'project_name', 'revenue_subcategory'):
            if field not in edited or edited.loc[[idx], [field]].equals(view.loc[[idx], [field]]):
                continue
            value = edited.loc[idx, field]
            if pd.isna(value) or not str(value).strip():
                continue  # Une ligne en construction peut rester incomplète.
            try:
                if field == 'project_code':
                    project_code(value, 'PS' if block == 'Professional Services' else 'SU')
                else:
                    business_name(value, LABELS[field], digits=field != 'end_customer')
            except ValueError as exc:
                st.error(f'Saisie refusée : {exc}')
                return view
    return edited


def _add_button(state, code, block, services=False):
    if st.button(f"Ajouter une ligne — {block}", key=f"mrr_add_{code}_{block}"):
        add_line(state, services)
        _changed()


def render_mrr_creator():
    st.markdown("### Créer mon MRR")
    st.caption("Renseignez les identités dans Opening : elles sont reprises dans les cinq autres blocs. "
               "Les mois sont communs aux trois scénarios ; leurs contrats et montants restent indépendants. "
               "BC et MC sont obligatoires, WC facultatif.")
    if "mrr_sections" not in st.session_state:
        for key in RESULT_KEYS:
            st.session_state.pop(key, None)
        st.session_state["mrr_sections"] = {c: new_scenario() for c in ("BC", "MC", "WC")}
    states = st.session_state["mrr_sections"]
    months = st.session_state.setdefault("mrr_section_months", [])
    with st.form("mrr_add_month_form"):
        month = st.date_input("Mois à ajouter", format="DD/MM/YYYY")
        if st.form_submit_button("Ajouter la colonne mois"):
            selected = pd.Timestamp(month).replace(day=1).strftime("%Y-%m-01")
            if months and selected < months[0]:
                st.error("Ajoutez un mois à partir du premier mois existant pour conserver l’Opening initial.")
            else:
                st.session_state["mrr_section_months"] = list(pd.date_range(months[0] if months else selected,
                    max(selected, months[-1]) if months else selected, freq="MS").strftime("%Y-%m-01"))
                _changed()
    if not months:
        st.info("Ajoutez le premier mois pour commencer la saisie.")
        return None
    st.caption("Closing = Opening − Churn − Downsell + Upsell + New. Saisissez les mouvements en valeur absolue. "
               "À partir du deuxième mois, Opening reprend automatiquement le Closing précédent.")
    for code, tab in zip(("BC", "MC", "WC"), st.tabs(["BC — Base Case", "MC — Mid Case", "WC — Worst Case (facultatif)"])):
        with tab:
            state = states[code]
            for block in BLOCKS:
                with st.expander(block, expanded=block == "Opening"):
                    if block != "Closing":
                        _add_button(state, code, block)
                    if block not in ("Opening", "Closing"):
                        st.caption("L’identité se modifie dans Opening. Ajouter une ligne crée le même contrat dans les six blocs.")
                    values = calculated_blocks(state, months)[block]
                    view = _grid(state["contracts"], values)
                    disabled = True if block == "Closing" else list(FIELDS) if block != "Opening" else months[1:]
                    edited = _editor(view, code, block, months, disabled)
                    if not edited.equals(view):
                        if block == "Opening":
                            state["contracts"] = edited[list(FIELDS)].copy()
                        state["amounts"][block] = edited[months].copy()
                        _changed()
                    if block == "Opening" and len(state["contracts"]):
                        uid = st.selectbox("Contrat à retirer des six blocs", list(state["contracts"].index),
                            format_func=lambda k, frame=state["contracts"].copy(): f"{frame.loc[k, 'end_customer']} / {frame.loc[k, 'project_code']}", key=f"mrr_remove_choice_{code}")
                        if st.button("Retirer le contrat", key=f"mrr_remove_{code}"):
                            state["contracts"] = state["contracts"].drop(index=uid)
                            _changed()
            with st.expander("Professional Services — revenus non récurrents", expanded=False):
                st.caption("Saisie indépendante : ces prestations ne sont pas incluses dans Closing MRR. "
                           "Ne ressaisissez pas leurs montants dans les synthèses.")
                _add_button(state, code, "Professional Services", services=True)
                view = _grid(state["services"], amounts(state, "Professional Services", months))
                edited = _editor(view, code, "Professional Services", months, False)
                if not edited.equals(view):
                    state["services"] = edited[list(FIELDS)].copy()
                    state["amounts"]["Professional Services"] = edited[months].copy()
                    _changed()
                if len(state["services"]):
                    uid = st.selectbox("Prestation à retirer", list(state["services"].index),
                        format_func=lambda k, frame=state["services"].copy(): f"{frame.loc[k, 'end_customer']} / {frame.loc[k, 'project_code']}", key=f"mrr_remove_service_choice_{code}")
                    if st.button("Retirer la prestation", key=f"mrr_remove_service_{code}"):
                        state["services"] = state["services"].drop(index=uid)
                        _changed()
            with st.expander("Revenue — synthèses calculées", expanded=False):
                closing = calculated_blocks(state, months)["Closing"]
                service = amounts(state, "Professional Services", months)
                st.dataframe(pd.DataFrame({"Licensing / Closing": closing.sum(), "Professional Services": service.sum(),
                                           "Total": closing.sum() + service.sum()}).T, width="stretch")
                parts = []
                for key, values in (("contracts", closing), ("services", service)):
                    if len(state[key]):
                        parts.append(state[key][["end_customer", "revenue_subcategory"]].join(values))
                combined = pd.concat(parts) if parts else pd.DataFrame()
                if len(combined):
                    st.caption("Revenue by customer")
                    st.dataframe(combined.groupby("end_customer", dropna=False)[months].sum(), width="stretch")
                    st.caption("Revenue by sub-category")
                    st.dataframe(combined.groupby("revenue_subcategory", dropna=False)[months].sum(), width="stretch")
    if st.button("Valider mon MRR", key="validate_created_mrr", type="primary"):
        reader = build_sections_reader(states, months)
        st.session_state["mrr_section_errors"] = reader["errors"]
        if not reader["errors"]:
            st.session_state["mrr_creator_reader"] = reader
            st.session_state["mrr_creator_validated_digest"] = reader["metadata"]["source_sha256"]
        else:
            st.session_state.pop("mrr_creator_reader", None)
    errors = st.session_state.get("mrr_section_errors", [])
    if errors:
        st.error("Corrigez les lignes signalées avant génération.")
        st.dataframe(issue_table(errors), hide_index=True, width="stretch")
    return st.session_state.get("mrr_creator_reader")
