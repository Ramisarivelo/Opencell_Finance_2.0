"""Comparaison annuelle de deux versions MRR, sans facturation ni effet de bord."""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Iterable
import pandas as pd
from .calculations import calculate_mrr
from .schema import MRRInputRow, OpeningConvention, as_rows

IMPACT_COLUMNS = [
    "Scénario", "Client", "Projet (code)", "Produit", "Année", "Mois observés", "Année complète", "Mois manquants", "Statut",
    "MRR décembre avant (€)", "MRR décembre après (€)", "Variation MRR décembre (€)", "ARR avant (€)", "ARR après (€)", "Variation ARR (€)",
    "Variation MRR mensuelle cumulée (€)", "New avant (€)", "New après (€)", "Impact New (€)", "Upsell avant (€)", "Upsell après (€)", "Impact Upsell (€)",
    "Downsell avant (€)", "Downsell après (€)", "Impact Downsell (€)", "Churn avant (€)", "Churn après (€)", "Impact Churn (€)",
]

@dataclass(frozen=True)
class ImpactResult:
    frame: pd.DataFrame
    issues: tuple[dict, ...]
    @property
    def valid(self):
        return not any(issue.get("blocking") for issue in self.issues)

def _issue(code, message, *, blocking=False, **context):
    return {"code": code, "message": message, "blocking": blocking, **context}

def _calculated(values, convention):
    try:
        rows = as_rows(values)
    except (TypeError, ValueError) as exc:
        return [], [_issue("INVALID_INPUT", str(exc), blocking=True)]
    result = calculate_mrr(rows, opening_convention=convention)
    issues = [_issue(issue.code, issue.message, blocking=issue.blocking,
                     scenario=issue.key[0] if issue.key else None, period=issue.period)
              for issue in result.issues]
    hard = [issue for issue in issues if issue["blocking"] and issue["code"] not in {"MISSING_PERIOD", "MISSING_MRR", "EMPTY_MRR"}]
    return result.rows, hard + [issue for issue in issues if not issue["blocking"]]

def _sum(rows, attribute):
    return sum((getattr(row, attribute) for row in rows), Decimal("0"))

def annual_impact(before_values: Iterable[MRRInputRow | dict], after_values: Iterable[MRRInputRow | dict], *,
                  opening_convention: OpeningConvention = OpeningConvention.NEW_CONTRACT) -> ImpactResult:
    """Compare deux versions par série et année sans remplacer les mois absents par zéro."""
    try:
        convention = OpeningConvention(opening_convention)
    except (TypeError, ValueError) as exc:
        return ImpactResult(pd.DataFrame(columns=IMPACT_COLUMNS), (_issue("INVALID_CONVENTION", str(exc), blocking=True),))
    before, before_issues = _calculated(before_values, convention)
    after, after_issues = _calculated(after_values, convention)
    issues = before_issues + after_issues
    if any(issue["blocking"] for issue in issues):
        return ImpactResult(pd.DataFrame(columns=IMPACT_COLUMNS), tuple(issues))
    before_keys = {(row.scenario, row.client, row.project_code, row.product) for row in before}
    after_keys = {(row.scenario, row.client, row.project_code, row.product) for row in after}
    records = []
    for key in sorted(before_keys | after_keys, key=str):
        before_series = [row for row in before if (row.scenario, row.client, row.project_code, row.product) == key]
        after_series = [row for row in after if (row.scenario, row.client, row.project_code, row.product) == key]
        whole_before, whole_after = not before_series, not after_series
        for year in sorted({row.period.year for row in before_series + after_series}):
            bp = {row.period: row for row in before_series if row.period.year == year}
            ap = {row.period: row for row in after_series if row.period.year == year}
            observed = sorted(set(bp) | set(ap))
            expected = {date(year, month, 1) for month in range(1, 13)}
            missing = sorted(expected - set(observed))
            common = sorted(set(bp) & set(ap))
            new_series, removed_series = whole_before and not whole_after, whole_after and not whole_before
            monthly_delta = sum((ap[p].mrr - bp[p].mrr for p in common), Decimal("0"))
            if new_series:
                monthly_delta += _sum(ap.values(), "mrr")
            elif removed_series:
                monthly_delta -= _sum(bp.values(), "mrr")
            if missing:
                issues.append(_issue("PARTIAL_YEAR", f"{key[1]} / {key[2]} / {key[3]} : mois manquants en {year}.", year=year))
            december = date(year, 12, 1)
            bdec = bp.get(december).mrr if december in bp else Decimal("0") if whole_before else None
            adec = ap.get(december).mrr if december in ap else Decimal("0") if whole_after else None
            delta_dec = None if bdec is None or adec is None else adec - bdec
            arr_before = None if bdec is None else bdec * 12
            arr_after = None if adec is None else adec * 12
            delta_arr = None if arr_before is None or arr_after is None else arr_after - arr_before
            status = "Nouvelle série" if new_series else "Série supprimée" if removed_series else "Comparaison partielle" if missing else "Comparée"
            if december not in bp or december not in ap:
                status += " — décembre absent"
            record = {"Scénario": key[0], "Client": key[1], "Projet (code)": key[2], "Produit": key[3], "Année": year,
                      "Mois observés": len(observed), "Année complète": not missing,
                      "Mois manquants": ", ".join(f"{p.month:02d}" for p in missing), "Statut": status,
                      "MRR décembre avant (€)": bdec, "MRR décembre après (€)": adec, "Variation MRR décembre (€)": delta_dec,
                      "ARR avant (€)": arr_before, "ARR après (€)": arr_after, "Variation ARR (€)": delta_arr,
                      "Variation MRR mensuelle cumulée (€)": monthly_delta}
            for label, attr in (("New", "new_mrr"), ("Upsell", "upsell"), ("Downsell", "downsell"), ("Churn", "churn")):
                old, new = _sum(before_series, attr), _sum(after_series, attr)
                record[f"{label} avant (€)"] = old
                record[f"{label} après (€)"] = new
                record[f"Impact {label} (€)"] = new - old
            records.append(record)
    frame = pd.DataFrame(records, columns=IMPACT_COLUMNS)
    if not frame.empty:
        frame = frame.sort_values(["Année", "Scénario", "Client", "Projet (code)", "Produit"]).reset_index(drop=True)
    return ImpactResult(frame, tuple(issues))

