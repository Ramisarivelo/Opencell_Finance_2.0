"""Interface de la grille MRR Input 3.0."""
from __future__ import annotations

from pathlib import Path
from hashlib import sha256
from io import BytesIO
import json
from dataclasses import asdict
import pandas as pd
import streamlit as st

from ..billing.mrr_input import (CalculationIssue, MRRInputRow, SQLiteMRRRepository,
                                 ImportResult, calculate_mrr, import_workbook, normalize_period)
from ..billing.mrr_input.export_excel import export_controls, export_csv, export_workbook
from ..billing.mrr_input.billing_adapter import build_billing_reader
from ..billing.mrr_input.summary import build_summary
from ..billing.mrr_input.movements import movement_report
from ..billing.mrr_input.movement_operations import (
    MovementOperation, MovementOperationError, simulate_movement)
from ..billing.mrr_input.impact import annual_impact
from ..billing.mrr_input.comparison import compare_mrr, comparison_scope, METRICS
from ..billing.scenarios import scenario_for
from . import professional_services
from . import theme
from .mrr_form_controls import project_code, multi, single, business_name, validate_identity, live_text, identity_columns, text_rule, field_errors
from .modules import BY_KEY

MODULE = BY_KEY["mrr_manager"]
INPUT_COLUMNS = ["Client", "Projet (code)", "Produit", "Fréquence", "Mois", "MRR (€)"]
CALCULATED_COLUMNS = ["MRR précédent", "Carry-over", "New", "Upsell", "Downsell", "Churn"]
CONTROL_COLUMNS = ["Écart pont", "Écart identité", "Doublon", "Statut"]
GRID_COLUMNS = INPUT_COLUMNS + CALCULATED_COLUMNS + CONTROL_COLUMNS + ["TVA (%)"]
MRR_SCENARIOS = ("BC", "SF")
MRR_SCENARIO_LABELS = {"BC": "Board - Forecast (BC)", "SF": "Sales - Funnel (SF)"}


def _canonical_scenario(value) -> str:
    """Codes visibles du module MRR ; MC reste accepté comme ancien alias."""
    code = scenario_for(value) or str(value or "").strip().upper()
    return "SF" if code == "MC" else code


def _database_path() -> Path:
    return Path.home() / "AppData" / "Local" / "Opencell" / "mrr_input.sqlite3"


def _input_rows(frame: pd.DataFrame, scenario: str) -> list[MRRInputRow]:
    return [MRRInputRow(scenario=scenario, client=record["Client"],
                        project_code=record["Projet (code)"], product=record["Produit"],
                        frequency=record["Fréquence"], period=record["Mois"],
                        mrr=record["MRR (€)"], vat_percent=record.get("TVA (%)"))
            for _, record in frame.iterrows()]


def _grid(rows: list[MRRInputRow], calculated) -> pd.DataFrame:
    calculated_by_key = {row.key: row for row in calculated}
    records = []
    for row in rows:
        try:
            normalized = row.normalized()
            key = (normalized.scenario, normalized.client, normalized.project_code,
                   normalized.product, normalized.period)
        except (TypeError, ValueError):
            key = None
        result = calculated_by_key.get(key)
        records.append({
            "_row_id": "|".join(str(v) for v in key) if key else f"invalid-{len(records)}",
            "Client": row.client, "Projet (code)": row.project_code,
            "Produit": row.product, "Fréquence": row.frequency,
            "Mois": row.period, "MRR (€)": row.mrr, "TVA (%)": row.vat_percent,
            "MRR précédent": result.previous_mrr if result else None,
            "Carry-over": result.carry_over if result else None,
            "New": result.new_mrr if result else None,
            "Upsell": result.upsell if result else None,
            "Downsell": result.downsell if result else None,
            "Churn": result.churn if result else None,
            "Écart pont": result.bridge_gap if result else None,
            "Écart identité": result.identity_gap if result else None,
            "Doublon": "" if result else "À contrôler",
            "Statut": "OK" if result and result.bridge_gap == 0 and result.identity_gap == 0 else "À contrôler",
        })
    return pd.DataFrame(records, columns=["_row_id"] + GRID_COLUMNS)


def _rows_from_grids(grids: dict[str, pd.DataFrame]) -> list[MRRInputRow]:
    rows = []
    for scenario, frame in grids.items():
        rows.extend(_input_rows(frame, scenario))
    return rows


def _draft_options() -> list[dict]:
    """Liste les dernières versions DRAFT disponibles dans SQLite."""
    with SQLiteMRRRepository(_database_path()) as repository:
        options = []
        for mrr in repository.list_mrrs():
            versions = [version for version in repository.list_versions(mrr["id"])
                        if version["status"] == "DRAFT"]
            if not versions:
                continue
            version = versions[-1]
            options.append({"mrr": mrr, "version": version})
        return options


def _impact_version_options() -> list[dict]:
    """Toutes les versions disponibles pour servir de référence d'impact."""
    with SQLiteMRRRepository(_database_path()) as repository:
        options = []
        for mrr in repository.list_mrrs():
            for version in repository.list_versions(mrr["id"]):
                options.append({"mrr": mrr, "version": version})
        return options


def _load_draft(option: dict) -> tuple[ImportResult, dict[str, pd.DataFrame]]:
    """Reconstitue une grille Input 3.0 depuis une version SQLite sans fichier intermédiaire."""
    mrr, version = option["mrr"], option["version"]
    with SQLiteMRRRepository(_database_path()) as repository:
        stored = repository.read_rows(version["id"])
    rows = []
    for item in stored:
        row = MRRInputRow(scenario=_canonical_scenario(item["scenario"]),
                          client=item["client"], project_code=item["project_code"],
                          product=item["product"], frequency=item["frequency"],
                          period=item["period"], mrr=item["mrr"], opening_mrr=item.get("opening_mrr"), vat_percent=item.get("vat_percent"))
        # SQLite stocke les dates et montants en texte ; la grille Streamlit
        # exige les types normalisés utilisés par l'import Excel.
        try:
            row = row.normalized()
        except (TypeError, ValueError):
            pass
        rows.append(row)
    calculated = []
    grids = {}
    issues = []
    for scenario in MRR_SCENARIOS:
        selected = [row for row in rows if row.scenario == scenario]
        result = calculate_mrr(selected)
        calculated.extend(result.rows)
        issues.extend(result.issues)
        grids[scenario] = _grid(selected, result.rows)
    imported = ImportResult(f"SQLite — {mrr['name']} / version {version['version_no']}",
                            f"sqlite:{version['id']}")
    imported.input_rows = rows
    imported.calculated_rows = calculated
    imported.issues = issues
    imported.scenario_counts = {scenario: sum(1 for row in rows if row.scenario == scenario)
                                for scenario in MRR_SCENARIOS}
    return imported, grids


def _canonicalize_imported(imported: ImportResult) -> ImportResult:
    """Expose SF dans l'UI tout en acceptant les imports historiques codés MC."""
    rows = [MRRInputRow(scenario=_canonical_scenario(row.scenario), client=row.client,
                        project_code=row.project_code, product=row.product, frequency=row.frequency,
                        period=row.period, mrr=row.mrr, opening_mrr=row.opening_mrr, vat_percent=row.vat_percent)
            for row in imported.input_rows]
    imported.input_rows = rows
    calculated = []
    issues = [issue for issue in imported.issues if getattr(issue, "code", "") not in {"EMPTY_MRR"}]
    for scenario in MRR_SCENARIOS:
        result = calculate_mrr([row for row in rows if row.scenario == scenario])
        calculated.extend(result.rows)
        issues.extend(result.issues)
    imported.calculated_rows = calculated
    imported.issues = issues
    imported.scenario_counts = {scenario: sum(1 for row in rows if row.scenario == scenario)
                                for scenario in MRR_SCENARIOS}
    return imported


def _grids_from_rows(rows: list[MRRInputRow]) -> tuple[dict[str, pd.DataFrame], list]:
    grids, calculated_rows = {}, []
    for scenario in MRR_SCENARIOS:
        selected = [row for row in rows if row.scenario == scenario]
        result = calculate_mrr(selected)
        grids[scenario] = _grid(selected, result.rows)
        calculated_rows.extend(result.rows)
    return grids, calculated_rows


def _import_comparison(current: list[MRRInputRow], incoming: list[MRRInputRow]) -> tuple[pd.DataFrame, dict]:
    def normalized(rows):
        result = {}
        for row in rows:
            try:
                item = row.normalized()
                key = (item.scenario, item.client, item.project_code, item.product, item.frequency, item.period)
                result[key] = item
            except (TypeError, ValueError):
                continue
        return result
    old, new = normalized(current), normalized(incoming)
    records = []
    for key in sorted(set(old) | set(new), key=str):
        before, after = old.get(key), new.get(key)
        if before is None:
            status = "Ajoutée"
        elif after is None:
            status = "Absente du fichier entrant — conservée"
        elif before.mrr != after.mrr or before.vat_percent != after.vat_percent:
            status = "Modifiée"
        else:
            status = "Inchangée"
        records.append({"Statut": status, "Scénario": key[0], "Client": key[1],
                        "Projet (code)": key[2], "Produit": key[3], "Fréquence": key[4],
                        "Mois": key[5], "MRR avant": before.mrr if before else None,
                        "MRR entrant": after.mrr if after else None,
                        "TVA avant (%)": before.vat_percent if before else None,
                        "TVA entrante (%)": after.vat_percent if after else None})
    conflict_groups = {}
    for row in current + incoming:
        try:
            item = row.normalized()
            conflict_key = (item.scenario, item.project_code, item.product, item.period)
            conflict_groups.setdefault(conflict_key, set()).add((item.client, item.frequency))
        except (TypeError, ValueError):
            continue
    conflicts = [{"Scénario": key[0], "Projet (code)": key[1], "Produit": key[2], "Mois": key[3],
                 "Identités": "; ".join(f"{client} / {frequency}" for client, frequency in values)}
                for key, values in conflict_groups.items() if len(values) > 1]
    return pd.DataFrame(records), {"conflicts": pd.DataFrame(conflicts),
                                   "current": old, "incoming": new}


def _merge_import(current: list[MRRInputRow], incoming: list[MRRInputRow]) -> list[MRRInputRow]:
    """Overlay entrant : les lignes absentes du fichier sont conservées."""
    merged = {}
    for row in current:
        item = row.normalized()
        merged[(item.scenario, item.client, item.project_code, item.product, item.frequency, item.period)] = item
    for row in incoming:
        item = row.normalized()
        merged[(item.scenario, item.client, item.project_code, item.product, item.frequency, item.period)] = item
    return list(merged.values())


def _render_pending_import(grids: dict[str, pd.DataFrame]):
    pending = st.session_state.get("mrr_input_pending_import")
    if not pending:
        return
    comparison = pending["comparison"]
    st.warning("Un fichier déjà traité est prêt à être repris. Aucune ligne ne sera fusionnée avant confirmation.",
               icon=":material/compare_arrows:")
    choice = st.radio("Mode de reprise", ["Créer un nouveau MRR", "Créer une nouvelle version du MRR courant"],
                      key="mrr_import_reuse_mode", horizontal=True)
    status = comparison[comparison["Statut"] != "Inchangée"] if not comparison.empty else comparison
    st.dataframe(status, hide_index=True, width="stretch")
    conflicts = pending["details"]["conflicts"]
    if not conflicts.empty:
        st.error("Des conflits d'identité doivent être examinés avant la fusion.", icon=":material/error:")
        st.dataframe(conflicts, hide_index=True, width="stretch")
    counts = comparison["Statut"].value_counts().to_dict() if not comparison.empty else {}
    st.caption(" · ".join(f"{key}: {value}" for key, value in counts.items()) or "Aucune ligne comparable")
    confirm, cancel = st.columns(2)
    blocked = bool(pending["result"].blocking_issues) or not conflicts.empty
    if confirm.button("Confirmer la reprise", type="primary", disabled=blocked, key="mrr_import_confirm"):
        imported = pending["result"]
        incoming_rows = imported.input_rows
        if choice == "Créer une nouvelle version du MRR courant":
            rows = _merge_import(_rows_from_grids(grids), incoming_rows)
        else:
            rows = incoming_rows
            st.session_state.pop("mrr_input_mrr_id", None)
            st.session_state.pop("mrr_input_version_id", None)
            st.session_state.mrr_input_archived = False
        rebuilt_grids = {}
        rebuilt_issues = []
        for scenario in MRR_SCENARIOS:
            scenario_rows = [row for row in rows if row.scenario == scenario]
            _, recalculated, rebuilt = _recalculate(scenario, pd.DataFrame([{
                "Client": row.client, "Projet (code)": row.project_code, "Produit": row.product,
                "Fréquence": row.frequency, "Mois": row.period, "MRR (€)": row.mrr, "TVA (%)": row.vat_percent
            } for row in scenario_rows], columns=INPUT_COLUMNS + ["TVA (%)"]))
            rebuilt_grids[scenario] = rebuilt
            rebuilt_issues.extend(recalculated.issues)
        imported.input_rows = rows
        imported.issues.extend(rebuilt_issues)
        imported.calculated_rows = [row for scenario in MRR_SCENARIOS
                                    for row in calculate_mrr([r for r in rows if r.scenario == scenario]).rows]
        st.session_state.mrr_input_result = imported
        st.session_state.mrr_input_grids = rebuilt_grids
        st.session_state.mrr_input_digest = pending["digest"]
        professional_services.load_mrr_services(imported)
        st.session_state.pop("mrr_input_pending_import", None)
        st.session_state.mrr_input_edit_issues = {}
        st.rerun()
    if cancel.button("Annuler la reprise", key="mrr_import_cancel"):
        st.session_state.pop("mrr_input_pending_import", None)
        st.rerun()


def _render_persistent_history(grids: dict[str, pd.DataFrame], *, embedded: bool = False) -> None:
    """Affiche toutes les versions MRR enregistrées et leur contenu."""
    with st.container() if embedded else st.expander("Historique", expanded=False):
        if st.session_state.pop("mrr_history_deleted_notice", False):
            st.success("Brouillon supprimé de l’historique. La grille de travail est conservée.")
        try:
            with SQLiteMRRRepository(_database_path()) as repository:
                mrrs = repository.list_mrrs()
                if not mrrs:
                    st.info("Aucun brouillon MRR enregistré.")
                    return
                mrr_labels = [f"{item['name']} — {item['status']} — {item['created_at']}" for item in mrrs]
                selected_mrr = st.selectbox("Brouillon", mrr_labels, key="mrr_history_mrr")
                mrr = mrrs[mrr_labels.index(selected_mrr)]
                versions = repository.list_versions(mrr["id"])
                if not versions:
                    st.info("Ce brouillon ne contient aucune version.")
                    return
                version_labels = [f"Version {item['version_no']} — {item['status']} — {item['created_at']}"
                                  for item in versions]
                selected_version = st.selectbox("Version à afficher", version_labels,
                                                index=len(version_labels) - 1,
                                                key="mrr_history_version")
                version = versions[version_labels.index(selected_version)]
                if version["status"] == "DRAFT":
                    st.caption("Supprimer retire uniquement cette version de l’historique et des brouillons à charger.")
                    if st.button("Supprimer ce brouillon de l’historique",
                                 key=f"mrr_history_delete_{version['id']}", icon=":material/delete:"):
                        repository.delete_draft(version["id"], expected_revision=version["revision"])
                        if st.session_state.get("mrr_input_version_id") == version["id"]:
                            st.session_state.pop("mrr_input_version_id", None)
                        st.session_state["mrr_history_deleted_notice"] = True
                        st.rerun()
                stored = repository.read_rows(version["id"])
                history_frame = pd.DataFrame([{
                    "Scénario": "SF" if _canonical_scenario(row["scenario"]) == "SF" else "BC",
                    "Client": row["client"], "Projet (code)": row["project_code"],
                    "Produit": row["product"], "Fréquence": row["frequency"],
                    "Mois": row["period"], "MRR (€)": row["mrr"]
                } for row in stored])
                st.caption(f"{len(history_frame)} ligne(s) dans {mrr['name']} — version {version['version_no']}.")
                st.dataframe(history_frame, hide_index=True, width="stretch")
                historical_import, historical_grids = _load_draft({"mrr": mrr, "version": version})
                st.caption("Synthèse de la version historique sélectionnée ; la grille courante reste inchangée jusqu'au chargement.")
                _render_summary(historical_grids, historical_import, embedded=True,
                                key_prefix=f"history_{version['id']}")
                if st.button("Charger cette version dans la grille", type="primary",
                             key="mrr_history_load_version", icon=":material/file_open:"):
                    imported, rebuilt_grids = _load_draft({"mrr": mrr, "version": version})
                    st.session_state.mrr_input_result = imported
                    st.session_state.mrr_input_grids = rebuilt_grids
                    st.session_state.mrr_input_digest = imported.source_hash
                    st.session_state.mrr_input_mrr_id = mrr["id"]
                    st.session_state.mrr_input_version_id = version["id"]
                    st.session_state.mrr_input_archived = version["status"] != "DRAFT"
                    st.session_state.mrr_input_edit_issues = {}
                    st.rerun()
        except Exception as exc:
            st.error(f"Lecture de l'historique impossible : {exc}", icon=":material/error:")


def _render_summary(grids: dict[str, pd.DataFrame], imported, *, embedded: bool = False,
                    key_prefix: str = "current") -> None:
    """Affiche les totaux globaux indépendamment des filtres de la grille."""
    rows = _rows_from_grids(grids)
    calculated, issues = [], []
    for scenario in MRR_SCENARIOS:
        result = calculate_mrr([row for row in rows if row.scenario == scenario])
        calculated.extend(result.rows)
        issues.extend(result.issues)
    summary = build_summary(rows, calculated, summary_ref_errors=imported.summary_ref_errors,
                            calculation_issues=issues)
    container = st.container() if embedded else st.expander("Summary et contrôles consolidés", expanded=True)
    with container:
        if embedded:
            st.markdown("**Summary et contrôles consolidés**")
        st.caption("Ces totaux utilisent toutes les lignes de la version affichée ; les filtres de la grille ne les modifient pas.")
        monthly_tab, totals_tab, recap_tab, controls_tab = st.tabs([
            "Stocks / flux mensuels", "Totaux par scénario", "Récapitulatif", "Contrôles"])
        with monthly_tab:
            st.dataframe(summary.monthly.drop(columns=["Écart pont", "Écart identité", "Observations"],
                                            errors="ignore"), hide_index=True, width="stretch")
            st.caption("MRR stock = valeur de fin de mois ; New, Upsell, Downsell et Churn = flux cumulables.")
            _render_summary_details(rows, key_prefix=f"{key_prefix}_monthly", monthly=True)
        with totals_tab:
            st.dataframe(summary.scenario_totals, hide_index=True, width="stretch")
            _render_summary_details(rows, key_prefix=f"{key_prefix}_totals", monthly=False)
        with recap_tab:
            st.caption("Une ligne par identité et scénario ; les montants sont recalculés depuis la grille courante.")
            st.dataframe(summary.recap, hide_index=True, width="stretch")
        with controls_tab:
            st.dataframe(summary.controls, hide_index=True, width="stretch")
            if summary.unavailable:
                st.markdown("**Informations indisponibles**")
                st.dataframe(pd.DataFrame({"Poste": summary.unavailable}), hide_index=True, width="stretch")
        if key_prefix == 'current':
            professional_services.render_consolidation(rows)


def _summary_movement_detail(report, scenario, movement, period=None):
    """Le détail conserve exactement le scénario et le mois du total choisi."""
    selected = report.loc[(report["Scénario"] == scenario) & (report["Mouvement"] == movement)]
    if period is not None:
        selected = selected.loc[selected["Mois"] == period]
    return selected.copy()


def _render_summary_details(rows, *, key_prefix: str, monthly: bool) -> None:
    report, issues = movement_report(rows)
    if issues:
        st.info("Détail des mouvements indisponible tant que les anomalies MRR subsistent.")
        return
    if report.empty:
        st.caption("Aucun mouvement non nul à détailler.")
        return
    columns = st.columns(2)
    scenario = columns[0].selectbox("Scénario à détailler", sorted(report["Scénario"].unique()),
                                     key=f"{key_prefix}_scenario")
    period = None
    if monthly:
        periods = sorted(report.loc[report["Scénario"] == scenario, "Mois"].unique())
        period = columns[1].selectbox("Mois à détailler", periods, key=f"{key_prefix}_period",
                                      format_func=lambda value: value.strftime("%m/%Y"))
    for column, movement in zip(st.columns(4), ("New", "Upsell", "Downsell", "Churn")):
        detail = _summary_movement_detail(report, scenario, movement, period)
        total = detail["Montant (€)"].sum()
        with column:
            with st.popover(f"+ {movement} : {total:,.2f} €"):
                st.caption(f"{scenario} · {period:%m/%Y}" if period else f"{scenario} · Tous les mois affichés")
                if detail.empty:
                    st.info("Aucun mouvement pour cette sélection.")
                else:
                    clients = detail.groupby("Client", as_index=False)["Montant (€)"].sum()
                    st.dataframe(clients, hide_index=True, width="stretch")
                    st.dataframe(detail, hide_index=True, width="stretch")


def _render_history_summary(grids, imported) -> None:
    with st.expander("Historique et Summary", expanded=True):
        current, historical = st.tabs(["Version courante — Summary", "Historique des brouillons"])
        with current:
            _render_summary(grids, imported, embedded=True)
        with historical:
            _render_persistent_history(grids, embedded=True)


def _render_movements(grids: dict[str, pd.DataFrame], *, embedded=False) -> None:
    with st.container() if embedded else st.expander("Clients par mouvement MRR", expanded=False):
        st.caption("Version courante confirmée · consultation uniquement. New = début ou reprise "
                   "d'une série projet/produit, pas nécessairement un nouveau client. "
                   "Downsell et Churn sont négatifs. Un mouvement est affiché au mois où il survient.")
        report, issues = movement_report(_rows_from_grids(grids))
        if issues:
            st.warning("Corrigez les anomalies avant de consulter les mouvements calculés.")
            st.dataframe(_issue_frame(issues), hide_index=True, width="stretch")
            return
        if report.empty:
            st.info("Aucun mouvement non nul dans les données courantes.")
            return
        view = report.copy()
        filters = st.columns(3)
        for index, field in enumerate(("Client", "Projet (code)", "Produit", "Scénario", "Mouvement", "Année", "Mois")):
            choices = sorted(view[field].unique())
            selected = multi(filters[index % 3],
                field, choices, key=f"mrr_movements_filter_{field}", placeholder="Tous",
                format_func=(lambda value: value.strftime("%m/%Y")) if field == "Mois" else str)
            if selected:
                view = view.loc[view[field].isin(selected)]
        if view.empty:
            st.info("Aucun mouvement ne correspond aux filtres.")
            return
        st.caption(f"{len(view)} mouvement(s) · {view['Client'].nunique()} client(s). "
                   "Les filtres ne modifient pas le MRR enregistré.")
        display = view.copy()
        for column in ("Montant (€)", "MRR précédent (€)", "MRR après (€)"):
            display[column] = display[column].astype(float)
        st.dataframe(display, hide_index=True, width="stretch", column_config={
            "Mois": st.column_config.DateColumn("Mois", format="MM/YYYY"),
            **{c: st.column_config.NumberColumn(c, format="%.2f")
               for c in ("Montant (€)", "MRR précédent (€)", "MRR après (€)")}})
        totals = view.groupby(["Scénario", "Mouvement"], as_index=False)["Montant (€)"].sum()
        st.markdown("**Totaux des mouvements affichés par scénario**")
        st.dataframe(totals, hide_index=True, width="stretch")
        st.caption("Ces montants sont des variations de MRR mensuel, pas un chiffre d'affaires annuel.")


def _movement_change_frame(simulation) -> pd.DataFrame:
    records = []
    for change in simulation.changes:
        before, after = change.before, change.after
        records.append({
            "Mois": change.period,
            "MRR avant (€)": before.mrr, "MRR après (€)": after.mrr,
            "New avant": before.new_mrr, "New après": after.new_mrr,
            "Upsell avant": before.upsell, "Upsell après": after.upsell,
            "Downsell avant": before.downsell, "Downsell après": after.downsell,
            "Churn avant": before.churn, "Churn après": after.churn,
        })
    return pd.DataFrame(records)


def _render_comparison(before, after, *, key_prefix):
    summary, detail, issues = compare_mrr(before, after)
    st.markdown("**Aperçus avant confirmation**")
    if issues:
        st.warning("Comparaison chiffrée indisponible : corrigez les données incomplètes ou invalides. Les montants vides ne valent pas zéro.")
        st.dataframe(_issue_frame(issues), hide_index=True, width="stretch")
        return
    if summary.empty:
        st.info("Aucune différence avec la version précédente.")
        return
    st.caption("Précédent = avant l'opération ; proposé = après simulation, non enregistré. "
               "Totaux des lignes affectées uniquement, y compris les mois recalculés hors période. "
               "Le MRR est un stock mensuel, pas un total annuel.")
    left, right = st.columns(2)
    scenario = left.selectbox("Scénario de l'aperçu", sorted(summary["Scénario"].unique()),
                              key=f"{key_prefix}_scenario")
    periods = sorted(summary.loc[summary["Scénario"] == scenario, "Mois"].unique())
    period = right.selectbox("Mois de l'aperçu", periods, key=f"{key_prefix}_period",
                             format_func=lambda value: value.strftime("%m/%Y"))
    general, detailed = st.tabs(["Aperçu général — précédent / proposé", "Aperçu détaillé"])
    with general:
        view = comparison_scope(summary, scenario, period)
        st.dataframe(view, hide_index=True, width="stretch")
        for column, metric in zip(st.columns(len(METRICS)), METRICS):
            with column:
                with st.popover(f"+ {metric}"):
                    st.caption(f"{scenario} · {period:%m/%Y} · {metric}")
                    st.dataframe(comparison_scope(detail, scenario, period, metric),
                                 hide_index=True, width="stretch")
    with detailed:
        view = comparison_scope(detail, scenario, period)
        st.caption("Même scénario et même mois que l'aperçu général. Les filtres ci-dessous ne changent pas la proposition à confirmer.")
        for column, field in zip(st.columns(3), ("Client", "Projet (code)", "Indicateur")):
            choices = sorted(view[field].unique())
            key = f"{key_prefix}_filter_{field}"
            if key in st.session_state:
                st.session_state[key] = [v for v in st.session_state[key] if v in choices]
            selected = column.multiselect(field, choices, key=key, placeholder="Tous")
            if selected:
                view = view.loc[view[field].isin(selected)]
        st.dataframe(view, hide_index=True, width="stretch")


def _render_movement_editor(grids: dict[str, pd.DataFrame], *, embedded=False, action_label=None) -> None:
    """Interface de la tâche 3 : simulation puis confirmation d'une opération."""
    with st.container() if embedded else st.expander("Modifier un mouvement MRR", expanded=False):
        if st.session_state.get("mrr_input_archived"):
            st.info("Cette version est archivée. Chargez ou créez une version brouillon avant de modifier un mouvement.",
                    icon=":material/archive:")
            return
        rows = _rows_from_grids(grids)
        if not rows:
            st.info("Chargez un MRR avant de modifier un mouvement.")
            return
        pending = st.session_state.get("mrr_input_pending_movement")
        if pending is not None:
            simulation = pending["simulation"]
            operation = simulation.operation
            st.warning("Modification en attente : vérifiez l'aperçu avant de confirmer.", icon=":material/preview:")
            st.caption(f"{operation.action} · {operation.movement} · {operation.scope} · "
                       f"{operation.client} / {operation.project_code} / {operation.product} · "
                       f"{operation.period:%m/%Y}")
            for note in simulation.notes:
                st.info(note, icon=":material/info:")
            _render_comparison(simulation.before_rows, simulation.after_rows, key_prefix="movement_comparison")
            confirm, cancel = st.columns(2)
            if confirm.button("Confirmer et enregistrer une nouvelle version", type="primary",
                              key="mrr_movement_confirm"):
                try:
                    rebuilt_grids, calculated_rows = _grids_from_rows(list(simulation.after_rows))
                    version_id = _save_current_draft("MRR Input 3.0", rebuilt_grids)
                except Exception as exc:
                    st.error(f"La nouvelle version n'a pas été enregistrée : {exc}", icon=":material/error:")
                else:
                    st.session_state.mrr_input_grids = rebuilt_grids
                    st.session_state.mrr_input_version_id = version_id
                    st.session_state.mrr_input_digest = f"sqlite:{version_id}"
                    st.session_state.mrr_input_billing_reader = None
                    st.session_state.mrr_input_billing_hash = None
                    result = st.session_state.get("mrr_input_result")
                    if result is not None:
                        result.input_rows = list(simulation.after_rows)
                        result.calculated_rows = calculated_rows
                        result.issues = []
                        result.source_name = f"SQLite — mouvement {version_id}"
                        result.source_hash = f"sqlite:{version_id}"
                        result.scenario_counts = {
                            code: sum(1 for row in simulation.after_rows if row.scenario == code)
                            for code in MRR_SCENARIOS}
                    history = st.session_state.setdefault("mrr_input_change_history", [])
                    history.append({"Horodatage": pd.Timestamp.utcnow().isoformat(),
                                    "Scénario": operation.scenario, "Type": "movement",
                                    "Description": f"{operation.action} {operation.movement} à {operation.period:%m/%Y}",
                                    "Portée": operation.scope, "Montant": str(operation.amount),
                                    "Version": version_id, "Statut": "Confirmée"})
                    st.session_state.pop("mrr_input_pending_movement", None)
                    st.session_state.mrr_input_editor_revision = st.session_state.get("mrr_input_editor_revision", 0) + 1
                    st.rerun()
            if cancel.button("Annuler la modification", key="mrr_movement_cancel"):
                st.session_state.pop("mrr_input_pending_movement", None)
                st.rerun()
            return

        report, issues = movement_report(rows)
        if issues:
            st.error("La modification est bloquée tant que les contrôles MRR échouent.", icon=":material/error:")
            st.dataframe(_issue_frame(issues), hide_index=True, width="stretch")
            return
        if action_label is None:
            action_label = st.radio("Opération", ["Ajouter", "Modifier", "Supprimer"], horizontal=True,
                                    key="mrr_movement_action")
        # « Supprimer » remet le mouvement sélectionné à zéro. Le moteur
        # conserve le code interne ``cancel`` pour rester compatible avec les
        # versions et les historiques déjà enregistrés.
        action = {"Ajouter": "add", "Modifier": "modify", "Supprimer": "cancel"}[action_label]
        scenario_col, identity_col = st.columns([1, 3])
        scenario = scenario_col.selectbox("Scénario", list(MRR_SCENARIOS), key="mrr_movement_scenario")
        scenario_rows = [row for row in rows if row.scenario == scenario]
        identities = sorted({(row.client, row.project_code, row.product) for row in scenario_rows})
        if not identities:
            st.info("Aucune série disponible dans ce scénario.")
            return
        client_filter = single(st, "Client du mouvement", sorted({i[0] for i in identities}), "mrr_movement_client")
        identities = [i for i in identities if i[0] == client_filter]
        project_filter = single(st, "Projet du mouvement", sorted({i[1] for i in identities}), "mrr_movement_project")
        identities = [i for i in identities if i[1] == project_filter]
        identity_labels = [" / ".join(identity) for identity in identities]
        identity_label = single(identity_col, "Client / projet / produit", identity_labels,
                                                key="mrr_movement_identity")
        identity = identities[identity_labels.index(identity_label)]
        series_rows = sorted([row for row in scenario_rows if (row.client, row.project_code, row.product) == identity],
                             key=lambda row: row.period)
        periods = [row.period for row in series_rows]
        period = st.selectbox("Début de période / mois d'effet", periods, key="mrr_movement_period",
                              format_func=lambda value: value.strftime("%m/%Y"))
        current_result = calculate_mrr(series_rows)
        current = next(row for row in current_result.rows if row.period == period)
        movement_attributes = {"New": "new_mrr", "Upsell": "upsell", "Downsell": "downsell", "Churn": "churn"}
        active = [name for name, attr in movement_attributes.items() if getattr(current, attr) != 0]
        if action != "add" and not active:
            st.info("Aucun mouvement non nul sur ce mois. Sélectionnez le mois du mouvement à modifier ou supprimer.")
            return
        if action == "add" and active:
            st.info("Un mouvement existe déjà sur ce mois. Utilisez « Modifier » ou « Supprimer ».")
            return
        # Toujours présenter les quatre mouvements. Pour Modifier/Supprimer,
        # le moteur refusera explicitement un type nul ; l'utilisateur peut
        # ainsi choisir New, Upsell, Downsell ou Churn sans que la liste soit
        # limitée au seul mouvement actif (souvent New).
        movement_options = list(movement_attributes)
        movement = st.selectbox("Mouvement", movement_options, key="mrr_movement_type")
        frequencies = ["Monthly", "Annual", "Semi-annual", "Quarterly"]
        context = (scenario, identity, period, movement, action,
                   st.session_state.get("mrr_input_editor_revision", 0))
        if st.session_state.get("mrr_movement_form_context") != context:
            st.session_state.mrr_movement_frequency = current.frequency
            st.session_state.mrr_movement_amount = float(getattr(current, movement_attributes[movement])) if action == "modify" else 0.0
            st.session_state.mrr_movement_form_context = context
        frequency = st.selectbox("Fréquence de facturation", frequencies,
                                 key="mrr_movement_frequency", disabled=action == "cancel")
        st.caption("La fréquence s'applique à toute la série client/projet/produit. Le montant est une variation de MRR mensuel, sans multiplication ni division par la fréquence.")
        scope_label = st.radio("Portée", ["Mois seulement", "Période", "Tous les mois suivants"],
                               horizontal=True, key="mrr_movement_scope")
        scope = {"Mois seulement": "month", "Période": "period", "Tous les mois suivants": "future"}[scope_label]
        end_period = None
        if scope == "period":
            end_period = st.selectbox("Fin de période", [value for value in periods if value >= period],
                                      key="mrr_movement_end_period", format_func=lambda value: value.strftime("%m/%Y"))
        else:
            st.caption(f"Fin de période : {(period if scope == 'month' else periods[-1]):%m/%Y}")
        current_amount = getattr(current, movement_attributes[movement])
        entered_amount = st.number_input("Nouveau montant signé du mouvement (€)",
                                         value=float(current_amount) if action == "modify" else 0.0,
                                         step=0.01, format="%.2f", disabled=action == "cancel",
                                         min_value=0.0 if movement in ("New", "Upsell") else None,
                                         max_value=0.0 if movement in ("Downsell", "Churn") else None,
                                         key="mrr_movement_amount")
        st.caption("New et Upsell sont positifs ; Downsell et Churn sont négatifs. « Supprimer » remet le mouvement à zéro.")
        if st.button("Préparer l'aperçu avant/après", type="primary", key="mrr_movement_preview"):
            operation = MovementOperation(scenario=scenario, client=identity[0], project_code=identity[1],
                                          product=identity[2], period=period, action=action, movement=movement,
                                          scope=scope, amount=0 if action == "cancel" else entered_amount,
                                          end_period=end_period, frequency=frequency)
            try:
                if action != "cancel": validate_identity(*identity, "SU")
                simulation = simulate_movement(rows, operation)
            except (MovementOperationError, ValueError) as exc:
                st.error(str(exc), icon=":material/error:")
            else:
                st.session_state.mrr_input_pending_movement = {"simulation": simulation}
                st.rerun()


def _impact_workbook(frame: pd.DataFrame, issues, *, reference_label: str,
                     current_version: str | None) -> bytes:
    """Export de l'impact et de ses hypothèses, sans dépendre du classeur source."""
    hypotheses = pd.DataFrame([
        {"Poste": "Référence", "Valeur": reference_label},
        {"Poste": "Version courante", "Valeur": current_version or "Version non enregistrée"},
        {"Poste": "Définition", "Valeur": "ARR = 12 × MRR de décembre"},
        {"Poste": "Variation mensuelle", "Valeur": "Somme des différences sur les mois observés"},
        {"Poste": "Limite", "Valeur": "Une année partielle ou sans décembre n'est pas extrapolée"},
    ])
    issue_frame = pd.DataFrame([{
        "Code": issue.get("code"), "Message": issue.get("message"),
        "Bloquante": issue.get("blocking", False), "Année": issue.get("year"),
    } for issue in issues])
    output = BytesIO()
    with pd.ExcelWriter(output, engine="openpyxl") as writer:
        frame.to_excel(writer, index=False, sheet_name="Impact annuel")
        hypotheses.to_excel(writer, index=False, sheet_name="Hypothèses")
        issue_frame.to_excel(writer, index=False, sheet_name="Contrôles")
    return output.getvalue()


def _render_annual_impact(grids: dict[str, pd.DataFrame]) -> None:
    """Tâche 5 : comparaison d'une version de référence avec la version courante."""
    with st.expander("Impact annuel", expanded=False):
        try:
            options = _impact_version_options()
        except Exception as exc:
            st.error(f"Les versions de référence ne peuvent pas être lues : {exc}", icon=":material/error:")
            return
        if not options:
            st.info("Enregistrez au moins un brouillon pour calculer un impact annuel.")
            return
        labels = [f"{item['mrr']['name']} — v{item['version']['version_no']} — "
                  f"{item['version']['status']} — {item['version']['created_at']}" for item in options]
        current_version = st.session_state.get("mrr_input_version_id")
        default_index = next((index for index, item in enumerate(options)
                              if item["version"]["id"] == current_version), max(len(options) - 1, 0))
        selected_label = st.selectbox("Version de référence", labels, index=default_index,
                                      key="mrr_impact_reference_version")
        selected = options[labels.index(selected_label)]
        try:
            reference, _ = _load_draft(selected)
            result = annual_impact(reference.input_rows, _rows_from_grids(grids))
        except Exception as exc:
            st.error(f"Calcul de l'impact impossible : {exc}", icon=":material/error:")
            return
        if result.issues:
            st.warning("Le résultat contient des contrôles ou des limites de couverture.", icon=":material/warning:")
            st.dataframe(pd.DataFrame([{
                "Code": issue.get("code"), "Message": issue.get("message"),
                "Bloquante": issue.get("blocking", False), "Année": issue.get("year"),
            } for issue in result.issues]), hide_index=True, width="stretch")
        if not result.valid:
            st.error("L'impact n'est pas exploitable tant qu'une anomalie bloquante subsiste.", icon=":material/error:")
            return
        if result.frame.empty:
            st.info("Aucune série commune ou nouvelle n'est disponible pour cette comparaison.")
            return
        view = result.frame.copy()
        filter_row = st.columns(4)
        for container, field in zip(filter_row, ("Scénario", "Année", "Client", "Projet (code)")):
            choices = sorted(view[field].dropna().unique())
            selected_values = multi(container, field, choices,
                                                    key=f"mrr_impact_filter_{field}",
                                                    placeholder="Tous")
            if selected_values:
                view = view.loc[view[field].isin(selected_values)]
        if view.empty:
            st.info("Aucune ligne ne correspond aux filtres.")
            return
        st.caption(f"{len(view)} ligne(s) d'impact · source : {selected_label}. "
                   "Les montants décrivent le MRR et l'ARR annualisé, pas le chiffre d'affaires facturé.")
        money_columns = [column for column in view.columns
                         if column.endswith("(€)") or column.endswith("(€)")]
        st.dataframe(view, hide_index=True, width="stretch",
                     column_config={column: st.column_config.NumberColumn(column, format="%.2f")
                                    for column in money_columns})
        csv = view.to_csv(index=False).encode("utf-8-sig")
        export = _impact_workbook(view, result.issues, reference_label=selected_label,
                                  current_version=current_version)
        csv_col, xlsx_col = st.columns(2)
        csv_col.download_button("Télécharger l'impact CSV", csv, file_name="MRR_impact_annuel.csv",
                                mime="text/csv", key="mrr_impact_csv", icon=":material/download:")
        xlsx_col.download_button("Télécharger l'impact Excel", export, file_name="MRR_impact_annuel.xlsx",
                                 mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                 key="mrr_impact_xlsx", icon=":material/download:")


def _render_exports(grids: dict[str, pd.DataFrame], imported) -> None:
    rows = _rows_from_grids(grids)
    calculated, issues = [], []
    for scenario in MRR_SCENARIOS:
        result = calculate_mrr([row for row in rows if row.scenario == scenario])
        calculated.extend(result.rows)
        issues.extend(result.issues)
    summary = build_summary(rows, calculated, summary_ref_errors=imported.summary_ref_errors,
                            calculation_issues=issues)
    status = "ARCHIVE" if st.session_state.get("mrr_input_archived") else "BROUILLON"
    with st.expander("Exports MRR Input 3.0", expanded=False):
        st.caption("L'export complet ignore les filtres visuels et contient toutes les lignes de la version courante.")
        try:
            workbook = export_workbook(grids, name="MRR Input 3.0", status=status,
                                       version_id=st.session_state.get("mrr_input_version_id"),
                                       source_hash=imported.source_hash, summary=summary,
                                       ps_rows=st.session_state.get('ps_rows', []),
                                       ps_mapping=st.session_state.get('ps_consolidation_mapping'))
            st.download_button("Télécharger le classeur Excel complet", workbook,
                               file_name="MRR_Input_3.0.xlsx",
                               mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                               key="mrr_input_download_xlsx", type="primary")
            csv_columns = st.columns(2)
            for container, scenario, label in zip(csv_columns, MRR_SCENARIOS, ("Board - Forecast", "Sales - Funnel")):
                with container:
                    container.download_button(f"CSV — {label}", export_csv(grids[scenario]),
                                              file_name=f"MRR_Input_{scenario}.csv", mime="text/csv",
                                              key=f"mrr_input_download_csv_{scenario}")
            st.download_button("CSV — rapport des contrôles", export_controls(summary.controls),
                               file_name="MRR_Input_controles.csv", mime="text/csv",
                               key="mrr_input_download_controls")
        except (ImportError, ValueError) as exc:
            st.error(str(exc), icon=":material/error:")


def _render_billing_transfer(grids: dict[str, pd.DataFrame], imported) -> None:
    """Prépare le reader de la Base de facturation après validation explicite."""
    st.markdown("### Utiliser dans Base de facturation")
    st.caption("Le transfert prépare un reader en mémoire ; le moteur et le référentiel de facturation restent inchangés.")
    if not imported.valid:
        st.warning("Corrigez les anomalies bloquantes du MRR avant le transfert.", icon=":material/warning:")
        return
    current_hash = sha256(pd.concat([frame.reindex(columns=INPUT_COLUMNS + ["TVA (%)"]) for frame in grids.values()], ignore_index=True)
                         .to_json(date_format="iso").encode()).hexdigest()
    ps_rows = professional_services.normalize_rows(st.session_state.get('ps_rows', []))
    ps_mapping = st.session_state.get('ps_consolidation_mapping', {})
    current_hash = sha256((current_hash + json.dumps(
        {'ps': [asdict(r) for r in ps_rows], 'mapping': ps_mapping},
        default=str, sort_keys=True)).encode()).hexdigest()
    if st.session_state.get('mrr_input_billing_hash') not in (None, current_hash):
        st.session_state.pop('mrr_input_billing_reader', None)
        st.session_state.pop('mrr_input_billing_hash', None)
    if st.button("Utiliser dans Base de facturation", type="primary", key="mrr_input_use_billing",
                 icon=":material/arrow_forward:"):
        try:
            reader = build_billing_reader(
                grids, version_id=st.session_state.get("mrr_input_version_id"),
                source_hash=current_hash,
                ps_rows=ps_rows, ps_mapping=ps_mapping,
            )
        except ValueError as exc:
            st.error(str(exc), icon=":material/error:")
        else:
            st.session_state.mrr_input_billing_reader = reader
            st.session_state.mrr_input_billing_hash = current_hash
            st.success("MRR validé et préparé. Dans Base de facturation, choisissez « Utiliser mon MRR Input validé ».",
                       icon=":material/check_circle:")
    if st.session_state.get("mrr_input_billing_hash") == current_hash:
        st.info("Une version MRR est prête pour la Base de facturation. Toute modification nécessite un nouveau transfert.",
                icon=":material/link:")


def _issue_frame(issues) -> pd.DataFrame:
    return pd.DataFrame([{
        "Code": issue.code, "Message": issue.message,
        "Sévérité": issue.severity, "Bloquante": issue.blocking,
        "Feuille": getattr(issue, "sheet", None), "Ligne": getattr(issue, "row", None),
    } for issue in issues])


def _recalculate(scenario: str, frame: pd.DataFrame):
    rows = _input_rows(frame, scenario)
    result = calculate_mrr(rows)
    return rows, result, _grid(rows, result.rows)


def _merge_edited(full: pd.DataFrame, edited: pd.DataFrame) -> pd.DataFrame:
    """Réinjecte uniquement les lignes visibles ; les lignes filtrées restent intactes."""
    merged = full.copy()
    positions = {str(value): index for index, value in merged["_row_id"].items()}
    for _, row in edited.iterrows():
        index = positions.get(str(row["_row_id"]))
        if index is not None:
            for column in INPUT_COLUMNS + (["TVA (%)"] if "TVA (%)" in edited.columns else []):
                merged.at[index, column] = row[column]
    return merged


def _diff_frame(before: pd.DataFrame, after: pd.DataFrame) -> pd.DataFrame:
    """Retourne uniquement les lignes et champs modifiés pour l'aperçu."""
    left = before.set_index("_row_id", drop=False)
    right = after.set_index("_row_id", drop=False)
    records = []
    for row_id in sorted(set(left.index) | set(right.index)):
        old = left.loc[row_id] if row_id in left.index else None
        new = right.loc[row_id] if row_id in right.index else None
        for column in INPUT_COLUMNS + (["TVA (%)"] if "TVA (%)" in before.columns or "TVA (%)" in after.columns else []):
            old_value = None if old is None else old.get(column)
            new_value = None if new is None else new.get(column)
            if str(old_value) != str(new_value):
                records.append({"Identifiant": row_id, "Champ": column,
                                "Avant": old_value, "Après": new_value})
    return pd.DataFrame(records, columns=["Identifiant", "Champ", "Avant", "Après"])


def _render_pending_change(grids: dict[str, pd.DataFrame]) -> None:
    pending = st.session_state.get("mrr_input_pending_change")
    if not pending:
        return
    st.warning(f"Modification en attente — {pending['description']}. Vérifiez l'aperçu avant confirmation.",
               icon=":material/preview:")
    diff = _diff_frame(pending["before"], pending["after"])
    st.dataframe(diff, hide_index=True, width="stretch")
    if pending.get("issues"):
        st.dataframe(_issue_frame(pending["issues"]), hide_index=True, width="stretch")
    confirm, cancel = st.columns(2)
    if confirm.button("Confirmer la modification", type="primary", key="mrr_confirm_change",
                      disabled=any(issue.blocking for issue in pending.get("issues", []))):
        scenario = pending["scenario"]
        history = st.session_state.setdefault("mrr_input_change_history", [])
        history.append({"Horodatage": pd.Timestamp.utcnow().isoformat(),
                        "Scénario": scenario, "Type": pending["kind"],
                        "Description": pending["description"],
                        "Champs modifiés": len(diff),
                        "Statut": "Confirmée"})
        grids[scenario] = pending["after"]
        st.session_state.mrr_input_grids = grids
        st.session_state.mrr_input_edit_issues = {
            **st.session_state.get("mrr_input_edit_issues", {}), scenario: pending.get("issues", [])}
        st.session_state.pop("mrr_input_pending_change", None)
        st.session_state.mrr_input_editor_revision = st.session_state.get("mrr_input_editor_revision", 0) + 1
        st.rerun()
    if cancel.button("Annuler la modification", key="mrr_cancel_change"):
        st.session_state.pop("mrr_input_pending_change", None)
        st.session_state.mrr_input_editor_revision = st.session_state.get("mrr_input_editor_revision", 0) + 1
        st.rerun()


def _render_identity_editor(grids: dict[str, pd.DataFrame]) -> None:
    """Prépare une modification d'identité sans appliquer de changement implicite."""
    with st.expander("Modifier une identité / une période", expanded=False):
        scenario_col, identity_col = st.columns([1, 3])
        scenario = scenario_col.selectbox("Scénario à modifier", list(MRR_SCENARIOS), key="mrr_identity_scenario")
        frame = grids.get(scenario, pd.DataFrame(columns=["_row_id"] + GRID_COLUMNS))
        identities = frame[["Client", "Projet (code)", "Produit", "Fréquence"]].drop_duplicates()
        if identities.empty:
            st.info("Aucune identité disponible dans ce scénario.")
            return
        labels = [f"{row.Client} / {row['Projet (code)']} / {row.Produit} / {row.Fréquence}"
                  for _, row in identities.iterrows()]
        selected = identity_col.selectbox("Identité actuelle", labels, key="mrr_identity_current")
        selected_row = identities.iloc[labels.index(selected)]
        st.dataframe(identities.iloc[[labels.index(selected)]], hide_index=True, width="stretch")
        identity_match = ((frame["Client"].astype(str) == str(selected_row["Client"])) &
                          (frame["Projet (code)"].astype(str) == str(selected_row["Projet (code)"])) &
                          (frame["Produit"].astype(str) == str(selected_row["Produit"])) &
                          (frame["Fréquence"].astype(str) == str(selected_row["Fréquence"])))
        amount_view = frame.loc[identity_match, ["_row_id", "Mois", "MRR (€)"]].copy()
        st.caption("Modifiez les mois et les montants dans cet aperçu ; les mouvements G:P et les contrôles seront recalculés automatiquement.")
        edited_amounts = st.data_editor(
            amount_view, hide_index=True, num_rows="fixed", width="stretch",
            key=f"mrr_identity_amounts_{scenario}_{sha256(selected.encode()).hexdigest()[:12]}_{st.session_state.get('mrr_input_editor_revision', 0)}", disabled=["_row_id"],
            column_config={"Mois": st.column_config.DateColumn("Mois", format="MM/YYYY"),
                           "MRR (€)": st.column_config.NumberColumn("MRR (€)", min_value=0, format="%.2f")})
        with st.form(f"mrr_identity_editor_form_{scenario}_{sha256(selected.encode()).hexdigest()[:12]}"):
            client_col, project_col, product_col, frequency_col = st.columns(4)
            new_client = client_col.text_input("Nouveau client", validate=text_rule("client"), value=str(selected_row["Client"]))
            new_project = project_col.text_input("Nouveau projet (code)", validate=text_rule("SU"), value=str(selected_row["Projet (code)"]))
            new_product = product_col.text_input("Nouveau produit", validate=text_rule("product"), value=str(selected_row["Produit"]))
            new_frequency = frequency_col.selectbox("Nouvelle fréquence", ["Monthly", "Annual", "Semi-annual", "Quarterly"],
                                         index=["Monthly", "Annual", "Semi-annual", "Quarterly"].index(str(selected_row["Fréquence"]))
                                         if str(selected_row["Fréquence"]) in {"Monthly", "Annual", "Semi-annual", "Quarterly"} else 0)
            scope = st.radio("Portée", ["Produit entier", "Période sélectionnée"], horizontal=True)
            start_col, end_col = st.columns(2)
            start = start_col.date_input("Début de période", value=min(amount_view["Mois"]))
            end = end_col.date_input("Fin de période", value=max(amount_view["Mois"]))
            submitted = st.form_submit_button("Préparer l'aperçu d'identité")
        if not submitted:
            return
        try:
            start_period = normalize_period(start)
            end_period = normalize_period(end)
        except ValueError as exc:
            st.error(str(exc), icon=":material/error:")
            return
        if start_period > end_period:
            st.error("La période de début doit précéder la période de fin.", icon=":material/error:")
            return
        match = ((frame["Client"].astype(str) == str(selected_row["Client"])) &
                 (frame["Projet (code)"].astype(str) == str(selected_row["Projet (code)"])) &
                 (frame["Produit"].astype(str) == str(selected_row["Produit"])) &
                 (frame["Fréquence"].astype(str) == str(selected_row["Fréquence"])))
        if scope == "Période sélectionnée":
            periods = pd.to_datetime(frame["Mois"], errors="coerce").dt.date
            match &= periods.map(lambda value: value is not None and start_period <= value <= end_period)
        before = frame.copy()
        after = frame.copy()
        issues = []
        amount_by_id = edited_amounts.set_index("_row_id")["MRR (€)"].to_dict()
        period_by_id = edited_amounts.set_index("_row_id")["Mois"].to_dict()
        # La portée choisie s'applique aussi aux modifications de mois et de montant.
        for position, row_id in after.loc[match, "_row_id"].items():
            if row_id in amount_by_id:
                amount = amount_by_id[row_id]
                after.at[position, "MRR (€)"] = None if pd.isna(amount) else amount
            if row_id in period_by_id:
                try:
                    after.at[position, "Mois"] = normalize_period(period_by_id[row_id])
                except (TypeError, ValueError):
                    issues.append(CalculationIssue("INVALID_PERIOD", f"Mois invalide pour la ligne {row_id}."))
        after.loc[match, "Client"] = new_client.strip()
        after.loc[match, "Projet (code)"] = new_project.strip()
        after.loc[match, "Produit"] = new_product.strip()
        after.loc[match, "Fréquence"] = new_frequency
        if not match.any():
            issues.append(CalculationIssue("NO_MATCH", "Aucune ligne ne correspond à la portée choisie."))
        duplicate_keys = after.apply(lambda row: (row["Client"], row["Projet (code)"], row["Produit"], row["Mois"]), axis=1)
        if duplicate_keys.duplicated().any():
            issues.append(CalculationIssue("IDENTITY_COLLISION", "La modification créerait un doublon identité / mois."))
        # Les colonnes calculées (mouvements et contrôles) ne sont jamais
        # saisies directement : elles sont reconstruites à partir des champs A:F.
        _, recalculated, refreshed = _recalculate(scenario, after.reindex(columns=INPUT_COLUMNS + ["TVA (%)"]))
        after = refreshed
        issues.extend(recalculated.issues)
        st.session_state.mrr_input_pending_change = {
            "kind": "identity", "scenario": scenario, "before": before, "after": after,
            "issues": issues, "description": f"identité {scope.casefold()} ({scenario})"}
        st.rerun()


def _render_lifecycle_actions(grids: dict[str, pd.DataFrame]) -> None:
    """Suppression, arrêt et archivage : trois actions séparées et traçables."""
    with st.expander("Suppression, arrêt et archivage", expanded=False):
        action = st.radio("Action", ["Supprimer une saisie erronée", "Arrêter un contrat", "Archiver la version enregistrée"],
                          horizontal=True, key="mrr_lifecycle_action")
        if action == "Archiver la version enregistrée":
            version_id = st.session_state.get("mrr_input_version_id")
            if not version_id:
                st.info("Enregistrez d'abord un brouillon SQLite pour pouvoir l'archiver.")
                return
            st.warning("L'archivage retire la version de la liste active sans supprimer ses données.")
            if st.button("Archiver cette version", key="mrr_archive_version"):
                try:
                    with SQLiteMRRRepository(_database_path()) as repository:
                        repository.set_status(version_id, "ARCHIVED")
                    st.session_state.mrr_input_archived = True
                    st.success("Version archivée. Les versions précédentes restent conservées.", icon=":material/archive:")
                except Exception as exc:
                    st.error(f"Archivage impossible : {exc}", icon=":material/error:")
            return
        scenario = st.selectbox("Scénario", list(MRR_SCENARIOS), key="mrr_lifecycle_scenario")
        frame = grids.get(scenario, pd.DataFrame(columns=["_row_id"] + GRID_COLUMNS))
        identities = frame[["Client", "Projet (code)", "Produit", "Fréquence"]].drop_duplicates()
        if identities.empty:
            st.info("Aucune identité disponible dans ce scénario.")
            return
        labels = [f"{row.Client} / {row['Projet (code)']} / {row.Produit} / {row.Fréquence}"
                  for _, row in identities.iterrows()]
        selected = st.selectbox("Identité concernée", labels, key="mrr_lifecycle_identity")
        selected_row = identities.iloc[labels.index(selected)]
        start_col, end_col = st.columns(2)
        start = start_col.date_input("Mois de début", value=pd.Timestamp.today().date().replace(day=1), key="mrr_lifecycle_start")
        end = end_col.date_input("Mois de fin", value=pd.Timestamp.today().date().replace(day=1), key="mrr_lifecycle_end")
        if not st.button("Préparer l'aperçu", key="mrr_lifecycle_preview"):
            return
        try:
            start_period, end_period = normalize_period(start), normalize_period(end)
        except ValueError as exc:
            st.error(str(exc), icon=":material/error:")
            return
        if start_period > end_period:
            st.error("Le mois de début doit précéder le mois de fin.", icon=":material/error:")
            return
        periods = pd.to_datetime(frame["Mois"], errors="coerce").dt.date
        match = ((frame["Client"].astype(str) == str(selected_row["Client"])) &
                 (frame["Projet (code)"].astype(str) == str(selected_row["Projet (code)"])) &
                 (frame["Produit"].astype(str) == str(selected_row["Produit"])) &
                 (frame["Fréquence"].astype(str) == str(selected_row["Fréquence"])) &
                 periods.map(lambda value: value is not None and start_period <= value <= end_period))
        before = frame.copy()
        after_input = frame.reindex(columns=INPUT_COLUMNS + ["TVA (%)"]).copy()
        issues = []
        if not match.any():
            issues.append(CalculationIssue("NO_MATCH", "Aucune ligne dans la période sélectionnée."))
        if action == "Supprimer une saisie erronée":
            # Suppression réelle de lignes : elle ne devient jamais un zéro.
            after_input = after_input.loc[~match].reset_index(drop=True)
            rows, recalculated, after = _recalculate(scenario, after_input)
            issues.extend(recalculated.issues)
            description = f"suppression de saisie ({scenario})"
            kind = "delete"
        else:
            # Arrêt : les lignes restent présentes et passent explicitement à 0.
            after_input.loc[match, "MRR (€)"] = 0
            rows, recalculated, after = _recalculate(scenario, after_input)
            issues.extend(recalculated.issues)
            description = f"arrêt du contrat à {start_period:%m/%Y} ({scenario})"
            kind = "stop"
        st.session_state.mrr_input_pending_change = {
            "kind": kind, "scenario": scenario, "before": before, "after": after,
            "issues": issues, "description": description}
        st.rerun()


def _save_current_draft(name: str, grids: dict[str, pd.DataFrame]) -> str:
    rows = []
    for scenario, frame in grids.items():
        rows.extend(_input_rows(frame, scenario))
    with SQLiteMRRRepository(_database_path()) as repository:
        mrr_id = st.session_state.get("mrr_input_mrr_id")
        parent_version_id = st.session_state.get("mrr_input_version_id")
        if not mrr_id:
            mrr_id = repository.create_mrr(name)
        version_id = repository.create_version(mrr_id, parent_version_id=parent_version_id)
        repository.save_rows(version_id, rows, actor="session locale/auteur non identifié")
    st.session_state.mrr_input_mrr_id = mrr_id
    return version_id


def _month_range(start, end) -> list:
    if start > end:
        raise ValueError("Le mois de début doit précéder le mois de fin.")
    return list(pd.date_range(pd.Timestamp(start).replace(day=1),
                              pd.Timestamp(end).replace(day=1), freq="MS").date)


def _assistant_amount(frame, client, project, product, start, mode, fixed_amount):
    """Reconduction explicite, avant la période créée, dans le scénario courant."""
    if mode == "Vide — saisie mois par mois":
        return None
    if mode == "Montant mensuel constant":
        return fixed_amount
    periods = pd.to_datetime(frame["Mois"], errors="coerce")
    match = ((frame["Client"].astype(str).str.strip() == client) &
             (frame["Projet (code)"].astype(str).str.strip() == project) &
             (frame["Produit"].astype(str).str.strip() == product) &
             (periods < pd.Timestamp(start)))
    previous = frame.loc[match].assign(_period=periods[match]).sort_values("_period")
    if previous.empty or pd.isna(previous.iloc[-1]["MRR (€)"]):
        raise ValueError("Aucun montant antérieur exploitable ; choisissez une saisie vide ou constante.")
    return previous.iloc[-1]["MRR (€)"]


def _assistant_identity_options(rows, client=None, project=None):
    """Suggestions issues des données chargées, tous scénarios confondus."""
    clean = rows.reindex(columns=['Client', 'Projet (code)', 'Produit']).fillna('').astype(str)
    clean = clean.apply(lambda col: col.str.strip())
    clients = sorted(set(clean['Client']) - {''})
    scoped = clean[clean['Client'].eq(client)] if client else clean.iloc[0:0]
    projects = sorted(set(scoped['Projet (code)']) - {''})
    if project:
        scoped = scoped[scoped['Projet (code)'].eq(project)]
    products = sorted(set(scoped['Produit']) - {''})
    return clients, projects, products


def _reset_assistant_dependents(*fields):
    # Éviter de conserver le projet/produit du client précédemment sélectionné.
    for field in fields:
        choice = 'product' if field == 'products' else field
        st.session_state[f'mrr_assistant_{choice}_choice'] = 'Nouveau…'
        st.session_state[f'mrr_assistant_{field}'] = ''
        st.session_state[f'mrr_assistant_last_{field}'] = 'Nouveau…'
    st.session_state.pop('mrr_input_pending_assistant', None)
    st.session_state.pop('mrr_input_assistant_errors', None)


def _render_creation_assistant(grids: dict[str, pd.DataFrame], *, embedded=False) -> None:
    """Assistant de création et d'extension ; la confirmation reste explicite."""
    with st.container() if embedded else st.expander("Assistant — ajouter un projet / produit et des mois", expanded=False):
        if st.session_state.get("mrr_input_archived"):
            st.info("Chargez une version brouillon avant d'ajouter un projet ou des mois.")
            return
        all_frames = [frame for frame in grids.values() if frame is not None and not frame.empty]
        all_rows = pd.concat(all_frames, ignore_index=True) if all_frames else pd.DataFrame(columns=INPUT_COLUMNS)
        existing_clients, _, _ = _assistant_identity_options(all_rows)
        # Les choix d'identité doivent actualiser les champs avant la soumission.
        with st.container():
            nature = st.radio("Nature de la série", ["Nouveau contrat", "Contrat existant"], horizontal=True)
            left, middle, right = st.columns(3)
            if st.session_state.get('mrr_assistant_client_choice', 'Nouveau…') not in ['Nouveau…', *existing_clients]:
                st.session_state['mrr_assistant_client_choice'] = 'Nouveau…'
                _reset_assistant_dependents('project', 'products')
            client_choice = left.selectbox("Client existant", ["Nouveau…", *existing_clients], key="mrr_assistant_client_choice",
                                           on_change=_reset_assistant_dependents, args=('project', 'products'))
            _, existing_projects, _ = _assistant_identity_options(all_rows, client_choice)
            if st.session_state.get('mrr_assistant_project_choice', 'Nouveau…') not in ['Nouveau…', *existing_projects]:
                _reset_assistant_dependents('project', 'products')
            project_choice = middle.selectbox("Projet existant", ["Nouveau…", *existing_projects], key="mrr_assistant_project_choice",
                                              on_change=_reset_assistant_dependents, args=('products',))
            _, _, existing_products = _assistant_identity_options(
                all_rows, client_choice, project_choice if project_choice != 'Nouveau…' else None)
            if st.session_state.get('mrr_assistant_product_choice', 'Nouveau…') not in ['Nouveau…', *existing_products]:
                _reset_assistant_dependents('products')
            product_choice = right.selectbox("Produit existant", ["Nouveau…", *existing_products], key="mrr_assistant_product_choice")
            st.caption('Projets filtrés par client ; produits filtrés par client et, si sélectionné, par projet. '
                       'Choisissez Nouveau… pour saisir une nouvelle identité.')
            for field, choice in (("client", client_choice), ("project", project_choice), ("products", product_choice)):
                if st.session_state.get(f"mrr_assistant_last_{field}") != choice:
                    st.session_state[f"mrr_assistant_{field}"] = "" if choice == "Nouveau…" else choice
                    st.session_state[f"mrr_assistant_last_{field}"] = choice
            client = live_text(left, "Client", kind="client", value="" if client_choice == "Nouveau…" else client_choice,
                                     placeholder="Nom du client", key="mrr_assistant_client")
            project = live_text(middle, "Projet (code)", kind="SU", value="" if project_choice == "Nouveau…" else project_choice,
                                       placeholder="SU…", key="mrr_assistant_project")
            products = live_text(right, "Produit(s)", kind="products", value="" if product_choice == "Nouveau…" else product_choice,
                                       placeholder="Produit A, Produit B", key="mrr_assistant_products")
            vat_choice = st.radio("TVA applicable", ["20 %", "0 % — non appliquée"],
                                  horizontal=True, key="mrr_assistant_vat")
            vat_percent = 20 if vat_choice == "20 %" else 0
            st.caption("Les montants MRR restent hors taxes. Ce taux sera conservé avec les lignes ajoutées.")
            frequency = st.selectbox("Fréquence", ["Monthly", "Annual", "Semi-annual", "Quarterly"], key="mrr_assistant_frequency")
            scenarios = st.multiselect("Scénarios à créer", list(MRR_SCENARIOS), default=list(MRR_SCENARIOS), key="mrr_assistant_scenarios")
            start_col, end_col = st.columns(2)
            start = start_col.date_input("Mois de début", value=pd.Timestamp.today().date().replace(day=1), key="mrr_assistant_start")
            if "mrr_assistant_end" in st.session_state and st.session_state.mrr_assistant_end < start.replace(day=1):
                st.session_state.mrr_assistant_end = start.replace(day=1)
            end = end_col.date_input("Mois de fin", value=max(start, pd.Timestamp.today().date().replace(day=1)), min_value=start.replace(day=1), key="mrr_assistant_end")
            fill_mode = st.selectbox("Remplissage des montants", [
                "Vide — saisie mois par mois", "Montant mensuel constant",
                "Reconduire le dernier montant connu"], key="mrr_assistant_fill")
            st.caption("Le MRR est déjà mensuel : la fréquence ne le multiplie ni ne le divise. "
                       "La reconduction utilise uniquement l'historique du même scénario et produit.")
            amount_cols = st.columns(len(MRR_SCENARIOS))
            fixed_amounts = {code: col.number_input(
                f"MRR mensuel constant — {MRR_SCENARIO_LABELS[code]}",
                min_value=0.0, value=0.0, step=0.01, key=f"mrr_assistant_fixed_{code}")
                for code, col in zip(MRR_SCENARIOS, amount_cols)}
            st.caption("Ces montants s'appliquent uniquement au mode constant, à chaque produit choisi. "
                       "L'aperçu permet ensuite de modifier chaque mois indépendamment.")
            live_errors = field_errors([
                ("mrr_assistant_client", "client", True),
                ("mrr_assistant_project", "SU", True),
                ("mrr_assistant_products", "products", True)])
            if not scenarios:
                live_errors.append("Sélectionnez au moins un scénario.")
            signature = repr((client, project, products, scenarios, start, end, nature,
                              frequency, vat_percent, fill_mode, fixed_amounts, live_errors))
            if signature != st.session_state.get("mrr_assistant_form_signature"):
                st.session_state.pop("mrr_input_pending_assistant", None)
                st.session_state.mrr_input_assistant_errors = []
            st.session_state.mrr_assistant_form_signature = signature
            if live_errors:
                st.session_state.mrr_input_assistant_errors = live_errors
            submitted = st.button("Préparer l'aperçu", key="mrr_assistant_preview", disabled=bool(live_errors))
        if submitted and not live_errors:
            errors = []
            product_list = [value.strip() for value in products.split(",") if value.strip()]
            if not client.strip() or not project.strip() or not product_list:
                errors.append("Client, projet et au moins un produit sont obligatoires.")
            try:
                client = business_name(client, "Client")
                project = project_code(project, "SU")
                product_list = [business_name(p, "Produit", digits=True) for p in product_list]
            except ValueError as exc:
                errors.append(str(exc))
            if not scenarios:
                errors.append("Sélectionnez au moins un scénario.")
            try:
                months = _month_range(start, end)
            except ValueError as exc:
                errors.append(str(exc))
                months = []
            if nature == "Contrat existant" and not any(
                    ((frame["Client"].astype(str).str.strip() == client.strip()) &
                     (frame["Projet (code)"].astype(str).str.strip() == project.strip())).any()
                    for frame in grids.values()):
                errors.append("Le contrat existant n'a pas été trouvé dans les données chargées.")
            proposed = []
            seen = set()
            for scenario in scenarios:
                frame = grids.get(scenario, pd.DataFrame(columns=["_row_id"] + GRID_COLUMNS))
                existing_keys = set()
                for _, current in frame.iterrows():
                    try:
                        existing_keys.add((current["Client"], current["Projet (code)"], current["Produit"],
                                           normalize_period(current["Mois"])))
                    except (TypeError, ValueError):
                        continue
                for product in product_list:
                    for month in months:
                        key = (scenario, client.strip(), project.strip(), product, month)
                        if key in seen or (client.strip(), project.strip(), product, month) in existing_keys:
                            errors.append(f"Ligne déjà présente : {scenario} / {product} / {month:%m/%Y}.")
                        seen.add(key)
                        try:
                            value = _assistant_amount(frame, client.strip(), project.strip(), product,
                                                      months[0], fill_mode, fixed_amounts[scenario])
                        except ValueError as exc:
                            errors.append(f"{scenario} / {product} : {exc}")
                            value = None
                        proposed.append({"Scénario": scenario, "Client": client.strip(), "Projet (code)": project.strip(),
                                         "Produit": product, "Fréquence": frequency, "Mois": month, "MRR (€)": value, "TVA (%)": vat_percent})
            if errors:
                st.session_state.mrr_input_assistant_errors = errors
                st.session_state.pop("mrr_input_pending_assistant", None)
            else:
                st.session_state.mrr_input_assistant_errors = []
                st.session_state.mrr_input_pending_assistant = pd.DataFrame(proposed)
                st.session_state.mrr_input_assistant_revision = st.session_state.get("mrr_input_assistant_revision", 0) + 1
                st.rerun()
        errors = st.session_state.get("mrr_input_assistant_errors", [])
        if live_errors:
            st.caption("Complétez les champs requis pour continuer.")
        elif errors:
            st.error("L'assistant ne peut pas préparer l'aperçu :", icon=":material/error:")
            st.dataframe(pd.DataFrame({"Motif": errors}), hide_index=True, width="stretch")
        pending = st.session_state.get("mrr_input_pending_assistant")
        if pending is not None and len(pending):
            st.markdown("**Aperçu avant ajout**")
            pending_edit = st.data_editor(
                pending, hide_index=True, num_rows="fixed", width="stretch",
                key=f"mrr_input_pending_assistant_editor_{st.session_state.get('mrr_input_assistant_revision', 0)}",
                disabled=["Scénario", "Client", "Projet (code)", "Produit", "Fréquence", "Mois", "TVA (%)"],
                column_config={"MRR (€)": st.column_config.NumberColumn("MRR (€)", min_value=0, format="%.2f")})
            proposed_rows = []
            blocking_preview = bool(live_errors or errors)
            for code in MRR_SCENARIOS:
                additions = pending_edit.loc[pending_edit["Scénario"] == code].reindex(columns=INPUT_COLUMNS + ["TVA (%)"])
                if additions.empty:
                    proposed_rows.extend(_input_rows(grids[code], code))
                    continue
                combined = (additions.copy() if grids[code].empty else
                            pd.concat([grids[code].reindex(columns=INPUT_COLUMNS + ["TVA (%)"]), additions], ignore_index=True))
                _, calculation, preview = _recalculate(code, combined)
                proposed_rows.extend(_input_rows(combined, code))
                if calculation.issues:
                    st.dataframe(_issue_frame(calculation.issues), hide_index=True, width="stretch")
                # Toute anomalie bloquante, y compris un montant vide, interdit l’ajout.
                blocking_preview |= bool(calculation.blocking_issues)
            _render_comparison(_rows_from_grids(grids), proposed_rows, key_prefix="creation_comparison")
            confirm, cancel = st.columns(2)
            if confirm.button("Confirmer l'ajout", type="primary", key="mrr_input_confirm_assistant",
                              disabled=blocking_preview) and not blocking_preview:
                grids = {code: frame.copy() for code, frame in grids.items()}
                for scenario in MRR_SCENARIOS:
                    additions = pending_edit[pending_edit["Scénario"] == scenario]
                    if additions.empty:
                        continue
                    frame = grids.get(scenario, pd.DataFrame(columns=["_row_id"] + GRID_COLUMNS))
                    input_frame = pd.DataFrame([{
                        "Client": row["Client"], "Projet (code)": row["Projet (code)"],
                        "Produit": row["Produit"], "Fréquence": row["Fréquence"],
                        "Mois": row["Mois"], "MRR (€)": row["MRR (€)"], "TVA (%)": row.get("TVA (%)")
                    } for _, row in additions.iterrows()])
                    combined = (input_frame.copy() if frame.empty else
                                pd.concat([frame.reindex(columns=INPUT_COLUMNS + ["TVA (%)"]), input_frame], ignore_index=True))
                    _, recalculated, refreshed = _recalculate(scenario, combined)
                    grids[scenario] = refreshed
                    st.session_state.mrr_input_edit_issues = {
                        **st.session_state.get("mrr_input_edit_issues", {}), scenario: recalculated.issues}
                try:
                    version_id = _save_current_draft("MRR Input 3.0", grids)
                except Exception as exc:
                    st.error(f"Ajout non enregistré : {exc}")
                    return
                st.session_state.mrr_input_grids = grids
                st.session_state.mrr_input_version_id = version_id
                st.session_state.mrr_input_digest = f"sqlite:{version_id}"
                st.session_state.mrr_input_billing_reader = None
                st.session_state.mrr_input_billing_hash = None
                imported = st.session_state.get("mrr_input_result")
                if imported is not None:
                    imported.input_rows = _rows_from_grids(grids)
                    imported.source_name = f"SQLite — ajout {version_id}"
                    imported.source_hash = f"sqlite:{version_id}"
                    _canonicalize_imported(imported)
                st.session_state.mrr_input_editor_revision = st.session_state.get("mrr_input_editor_revision", 0) + 1
                st.session_state.pop("mrr_input_pending_assistant", None)
                st.session_state.mrr_input_assistant_errors = []
                st.rerun()
            if cancel.button("Annuler l'ajout", key="mrr_input_cancel_assistant"):
                st.session_state.pop("mrr_input_pending_assistant", None)
                st.rerun()


def _render_movement_workspace(grids):
    with st.expander("Clients par mouvement MRR", expanded=False):
        consultation, operations = st.tabs([
            "Consulter les mouvements", "Ajouter / Modifier / Supprimer un mouvement"])
        with consultation:
            _render_movements(grids, embedded=True)
        with operations:
            pending_add = st.session_state.get("mrr_input_pending_assistant") is not None
            pending_movement = st.session_state.get("mrr_input_pending_movement") is not None
            action = st.radio("Opération", ["Ajouter", "Modifier", "Supprimer"], horizontal=True,
                              key="mrr_movement_action", disabled=pending_add or pending_movement)
            # Une proposition reste accessible jusqu'à sa confirmation ou son abandon.
            if pending_movement:
                _render_movement_editor(grids, embedded=True, action_label=action)
            elif pending_add or action == "Ajouter":
                st.caption("Ajouter un projet, un produit ou des mois. Les mouvements sont recalculés à partir des montants mensuels saisis.")
                _render_creation_assistant(grids, embedded=True)
            else:
                _render_movement_editor(grids, embedded=True, action_label=action)


def render() -> None:
    theme.hero(MODULE.title, MODULE.summary)
    st.info("Cette page utilise la grille Input 3.0 : seules les colonnes A:F sont saisies. "
            "Les colonnes G:P sont calculées et verrouillées.", icon=":material/info:")
    source = st.radio("Source du MRR", ["Importer par upload", "Partir d’un MRR en brouillon"],
                      horizontal=True, key="mrr_input_source_mode")
    upload = None
    if source == "Importer par upload":
        upload = st.file_uploader("Importer un MRR Input 3.0 (.xlsx ou .xlsm)",
                                  type=["xlsx", "xlsm"], key="mrr_input_upload")
    else:
        try:
            options = _draft_options()
        except Exception as exc:
            options = []
            st.error(f"Les brouillons locaux ne peuvent pas être lus : {exc}", icon=":material/error:")
        if not options:
            st.info("Aucun brouillon SQLite disponible. Enregistrez d’abord une version depuis un MRR importé.",
                    icon=":material/info:")
        else:
            labels = [f"{option['mrr']['name']} — version {option['version']['version_no']} — "
                      f"{option['version']['created_at']}" for option in options]
            selected = st.selectbox("Brouillon à charger", labels, key="mrr_input_draft_selection")
            selected_option = options[labels.index(selected)]
            if st.button("Charger le brouillon dans la grille", type="primary", key="mrr_input_load_draft",
                         icon=":material/file_open:"):
                try:
                    imported, grids = _load_draft(selected_option)
                except Exception as exc:
                    st.error(f"Le brouillon ne peut pas être chargé : {exc}", icon=":material/error:")
                    st.exception(exc)
                else:
                    st.session_state.mrr_input_result = imported
                    st.session_state.mrr_input_grids = grids
                    st.session_state.mrr_input_digest = imported.source_hash
                    st.session_state.mrr_input_version_id = selected_option["version"]["id"]
                    st.session_state.mrr_input_mrr_id = selected_option["mrr"]["id"]
                    st.session_state.mrr_input_edit_issues = {}
                    st.session_state.mrr_input_archived = False
                    st.rerun()
    if upload is not None and source == "Importer par upload":
        content = upload.getvalue()
        digest = sha256(content).hexdigest()
        known_digest = st.session_state.get("mrr_input_digest")
        pending_digest = (st.session_state.get("mrr_input_pending_import") or {}).get("digest")
        if known_digest != digest and pending_digest != digest:
            with st.spinner("Lecture contrôlée du classeur MRR…"):
                try:
                    imported = import_workbook(content)
                except (ValueError, FileNotFoundError, ImportError) as exc:
                    st.error(f"Le classeur ne peut pas être importé : {exc}", icon=":material/error:")
                    return
            imported = _canonicalize_imported(imported)
            current_result = st.session_state.get("mrr_input_result")
            if current_result is None:
                professional_services.load_mrr_services(imported)
                st.session_state.mrr_input_digest = digest
                st.session_state.mrr_input_result = imported
                st.session_state.mrr_input_edit_issues = {}
                st.session_state.mrr_input_editor_revision = 0
                st.session_state.mrr_input_archived = False
                st.session_state.mrr_input_grids = {
                    scenario: _grid([row for row in imported.input_rows if row.scenario == scenario], imported.calculated_rows)
                    for scenario in MRR_SCENARIOS
                }
            else:
                comparison, details = _import_comparison(_rows_from_grids(st.session_state.get("mrr_input_grids", {})), imported.input_rows)
                st.session_state.mrr_input_pending_import = {"digest": digest, "result": imported,
                                                              "comparison": comparison, "details": details}
    imported = st.session_state.get("mrr_input_result")
    grids = st.session_state.get("mrr_input_grids")
    if imported is None or grids is None:
        st.caption("Importez le classeur de référence pour afficher les deux scénarios Board - Forecast et Sales - Funnel.")
        professional_services.render(_database_path().with_name("professional_services.sqlite3"))
        return
    st.caption(f"Source : {imported.source_name} · {len(imported.input_rows)} lignes normalisées · empreinte {imported.source_hash[:12]}")
    if imported.issues:
        with st.expander(f"Rapport d'anomalies ({len(imported.issues)})", expanded=not imported.valid):
            st.dataframe(_issue_frame(imported.issues), hide_index=True, width="stretch")
    if not imported.valid:
        st.error("La validation est bloquée tant que les anomalies bloquantes ne sont pas corrigées.", icon=":material/error:")
    _render_pending_import(grids)
    if st.session_state.get("mrr_input_pending_import"):
        return
    _render_history_summary(grids, imported)
    _render_movement_workspace(grids)
    professional_services.render(_database_path().with_name("professional_services.sqlite3"))
    # La confirmation des éditions directes de la grille reste disponible.
    _render_pending_change(grids)
    history = st.session_state.get("mrr_input_change_history", [])
    if history:
        with st.expander("Historique des modifications confirmées", expanded=False):
            st.dataframe(pd.DataFrame(history), hide_index=True, width="stretch")
    tabs = st.tabs(["Board - Forecast (BC)", "Sales - Funnel (SF)"])
    for tab, scenario, label in zip(tabs, MRR_SCENARIOS, ("Board - Forecast (BC)", "Sales - Funnel (SF)")):
        with tab:
            frame = grids.get(scenario, pd.DataFrame(columns=["_row_id"] + GRID_COLUMNS))
            st.markdown("**SAISIE — colonnes A:F**")
            st.caption("Client, projet, produit, fréquence, mois et MRR mensuel.")
            st.markdown("**CALCUL AUTOMATIQUE — colonnes G:L**")
            st.markdown("**CONTRÔLES — colonnes M:P**")
            filter_columns = st.columns(3)
            selected = {}
            scoped = frame.copy()
            for column, container in zip(("Client", "Projet (code)", "Mois"), filter_columns):
                values = sorted(str(value) for value in scoped[column].dropna().unique())
                selected[column] = multi(container,f"Filtrer {column}", values,
                                                         key=f"mrr_filter_{scenario}_{column}",
                                                         placeholder="Tous")
                if selected[column]:
                    scoped = scoped[scoped[column].astype(str).isin(selected[column])]
            mask = pd.Series(True, index=frame.index)
            for column, choices in selected.items():
                if choices:
                    mask &= frame[column].astype(str).isin(choices)
            visible = frame.loc[mask]
            config = {"_row_id": None, "Mois": st.column_config.DateColumn("Mois", format="MM/YYYY"),
                      "MRR (€)": st.column_config.NumberColumn("MRR (€)", format="%.2f", min_value=0)}
            config.update(identity_columns())
            config["Fréquence"] = st.column_config.SelectboxColumn("Fréquence",
                options=["Monthly", "Annual", "Semi-annual", "Quarterly"], required=True)
            config["TVA (%)"] = st.column_config.SelectboxColumn("TVA (%)", options=[0, 20],
                help="Vide : TVA historique non renseignée ; 0 : non appliquée ; 20 : applicable.")
            for column in CALCULATED_COLUMNS + CONTROL_COLUMNS:
                config[column] = (st.column_config.NumberColumn(column, format="%.2f")
                                  if column not in {"Doublon", "Statut"} else st.column_config.TextColumn(column))
            pending = st.session_state.get("mrr_input_pending_change")
            pending_suffix = "_pending" if pending and pending.get("scenario") == scenario else ""
            editor_revision = st.session_state.get("mrr_input_editor_revision", 0)
            filter_key = sha256("|".join(f"{key}={','.join(value)}" for key, value in selected.items()).encode()).hexdigest()[:8]
            edited = st.data_editor(visible, key=f"mrr_input_editor_{scenario}_{filter_key}_{editor_revision}{pending_suffix}", hide_index=True,
                                    width="stretch", num_rows="fixed", column_config=config,
                                    disabled=["_row_id"] + CALCULATED_COLUMNS + CONTROL_COLUMNS)
            if not edited.reindex(columns=INPUT_COLUMNS + ["TVA (%)"]).equals(visible.reindex(columns=INPUT_COLUMNS + ["TVA (%)"])) and not pending_suffix:
                try:
                    for idx in edited.index:
                        if not edited.loc[idx, INPUT_COLUMNS].equals(visible.loc[idx, INPUT_COLUMNS]):
                            validate_identity(edited.loc[idx, "Client"], edited.loc[idx, "Projet (code)"], edited.loc[idx, "Produit"], "SU")
                except ValueError as exc:
                    st.error(str(exc))
                    continue
                merged = _merge_edited(frame, edited)
                try:
                    rows, recalculated, refreshed = _recalculate(scenario, merged.reindex(columns=INPUT_COLUMNS + ["TVA (%)"]))
                except (ValueError, TypeError) as exc:
                    st.error(f"Saisie refusée : {exc}")
                    continue
                st.session_state.mrr_input_pending_change = {
                    "kind": "grid", "scenario": scenario, "before": frame.copy(),
                    "after": refreshed, "issues": recalculated.issues,
                    "description": f"édition de grille ({scenario})"}
                st.rerun()
            st.caption(f"{len(visible)} ligne(s) affichée(s) sur {len(frame)} · scénario {label} · les lignes filtrées restent conservées")
    edit_issues = st.session_state.get("mrr_input_edit_issues", {})
    has_edit_errors = any(issue.blocking for issues in edit_issues.values() for issue in issues)
    is_archived = st.session_state.get("mrr_input_archived", False)
    if is_archived:
        st.info("La version enregistrée est archivée. Créez une nouvelle version pour poursuivre les modifications.", icon=":material/archive:")
    if st.button("Enregistrer comme brouillon", type="primary", disabled=is_archived or not imported.valid or has_edit_errors, key="mrr_input_save_draft"):
        try:
            version_id = _save_current_draft("MRR Input 3.0", grids)
            st.session_state.mrr_input_version_id = version_id
            st.success(f"Brouillon enregistré dans SQLite : {version_id}", icon=":material/save:")
        except Exception as exc:
            st.error(f"Le brouillon n'a pas été enregistré : {exc}", icon=":material/error:")
    st.caption("Les brouillons sont enregistrés localement. Retrouvez leurs versions dans Historique et Summary ; validez le transfert ci-dessous pour utiliser la version courante en facturation.")
    # Le transfert est la dernière action métier, juste avant les exports.
    _render_billing_transfer(grids, imported)
    _render_exports(grids, imported)

