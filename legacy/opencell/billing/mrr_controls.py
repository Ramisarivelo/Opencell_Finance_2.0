"""Contrôles de cohérence du MRR et du Forecast généré (utilisés par le lecteur et les tests).

Chaque fonction renvoie la liste des écarts constatés (vide = contrôle réussi).
Tolérance d'un centime : les montants du MRR sont des résultats de formules Excel.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from typing import Mapping

import pandas as pd

from .referential import frequency

RESIDUAL = Decimal("1")
MOVEMENTS = ("Churn", "Downsell", "Upsell", "New")
TRANSFER_WINDOW = 12

TOLERANCE = Decimal("0.01")


def _d(value) -> Decimal:
    if value is None or (isinstance(value, float) and value != value) or value is pd.NA:
        return Decimal(0)
    return value if isinstance(value, Decimal) else Decimal(str(value))


def _month(value) -> date:
    stamp = pd.Timestamp(value)
    return date(stamp.year, stamp.month, 1)


def _licensing(reader: Mapping, scenario: str) -> dict:
    """{clé de ligne: {rôle: {mois: montant}}} des blocs licences.

    Clé de ligne : ``row_key`` du format v6 (le n° de ligne, suffixé « #2 »… s'il est répété), sinon la
    ligne source du format v2.
    """
    data = reader["data"]
    subset = data.loc[(data["scenario"] == scenario) & (data["revenue_category"] == "Licensing")]
    by_key = subset["row_key"].notna().any()
    lines = defaultdict(lambda: defaultdict(dict))
    for record in subset.itertuples(index=False):
        key = line_key(record.row_key) if by_key else int(record.source_row)
        lines[key][record.source_block][_month(record.period)] = _d(record.amount)
    return lines


def rollforward(reader: Mapping, scenario: str, start: date | None = None) -> list[dict]:
    """Opening + mouvements = Closing et Opening = Closing du mois précédent, à partir de ``start``."""
    gaps = []
    for number, roles in _licensing(reader, scenario).items():
        months = sorted(roles.get("Closing", {}))
        for previous, month in zip([None] + months, months):
            if start is not None and month < start:
                continue
            opening = roles.get("Opening", {}).get(month, Decimal(0))
            moves = sum((roles.get(r, {}).get(month, Decimal(0)) for r in ("Churn", "Downsell", "Upsell", "New")), Decimal(0))
            closing = roles["Closing"][month]
            if abs(opening + moves - closing) > TOLERANCE:
                gaps.append(dict(line=number, month=month, check="opening+mouvements≠closing",
                                 gap=opening + moves - closing))
            if previous is not None and abs(opening - roles["Closing"][previous]) > TOLERANCE:
                gaps.append(dict(line=number, month=month, check="opening≠closing(m-1)",
                                 gap=opening - roles["Closing"][previous]))
    return gaps


def summary_closing(reader: Mapping, scenario: str, start: date | None = None) -> list[dict]:
    """Somme des Closing détaillés = ligne Closing MRR de la synthèse, pour chaque mois dès ``start``."""
    controls = (reader.get("controls") or {}).get(scenario) or {}
    summary = controls.get("summary_closing")
    if summary is None:
        return [dict(check="synthèse absente")]
    totals = defaultdict(Decimal)
    for roles in _licensing(reader, scenario).values():
        for month, amount in roles.get("Closing", {}).items():
            totals[month] += amount
    gaps = []
    for period, expected in summary.items():
        month = _month(period)
        if start is not None and month < start:
            continue
        if abs(totals[month] - _d(expected)) > TOLERANCE:
            gaps.append(dict(month=month, detail=totals[month], summary=_d(expected), gap=totals[month] - _d(expected)))
    return gaps


def _services_by_month(reader: Mapping, scenario: str) -> tuple[dict, dict]:
    data = reader["data"]
    subset = data.loc[(data["scenario"] == scenario) & (data["revenue_category"] == "Professional Services")]
    total, by_customer = defaultdict(Decimal), defaultdict(lambda: defaultdict(Decimal))
    for record in subset.itertuples(index=False):
        month = _month(record.period)
        total[month] += _d(record.amount)
        by_customer[str(record.end_customer).strip().casefold()][month] += _d(record.amount)
    return total, by_customer


def services_total(reader: Mapping, scenario: str) -> list[dict]:
    """Somme des lignes de services = ligne Total de NON RECURRING REVENUE."""
    expected = ((reader.get("controls") or {}).get(scenario) or {}).get("services_total")
    if expected is None:
        return [dict(check="total des services absent")]
    total, _ = _services_by_month(reader, scenario)
    return [dict(month=_month(p), lines=total[_month(p)], total=_d(v), gap=total[_month(p)] - _d(v))
            for p, v in expected.items() if abs(total[_month(p)] - _d(v)) > TOLERANCE]


def customer_revenue(reader: Mapping, scenario: str) -> list[dict]:
    """REVENUE BY CUSTOMER = licences + services ; licences = Closing détaillés ; services = lignes NRR."""
    controls = (reader.get("controls") or {}).get(scenario) or {}
    if not controls.get("customers"):
        return [dict(check="REVENUE BY CUSTOMER absent")]
    closing = defaultdict(lambda: defaultdict(Decimal))
    data = reader["data"]
    subset = data.loc[(data["scenario"] == scenario) & (data["source_block"] == "Closing")]
    for record in subset.itertuples(index=False):
        closing[str(record.end_customer).strip().casefold()][_month(record.period)] += _d(record.amount)
    _, services = _services_by_month(reader, scenario)
    licensing = {k.casefold(): v for k, v in controls.get("customer_licensing", {}).items()}
    service_rows = {k.casefold(): v for k, v in controls.get("customer_services", {}).items()}
    gaps = []
    for name, series in controls["customers"].items():
        key = name.casefold()
        for period, total in series.items():
            month = _month(period)
            lic = _d(licensing.get(key, {}).get(period))
            ps = _d(service_rows.get(key, {}).get(period))
            for check, left, right in (("total≠licences+services", _d(total), lic + ps),
                                       ("licences≠Closing détaillés", lic, closing[key][month]),
                                       ("services≠lignes NRR", ps, services[key][month])):
                if abs(left - right) > TOLERANCE:
                    gaps.append(dict(customer=name, month=month, check=check, gap=left - right))
    return gaps


def generated_services(forecast: Mapping, reader: Mapping, scenario: str) -> list[dict]:
    """Services générés = ligne Total de NON RECURRING REVENUE, pour chaque mois après la clôture."""
    closing = forecast["metadata"].get("closing_month")
    expected = ((reader.get("controls") or {}).get(scenario) or {}).get("services_total") or {}
    frame = forecast[f"forecast_{scenario.lower()}"]
    generated = defaultdict(Decimal)
    for row in frame.loc[frame["Revenue category"] == "Services"].to_dict("records"):
        generated[_month(row["Period start date"])] += _d(row["Base Amount Ex VAT"])
    return [dict(month=_month(p), generated=generated[_month(p)], total=_d(v), gap=generated[_month(p)] - _d(v))
            for p, v in expected.items()
            if closing and _month(p) > _month(closing) and abs(generated[_month(p)] - _d(v)) > TOLERANCE]


def _add_months(day: date, count: int) -> date:
    year, month = divmod(day.month - 1 + count, 12)
    return date(day.year + year, month + 1, 1)


def coverage(forecast: Mapping, reader: Mapping, scenario: str) -> dict:
    """Montant facturé étalé sur la période couverte (montant / N) = Closing MRR, ligne par ligne.

    Renvoie ``gaps`` (écarts), ``already_billed`` (mois couverts par une facture antérieure
    à la clôture, donc absents du Forecast) et ``checked`` (nombre de cellules contrôlées).
    """
    closing = _month(forecast["metadata"]["closing_month"])
    lines = _licensing(reader, scenario)
    spread = defaultdict(Decimal)
    regimes = defaultdict(set)   # n° de ligne -> {(nombre de mois, mois d'ancrage)}
    frame = forecast[f"forecast_{scenario.lower()}"]
    for row in frame.loc[frame["Revenue category"] != "Services"].to_dict("records"):
        refs = [r for r in row["source_refs"] if r.get("role") == "Closing"]
        if not refs or refs[0].get("line") is None:
            continue
        number = refs[0]["line"]
        start = _month(row["Period start date"])
        end = row["Period end date"] + timedelta(days=1)
        count = (end.year - start.year) * 12 + end.month - start.month or 1
        if count > 1 and row.get("anchor_date"):
            regimes[number].add((count, _month(row["anchor_date"])))
        for i in range(count):
            spread[(number, _add_months(start, i))] += _d(row["Base Amount Ex VAT"]) / count

    def covered_before_closing(number, month):
        """Vrai si une facture périodique émise au plus tard à la clôture couvre ``month``."""
        for count, anchor in regimes.get(number, ()):
            offset = ((month.year - anchor.year) * 12 + month.month - anchor.month) % count
            start = _add_months(month, -offset)
            if start <= closing:
                return True
        return False

    gaps, already = [], []
    checked = 0
    for number, roles in lines.items():
        for month, amount in roles.get("Closing", {}).items():
            if month <= closing:
                continue
            checked += 1
            billed = spread.get((number, month), Decimal(0))
            if abs(billed - amount) <= TOLERANCE:
                continue
            if billed == 0 and covered_before_closing(number, month):
                already.append(dict(line=number, month=month, mrr=amount))
            else:
                gaps.append(dict(line=number, month=month, billed=billed, mrr=amount, gap=billed - amount))
    return dict(gaps=gaps, already_billed=already, checked=checked)


def line_key(value):
    """Clé de ligne MRR v6 : entier (54) ou texte pour un n° répété (« 54#2 »)."""
    if isinstance(value, str):
        return int(value) if value.isdigit() else value
    return int(value)



def _money(amount) -> str:
    """Montant au format français (« 7 500 », « 7 500,50 »)."""
    text = f"{_d(amount).quantize(TOLERANCE):,.2f}".replace(",", " ").replace(".", ",")
    return text[:-3] if text.endswith(",00") else text



def _licensing_lines(reader: Mapping, scenario: str) -> list[dict]:
    """Lignes de licence du format de référence : identité, cellule Closing et mouvements par mois."""
    data = reader["data"]
    subset = data.loc[(data["scenario"] == scenario) & (data["revenue_category"] == "Licensing")]
    if subset.empty or not subset["row_key"].notna().any():
        return []
    lines: dict = {}
    for record in subset.itertuples(index=False):
        key = line_key(record.row_key)
        line = lines.setdefault(key, dict(
            key=key, number=int(record.line_number), customer=str(record.end_customer), code=record.project_code,
            sub=record.revenue_subcategory, mode=record.billing_mode, start=record.start_date, sheet=record.source_sheet,
            row=None, closing={}, movements={m: {} for m in MOVEMENTS}))
        month = _month(record.period)
        if record.source_block == "Closing":
            line["closing"][month] = _d(record.amount)
            line["row"] = int(record.source_row)
        elif record.source_block in MOVEMENTS:
            line["movements"][record.source_block][month] = (_d(record.amount), record.source_cell)
    return list(lines.values())



def _describe(line: dict) -> str:
    return f"n°{line['number']} ({line['sub']})"



def missing_start_dates(reader: Mapping, scenario: str) -> list[tuple]:
    """Lignes non mensuelles facturées sans Start date : (feuille, ligne, message)."""
    found = []
    for line in _licensing_lines(reader, scenario):
        count = frequency(line["mode"])
        if count is None or count <= 1 or not pd.isna(line["start"]):
            continue
        if not any(abs(v) >= RESIDUAL for v in line["closing"].values()):
            continue
        found.append((line["sheet"], line["row"],
                      f"Ligne n°{line['number']} {line['customer']} / {line['code']} / {line['sub']} ({line['mode']}) : "
                      "Start date absente dans le MRR ; à compléter (à défaut, régime du référentiel ou 1er mois de MRR)."))
    return found



def probable_duplicates(reader: Mapping, scenario: str) -> list[tuple]:
    """Deux lignes d'un même client et d'un même code avec le même mouvement, du même montant, le même mois."""
    groups = defaultdict(list)
    for line in _licensing_lines(reader, scenario):
        groups[(line["customer"].strip().casefold(), str(line["code"]).strip().casefold())].append(line)
    found = []
    for lines in groups.values():
        if len(lines) < 2:
            continue
        for role in MOVEMENTS:
            same = defaultdict(list)   # (mois, montant) -> [(ligne, cellule)]
            for line in lines:
                for month, (amount, cell) in line["movements"][role].items():
                    if abs(amount) >= RESIDUAL:
                        same[(month, amount)].append((line, cell))
            for (month, amount), entries in sorted(same.items(), key=lambda item: (item[0][0], item[0][1])):
                if len(entries) > 1:
                    first = entries[0][0]
                    names = " et ".join(f"{_describe(line)} {cell}" for line, cell in entries)
                    found.append((first["sheet"], first["row"],
                                  f"{first['customer']} / {first['code']} : les lignes {names} portent le même mouvement "
                                  f"{role} de {_money(amount)} € en {month:%m/%Y} : doublon probable de saisie."))
    return found



def temporary_transfers(reader: Mapping, scenario: str) -> list[tuple]:
    """Mouvement +X puis -X sur une même ligne, repris à l'identique (ou en miroir) sur une autre ligne du client."""
    by_customer = defaultdict(list)
    lines = _licensing_lines(reader, scenario)
    for line in lines:
        net = {}
        for role in MOVEMENTS:
            for month, (amount, _) in line["movements"][role].items():
                net[month] = net.get(month, Decimal(0)) + amount
        line["net"] = {m: v for m, v in net.items() if abs(v) >= RESIDUAL}
        by_customer[line["customer"].strip().casefold()].append(line)
    found, seen = [], set()
    for group in by_customer.values():
        for line in group:
            months = sorted(line["net"])
            for index, first in enumerate(months):
                amount = line["net"][first]
                second = next((m for m in months[index + 1:] if line["net"][m] == -amount
                               and (m.year - first.year) * 12 + m.month - first.month <= TRANSFER_WINDOW), None)
                if second is None:
                    continue
                for other in group:
                    if other is line or abs(other["net"].get(first, Decimal(0))) != abs(amount) \
                            or other["net"].get(second) != -other["net"][first]:
                        continue
                    key = (frozenset((line["key"], other["key"])), first, second, abs(amount))
                    if key in seen:
                        continue
                    seen.add(key)
                    sign = "+" if amount > 0 else "-"
                    mirror = "à l'identique" if other["net"][first] == amount else "en miroir"
                    found.append((line["sheet"], line["row"],
                                  f"{line['customer']} : mouvement {sign}{_money(abs(amount))} € en {first:%m/%Y} puis "
                                  f"{'-' if sign == '+' else '+'}{_money(abs(amount))} € en {second:%m/%Y} sur la ligne "
                                  f"{_describe(line)} {line['code']}, repris {mirror} sur la ligne {_describe(other)} "
                                  f"{other['code']} : transfert temporaire ou saisie en double à vérifier."))
    return found

