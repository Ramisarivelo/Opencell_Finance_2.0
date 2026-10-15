"""Point d'entrée de la génération : trois scénarios indépendants depuis ``load_mrr``.

Les règles vivent dans ``forecast_engine`` ; ce module valide les entrées, applique
le mode de publication et renvoie ``forecast_bc``, ``forecast_mc``, ``forecast_wc``
(lignes publiables, 30 colonnes Forecast + colonnes techniques), ``decisions``
(une décision par ligne MRR, service ou hors MRR et par mois facturable),
``errors``, ``warnings`` et ``metadata``.

Mode HT (``allow_incomplete=True``) : les lignes READY et INCOMPLETE sont publiées,
les absences du référentiel restent signalées. Mode strict : seules les lignes READY
sont publiées et le résultat n'est complet que si aucune décision n'est INCOMPLETE ou
BLOCKED.
"""
from __future__ import annotations

from collections import Counter
from datetime import date
from typing import Any, Mapping

import pandas as pd

from . import scenarios as scenario_table

from .forecast_engine import DATE_FIELDS, ROW_COLUMNS, generate_scenario, scenarios_from_reader
from .referential import Referential

SCENARIOS = ("BC", "MC", "WC")
FORECAST_COLUMNS = ROW_COLUMNS
DATE_COLUMNS = DATE_FIELDS
DECISION_COLUMNS = ("decision_id", "scenario", "end_customer", "project_code", "period", "status", "issues",
                    "source_refs")
SETTLED = {"READY", "NOT_DUE", "NO_AMOUNT"}


def _frame(records: list | None = None) -> pd.DataFrame:
    frame = pd.DataFrame(records or [], columns=FORECAST_COLUMNS).astype(object)
    return frame.where(frame.notna(), None) if len(frame) else frame


def _issue(code: str, message: str, *, severity: str = "ERROR", **context: Any) -> dict:
    return dict(code=code, message=message, severity=severity, blocking=severity == "ERROR", **context)


def resolve_closing(reader: Mapping, closing: date | str | None) -> date | None:
    """Mois de clôture forcé, sinon lu dans le préfixe des feuilles (``2608_`` -> 2026-08)."""
    value = closing if closing is not None else reader.get("metadata", {}).get("closing_month")
    if value is None or value == "":
        return None
    stamp = pd.Timestamp(value)
    return date(stamp.year, stamp.month, 1)


def generate_forecast(reader_result: Mapping[str, Any], referential: Referential | None = None, *,
                      closing: date | str | None = None, delays: tuple | None = None,
                      allow_incomplete: bool = True, horizon_end: date | None = None) -> dict[str, Any]:
    """Génère les scénarios présents en v6 et les sorties historiques en v2/saisie."""
    referential = referential or Referential()
    metadata = reader_result.get("metadata", {}) if isinstance(reader_result, Mapping) else {}
    # Les formats historiques gardent leurs sorties ; le format de référence exporte ses scénarios présents.
    codes = (scenario_table.ordered(metadata.get("scenarios") or [])
             if metadata.get("format") in {"v6", "manual_sections"} else list(SCENARIOS))
    result = {f"forecast_{s.lower()}": _frame() for s in codes}
    result.update(errors=[], warnings=[], decisions=pd.DataFrame(columns=DECISION_COLUMNS), metadata={
        "input_valid": False, "complete": False, "generated_rows": 0, "scenarios": {}, "scenario_codes": codes,
        "publication_mode": "ht" if allow_incomplete else "strict", "closing_month": None,
        "referential": referential.source_name,
    })
    if not isinstance(reader_result, Mapping):
        result["errors"].append(_issue("INVALID_INPUT", "Résultat mrr_reader attendu."))
        return result
    result["warnings"] = list(reader_result.get("warnings", []))
    if reader_result.get("errors") or not reader_result.get("metadata", {}).get("valid"):
        result["errors"] = list(reader_result.get("errors", [])) + [
            _issue("INVALID_INPUT", "Le MRR doit être validé avant génération.")]
        return result
    data = reader_result.get("data")
    if not isinstance(data, pd.DataFrame) or data.empty:
        result["warnings"].append(_issue("NO_DATA", "Aucune donnée à facturer.", severity="WARNING"))
        return result
    try:
        closing_month = resolve_closing(reader_result, closing)
    except (ValueError, TypeError):
        result["errors"].append(_issue("INVALID_CLOSING", f"Mois de clôture illisible : {closing!r}."))
        return result
    result["metadata"]["format"] = reader_result.get("metadata", {}).get("format") or "v2"
    if closing_month is None:
        # Jamais deviné : sans clôture forcée, lue dans les feuilles (v2) ou dans le nom du fichier, on bloque.
        result["errors"].append(_issue("CLOSING_UNKNOWN", "Mois de clôture inconnu : le préciser (paramètre ou interface) "
                                       "avant la génération."))
        return result
    result["metadata"].update(input_valid=True, source_sha256=reader_result.get("metadata", {}).get("source_sha256"),
                              closing_month=closing_month.isoformat())
    for issue in referential.issues:
        result["errors" if issue["severity"] == "ERROR" else "warnings"].append(
            _issue(issue["code"], issue["message"], severity=issue["severity"], sheet=issue.get("sheet"), row=issue.get("row")))
    publishable = {"READY", "INCOMPLETE"} if allow_incomplete else {"READY"}
    decisions = []
    for code, scenario in scenarios_from_reader(reader_result).items():
        rows, scenario_decisions, alerts = generate_scenario(scenario, closing_month, referential, delays=delays or ({}, None),
                                                        allow_incomplete=allow_incomplete, horizon_end=horizon_end)
        published = [row for row in rows if row["status"] in publishable]
        result[f"forecast_{code.lower()}"] = _frame(published)
        decisions.extend(scenario_decisions)
        counts = Counter(d["status"] for d in scenario_decisions)
        seen = set()
        for decision in scenario_decisions:
            for issue in decision["issues"]:
                if issue["message"] in seen:
                    continue
                seen.add(issue["message"])
                target = "errors" if issue["blocking"] else "warnings"
                result[target].append(_issue(issue["code"], issue["message"], severity=issue["severity"], scenario=code,
                                             source_refs=decision["source_refs"]))
        for issue in alerts:  # alertes récapitulatives du scénario (Deal status, référentiel v2 ignoré, conflits)
            if issue["message"] not in seen:
                seen.add(issue["message"])
                result["errors" if issue["blocking"] else "warnings"].append(
                    _issue(issue["code"], issue["message"], severity=issue["severity"], scenario=code))
        amount = sum((row["Base Amount Ex VAT"] for row in published), start=0)
        result["metadata"]["scenarios"][code] = dict(
            decisions=len(scenario_decisions), status_counts=dict(counts), generated_rows=len(published),
            total_ex_vat=amount, complete=all(d["status"] in SETTLED | publishable for d in scenario_decisions))
    for code in codes:
        result["metadata"]["scenarios"].setdefault(code, dict(decisions=0, status_counts={}, generated_rows=0,
                                                              total_ex_vat=0, complete=False))
    result["decisions"] = pd.DataFrame(decisions, columns=DECISION_COLUMNS)
    result["metadata"]["generated_rows"] = sum(len(result[f"forecast_{s.lower()}"]) for s in codes)
    # En v6, tous les scénarios présents sont requis. Les formats historiques
    # conservent BC/MC obligatoires et la sortie WC éventuellement vide.
    required_scenarios = codes if metadata.get("format") in {"v6", "manual_sections"} else ("BC", "MC")
    result["metadata"]["complete"] = bool(codes) and not result["errors"] and all(
        result["metadata"]["scenarios"][s]["complete"] for s in required_scenarios)
    return result
