"""Adaptateur explicite entre MRR Input 3.0 et le moteur de facturation existant.

Le moteur historique attend six blocs alignés par ligne MRR. Le module MRR Input
stocke une valeur de clôture par mois et calcule les mouvements ; cet adaptateur
reconstruit les blocs sans modifier le moteur ni réutiliser les formules Excel.
"""
from __future__ import annotations

from datetime import date
from hashlib import sha256
from typing import Iterable

import pandas as pd

from ..forecast_engine import ROLES
from .calculations import calculate_mrr
from .schema import MRRInputRow, OpeningConvention, normalize_vat
from .professional_services import ProfessionalServiceRow
from dataclasses import replace


def _month(value) -> date:
    normalized = value if isinstance(value, date) and not hasattr(value, "date") else pd.Timestamp(value).date()
    return date(normalized.year, normalized.month, 1)


def _rows_from_frames(grids: dict[str, pd.DataFrame]) -> list[MRRInputRow]:
    rows: list[MRRInputRow] = []
    required = ("Client", "Projet (code)", "Produit", "Fréquence", "Mois", "MRR (€)")
    for scenario, frame in grids.items():
        if frame is None or frame.empty:
            continue
        missing = [column for column in required if column not in frame.columns]
        if missing:
            raise ValueError(f"Colonnes MRR manquantes pour {scenario} : {', '.join(missing)}.")
        for record in frame.to_dict("records"):
            rows.append(MRRInputRow(
                scenario=str(scenario).upper(), client=record["Client"],
                project_code=record["Projet (code)"], product=record["Produit"],
                frequency=record["Fréquence"], period=record["Mois"], mrr=record["MRR (€)"], vat_percent=record.get("TVA (%)"),
            ))
    return rows


def _build_recap(calculated_rows: list, ps_rows=None) -> dict:
    """Construit un récapitulatif lisible pour un MRR Input transféré."""
    scenarios = {}
    labels = {"BC": "Board - Forecast (BC)", "SF": "Sales - Funnel (SF)", "MC": "Sales - Funnel (SF)"}
    ps_rows = ps_rows or []
    for code in sorted({row.scenario for row in calculated_rows + ps_rows}):
        rows = [row for row in calculated_rows if row.scenario == code]
        services = [row for row in ps_rows if row.scenario == code]
        latest = max(row.period for row in rows + services)
        current = [row for row in rows if row.period == latest]
        section = {
            "name": labels.get(code, code),
            "periods": {"ytd": {"label": "Mois de clôture (YTD)", "fiscal_year": latest.year}},
            "metrics": {
                "Net MRR": {"ytd": float(sum(row.mrr for row in current))},
                "Carry-over": {"ytd": float(sum(row.carry_over for row in rows))},
                "Churn": {"ytd": float(sum(row.churn for row in rows))},
                "Downsell": {"ytd": float(sum(row.downsell for row in rows))},
                "Upsell": {"ytd": float(sum(row.upsell for row in rows))},
                "New": {"ytd": float(sum(row.new_mrr for row in rows))},
            },
            "closing": latest.isoformat(),
        }
        scenarios[code] = section
        if services:
            section['metrics']['Professional services'] = {
                'ytd': float(sum(row.amount_ht for row in services if row.period == latest))}
            for year in sorted({row.period.year for row in services}):
                period_key = f'fy{year % 100:02d}'
                section['periods'][period_key] = {'label': f'Fin {year}', 'fiscal_year': year}
                section['metrics']['Professional services'][period_key] = float(
                    sum(row.amount_ht for row in services if row.period.year == year))
    return {"available": bool(scenarios), "sheet": "Recap", "scenarios": scenarios,
            "source": "MRR Input 3.0 — calcul de transfert"}


def build_billing_reader(grids: dict[str, pd.DataFrame], *, version_id: str | None = None,
                         source_hash: str | None = None, closing: date | str | None = None,
                         ps_rows=None, ps_mapping=None,
                         opening_convention: OpeningConvention = OpeningConvention.REFERENCE) -> dict:
    """Construit un reader compatible avec ``generate_forecast``.

    La fonction refuse les anomalies bloquantes avant tout transfert. Les valeurs
    des mouvements gardent leur signe métier : Downsell et Churn sont négatifs,
    tandis que New et Upsell sont positifs. Les champs contractuels absents du
    MRR Input restent ``None`` afin que le référentiel existant les complète ou
    signale leur absence.
    """
    rows = _rows_from_frames(grids)
    services, seen, targets = [], set(), {}
    for raw in ps_rows or []:
        row = (raw if isinstance(raw, ProfessionalServiceRow) else ProfessionalServiceRow(**raw)).normalized()
        target = (ps_mapping or {}).get(row.scenario) or row.target_scenario or row.scenario
        target = 'SF' if target == 'MC' else target
        if target not in ('BC', 'SF'):
            raise ValueError(f'PS : associez le scénario {row.scenario} à BC ou SF avant le transfert.')
        if target in targets and targets[target] != row.scenario:
            raise ValueError('Deux scénarios PS ne peuvent pas être fusionnés pour la facturation.')
        targets[target] = row.scenario
        row = replace(row, scenario=target, target_scenario=target)
        if not row.project_code or not row.product:
            raise ValueError(f'PS : projet et produit requis pour facturer {row.client}.')
        if row.key in seen:
            raise ValueError('Observation PS dupliquée après correspondance des scénarios.')
        seen.add(row.key)
        services.append(row)
    recurring_keys = {(r.scenario, r.client, r.project_code, r.product, _month(r.period)) for r in rows}
    if seen & recurring_keys:
        raise ValueError('Même prestation présente dans le MRR et les PS : corriger le double comptage.')
    if not rows and not services:
        raise ValueError("Le MRR Input ne contient aucune ligne à transférer.")
    result = calculate_mrr(rows, opening_convention=opening_convention)
    if result.blocking_issues:
        messages = "; ".join(issue.message for issue in result.blocking_issues[:5])
        suffix = "" if len(result.blocking_issues) <= 5 else " …"
        raise ValueError(f"Le transfert est bloqué par les contrôles MRR : {messages}{suffix}")
    by_key = {(row.scenario, row.client, row.project_code, row.product, _month(row.period)): row
              for row in result.rows}
    if not by_key and not services:
        raise ValueError("Aucune ligne calculée n'est disponible pour la facturation.")

    vat_by_key = {(r.scenario, r.client, r.project_code, r.product, _month(r.period)): normalize_vat(r.vat_percent) for r in rows}
    records = []
    line_numbers: dict[str, int] = {}
    for scenario in sorted({row.scenario for row in result.rows}):
        scenario_rows = sorted((row for row in result.rows if row.scenario == scenario),
                               key=lambda row: (row.client, row.project_code, row.product, _month(row.period)))
        identity_order = {}
        for calculated in scenario_rows:
            identity = (calculated.client, calculated.project_code, calculated.product)
            line_number = identity_order.setdefault(identity, len(identity_order) + 1)
            period = _month(calculated.period)
            # SF est le code canonique du MRR Input. Les lecteurs historiques
            # restent compatibles avec MC lorsqu'il est présent dans un ancien fichier.
            engine_scenario = scenario
            sheet = "Board - Forecast" if scenario == "BC" else "Sales - Funnel" if scenario == "SF" else f"MRR - {scenario}"
            source_key = "|".join((scenario, *map(str, identity), period.isoformat()))
            source_prefix = f"mrr-input:{version_id or 'draft'}:{sha256(source_key.encode()).hexdigest()[:16]}"
            values = {
                "Opening": calculated.previous_mrr,
                "Churn": calculated.churn,
                "Downsell": calculated.downsell,
                "Upsell": calculated.upsell,
                "New": calculated.new_mrr,
                "Closing": calculated.mrr,
            }
            for role in ROLES:
                records.append({
                    "scenario": engine_scenario,
                    "end_customer": calculated.client,
                    "project_code": calculated.project_code,
                    "project_name": None,
                    "revenue_subcategory": calculated.product,
                    "revenue_category": "Licensing",
                    "deal_status": None,
                    "billing_mode": calculated.frequency,
                    "mrr_vat_percent": vat_by_key.get((scenario, *identity, period)),
                    "annual_renewal_date": None,
                    "billing_start_date": None,
                    "period": period,
                    "period_raw": period,
                    "source_block": role,
                    "amount": float(values[role]),
                    "amount_raw": str(values[role]),
                    "source_sheet": sheet,
                    "source_row": line_number,
                    "source_id": f"{source_prefix}:{role}",
                    "source_cell": f"{sheet}!{role}:{line_number}",
                    "source_column": role,
                    "source_formula": None,
                    "line_number": line_number,
                    "row_key": f"{engine_scenario}:{line_number}",
                    "start_date": None,
                })
        line_numbers[scenario] = len(identity_order)
    ps_identities = {}
    for row in services:
        identity = (row.scenario, row.client, row.project_code, row.product)
        line_number = ps_identities.setdefault(identity, len(ps_identities) + 1)
        source_id = 'ps-input:' + sha256(repr(row.key).encode()).hexdigest()[:20]
        records.append(dict(scenario=row.scenario, end_customer=row.client,
            project_code=row.project_code, project_name=None, revenue_subcategory=row.product,
            revenue_category='Professional Services', deal_status=None, billing_mode=None,
            mrr_vat_percent=row.vat_percent, annual_renewal_date=None, billing_start_date=None,
            period=row.period, period_raw=row.period, source_block='Professional Services',
            amount=float(row.amount_ht), amount_raw=str(row.amount_ht),
            source_sheet=row.source_sheet or 'Professional Services', source_row=line_number,
            source_id=source_id, source_cell=row.source_cell or f'PS:{line_number}',
            source_column='Montant HT (€)', source_formula=None, line_number=line_number,
            row_key=f'{row.scenario}:PS:{line_number}', start_date=None))
    data = pd.DataFrame(records)
    cutoff = None if closing in (None, "") else _month(closing)
    digest = source_hash or sha256(data.to_json(date_format="iso", orient="records").encode()).hexdigest()
    return {
        "data": data,
        "raw_data": rows,
        "errors": [],
        "warnings": [{"code": "MISSING_CONTRACT_FIELDS",
                      "message": "Les champs projet, statut commercial et dates d'ancrage sont laissés au référentiel.",
                      "severity": "WARNING", "blocking": False}],
        "metadata": {
            "format": "manual_sections", "valid": True, "source_sha256": digest,
            "source_version_id": version_id, "opening_convention": opening_convention.value,
            "scenarios": sorted(set(data.scenario)),
            "ps_observations": len(services),
            "scenario_labels": {"BC": "Board - Forecast (BC)", "SF": "Sales - Funnel (SF)",
                                "MC": "Sales - Funnel (SF)"},
            "closing_month": cutoff.isoformat() if cutoff else None,
            "closing_source": "MRR Input 3.0" if cutoff else None,
            "transfer": "mrr_input_to_billing_adapter_v1",
            "line_counts": line_numbers,
        },
        "recap": _build_recap(result.rows, services),
        "calculated_rows": result.rows,
    }


def build_billing_reader_from_rows(rows: Iterable[MRRInputRow], **kwargs) -> dict:
    """Variante testable sans pandas grids UI."""
    frames: dict[str, list[dict]] = {}
    for row in rows:
        frames.setdefault(row.scenario, []).append({
            "Client": row.client, "Projet (code)": row.project_code, "Produit": row.product,
            "Fréquence": row.frequency, "Mois": row.period, "MRR (€)": row.mrr, "TVA (%)": row.vat_percent,
        })
    return build_billing_reader({scenario: pd.DataFrame(values) for scenario, values in frames.items()}, **kwargs)
