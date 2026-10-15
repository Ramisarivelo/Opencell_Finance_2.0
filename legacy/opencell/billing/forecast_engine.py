"""Moteur de facturation prévisionnelle : MRR -> lignes au format Forecast.xlsx.

Règles (validées sur le Forecast saisi à la main, clôture 08/2026) :

Licensing, une ligne MRR = client x deal status x code projet x sous-catégorie x mode
  * Montant du mois = Closing MRR de la ligne.
  * Sales status par exercice civil N : Carry-over = Closing de décembre N-1 (plus les
    reclassements internes de l'exercice) ; New / Upsell / Downsell / Churn = cumul, de
    janvier N au mois facturé, des mouvements réels du bloc correspondant. La somme des
    statuts redonne le Closing du mois.
  * Reclassement : un mouvement qui se compense entre lignes d'un même client, pour un
    même type et un même mois, n'est pas un mouvement commercial et reste en Carry-over.
    Le net est porté par la ligne dont le mouvement est le plus proche du net.
  * Régime (mode + ancrage), par priorité : onglet Facturation du référentiel > colonne
    « Billing start date » > « Annual renewal date » > 1er mois de MRR (alerte).
    Régimes successifs (« À partir du ») : avant le premier régime daté, la ligne suit
    son mode MRR. « MRR concerné » : seule cette part suit le mode, le reste est mensuel.
  * Monthly : facture le 1er du mois. Quarterly / Semi-annual / Annual (N = 3/6/12) :
    facture d'avance de N x MRR, les mois alignés sur l'ancrage, au jour de l'ancrage.
    Fin de période = début + N mois - 1 jour.
Professional services : mensuel ; code long et projet issus de l'onglet Services.
Lignes Hors MRR du référentiel : mensuelles.
MRR v6 : même moteur ; blocs rapprochés par n° de ligne ; ancrage = Start date de la v6 >
régime du référentiel (Format = v6, lignes sans Start date seulement) > 1er mois de MRR
(alerte « Start date à compléter dans la v6 ») ; services par ligne (Project Code et
sous-catégorie de la ligne) ; sous-catégories v6 = nomenclature de référence ; Deal status
lu dans le référentiel, sinon laissé vide avec une alerte récapitulative ; résidus
(|MRR| < 1 €) générés avec alerte.
Invoice date = Accrual date = Period start date ; Date payment expected = Invoice date
+ délai client du référentiel (à défaut : délai historique fourni, avec alerte).
Seules les périodes postérieures au mois de clôture sont générées.

Aucune TVA, aucun client facturé ni délai n'est inventé : l'absence produit une alerte
(mode HT, ligne INCOMPLETE) ou un blocage (mode strict, ligne BLOCKED).
"""
from __future__ import annotations

import calendar
from collections import defaultdict
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from hashlib import sha256
from typing import Any, Mapping

import pandas as pd

from . import scenarios as scenario_table
from .mrr_controls import line_key
from .referential import Referential, Regime, frequency, norm

MOVEMENTS = ("Churn", "Downsell", "Upsell", "New")
ROLES = ("Opening", *MOVEMENTS, "Closing")
EPS = Decimal("0.005")
CENT = Decimal("0.01")
ZERO = Decimal(0)
FIRST_MONTH_ORIGIN = "1er mois de MRR"
START_DATE_ORIGIN = "Start date (MRR v6)"
RESIDUAL = Decimal("1")
OUTPUT_COLUMNS = (
    "End customer", "Billable customer", "Short code", "Long code", "Project", "TransType", "Invoice ID",
    "VAT rate", "Invoice Line ID", "Source", "Revenue category", "Revenue sub-category", "Invoice date",
    "Accrual date", "Period start date", "Period end date", "Payment terms", "Due date", "Payment status",
    "Date paid", "Date payment expected", "Bad debt status", "Bad debt transfer date", "Currency",
    "Base Amount Ex VAT", "Amount Inc VAT", "Amount VAT", "Deal status", "Sales status", "Note",
)
TECHNICAL_COLUMNS = ("scenario", "decision_id", "status", "alerts", "billing_mode", "anchor_date", "anchor_origin",
                     "source_refs")
ROW_COLUMNS = OUTPUT_COLUMNS + TECHNICAL_COLUMNS
DATE_FIELDS = ("Invoice ID", "Invoice date", "Accrual date", "Period start date", "Period end date",
               "Date payment expected")
AMOUNT_FIELDS = ("VAT rate", "Base Amount Ex VAT", "Amount Inc VAT", "Amount VAT")
STATUSES = ("READY", "INCOMPLETE", "BLOCKED", "NOT_DUE", "NO_AMOUNT")


# --------------------------------------------------------------------------- modèle

@dataclass
class MrrLine:
    """Ligne détaillée du MRR, avec ses six blocs et ses cellules Closing."""
    scenario: str
    sheet: str
    row: int
    customer: str
    deal_status: str | None
    project_code: str | None
    project_name: str | None
    sub_category: str | None
    billing_mode: str | None
    renewal_date: date | None = None
    billing_start_date: date | None = None
    closing: dict = field(default_factory=dict)      # mois -> Decimal
    opening: dict = field(default_factory=dict)
    movements: dict = field(default_factory=dict)    # type -> {mois -> Decimal}
    cells: dict = field(default_factory=dict)        # mois -> {rôle: (source_id, cellule, ligne)}
    line_number: int | None = None                   # n° de ligne du MRR v6
    start_date: date | None = None                   # Start date du MRR v6
    fmt: str = "v2"
    line_key: int | str | None = None                # clé unique : le n° de ligne, suffixé « #2 » s'il est répété

    vat_by_month: dict = field(default_factory=dict)  # TVA explicite MRR Input, par mois

    def __post_init__(self):
        if self.line_key is None:
            self.line_key = self.line_number


@dataclass
class ServiceLine:
    """Ligne de Professional services : un client (v2) ou une ligne NON RECURRING (v6)."""
    customer: str
    values: dict = field(default_factory=dict)       # mois -> (Decimal, référence)
    project_code: str | None = None
    project_name: str | None = None
    sub_category: str | None = None
    key: str | None = None
    vat_by_month: dict = field(default_factory=dict)


@dataclass
class ScenarioData:
    code: str
    sheet: str
    months: list
    lines: list
    services: list = field(default_factory=list)     # [ServiceLine] ; un dict client -> valeurs est accepté (v2)
    fmt: str = "v2"

    def __post_init__(self):
        if isinstance(self.services, dict):
            self.services = [ServiceLine(customer=name, values=values) for name, values in self.services.items()]


# --------------------------------------------------------------------------- utilitaires

def add_months(day: date, count: int) -> date:
    year, month = divmod(day.month - 1 + count, 12)
    year += day.year
    return date(year, month + 1, min(day.day, calendar.monthrange(year, month + 1)[1]))


def month_index(day: date) -> int:
    return day.year * 12 + day.month - 1


def month_start(day: date) -> date:
    return date(day.year, day.month, 1)


def cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def to_decimal(value: Any) -> Decimal:
    if value is None or (isinstance(value, float) and value != value) or value is pd.NA:
        return ZERO
    return value if isinstance(value, Decimal) else Decimal(str(value))


def _as_date(value: Any) -> date | None:
    if value is None or value is pd.NaT or (isinstance(value, float) and value != value):
        return None
    if isinstance(value, pd.Timestamp):
        return None if pd.isna(value) else value.date()
    if isinstance(value, datetime):
        return value.date()
    return value if isinstance(value, date) else None


def _text(value: Any) -> str | None:
    if value is None or (isinstance(value, float) and value != value) or value is pd.NA:
        return None
    text = str(value).strip()
    return text or None


def _issue(code: str, message: str, *, blocking: bool = False, scenario: str | None = None,
           refs: tuple = (), severity: str | None = None) -> dict:
    return dict(code=code, message=message, blocking=blocking, scenario=scenario,
                severity=severity or ("ERROR" if blocking else "WARNING"), source_refs=refs)


# --------------------------------------------------------------------------- lecture

def scenarios_from_reader(reader: Mapping) -> dict[str, ScenarioData]:
    """Reconstruit les lignes MRR (six blocs alignés) et les services depuis ``load_mrr``."""
    data = reader["data"]
    fmt = (reader.get("metadata") or {}).get("format") or "v2"
    out = {}
    for code in scenario_table.ordered(data["scenario"].dropna().unique()):
        subset = data.loc[data["scenario"] == code]
        if subset.empty:
            continue
        months = sorted({_as_date(p) for p in subset["period"].dropna()})
        sheet = str(subset["source_sheet"].iloc[0])
        lines, services = [], {}
        licensing = subset.loc[subset["revenue_category"] == "Licensing"]
        by_block = {role: [] for role in ROLES}
        for (row, block), group in licensing.groupby(["source_row", "source_block"], sort=True):
            if block in by_block:
                by_block[block].append((int(row), group))
        if fmt == "v6":
            # Blocs rapprochés par clé de ligne (n° de la colonne B, « 54#2 » s'il est répété), déjà contrôlés
            # par le lecteur ; l'ordre est celui du bloc Closing.
            numbered = {role: {line_key(group["row_key"].iloc[0]): (row, group) for row, group in blocks}
                        for role, blocks in by_block.items()}
            order = list(numbered["Closing"])
            block_for = lambda role, index: numbered[role].get(order[index])
        else:
            block_for = lambda role, index: by_block[role][index] if index < len(by_block[role]) else None
        for index, (row, closing_group) in enumerate(
                [numbered["Closing"][n] for n in order] if fmt == "v6" else by_block["Closing"]):
            first = closing_group.iloc[0]
            line = MrrLine(scenario=code, sheet=sheet, row=row, customer=_text(first["end_customer"]) or "",
                           deal_status=_text(first["deal_status"]), project_code=_text(first["project_code"]),
                           project_name=_text(first["project_name"]), sub_category=_text(first["revenue_subcategory"]),
                           billing_mode=_text(first["billing_mode"]), renewal_date=_as_date(first["annual_renewal_date"]),
                           billing_start_date=_as_date(first.get("billing_start_date")),
                           line_number=int(first["line_number"]) if fmt == "v6" else None,
                           start_date=_as_date(first.get("start_date")), fmt=fmt,
                           line_key=line_key(first["row_key"]) if fmt == "v6" else None)
            for role in ROLES:
                found = block_for(role, index)
                if found is None:
                    continue  # alignement déjà contrôlé par le lecteur
                block_row, group = found
                values = {}
                for record in group.itertuples(index=False):
                    month = _as_date(record.period)
                    if month is None:
                        continue
                    if role == "Closing" and (reader.get("metadata") or {}).get("transfer") == "mrr_input_to_billing_adapter_v1":
                        from .mrr_input.schema import normalize_vat
                        explicit_vat = normalize_vat(getattr(record, "mrr_vat_percent", None))
                        if explicit_vat is not None:
                            line.vat_by_month[month] = explicit_vat / Decimal('100')
                    values[month] = to_decimal(record.amount)
                    line.cells.setdefault(month, {})[role] = (record.source_id, record.source_cell, block_row)
                if role == "Closing":
                    line.closing = values
                elif role == "Opening":
                    line.opening = values
                else:
                    line.movements[role] = values
            for month in months:
                line.closing.setdefault(month, ZERO)
                line.opening.setdefault(month, ZERO)
                for movement in MOVEMENTS:
                    line.movements.setdefault(movement, {}).setdefault(month, ZERO)
            lines.append(line)
        for record in subset.loc[subset["revenue_category"] == "Professional Services"].itertuples(index=False):
            month = _as_date(record.period)
            customer = _text(record.end_customer)
            if month is None or customer is None:
                continue
            key = _text(getattr(record, "row_key", None)) if fmt in ("v6", "manual_sections") else customer
            service = services.setdefault(key, ServiceLine(
                customer=customer, key=key, project_code=_text(record.project_code) if fmt in ("v6", "manual_sections") else None,
                project_name=_text(record.project_name) if fmt in ("v6", "manual_sections") else None,
                sub_category=_text(record.revenue_subcategory) if fmt in ("v6", "manual_sections") else None))
            if (reader.get('metadata') or {}).get('transfer') == 'mrr_input_to_billing_adapter_v1':
                from .mrr_input.schema import normalize_vat
                rate = normalize_vat(getattr(record, 'mrr_vat_percent', None))
                if rate is not None:
                    service.vat_by_month[month] = rate / Decimal('100')
            service.values[month] = (to_decimal(record.amount),
                                     dict(source_id=record.source_id, sheet=record.source_sheet,
                                          row=int(record.source_row), cell=record.source_cell,
                                          role="Professional Services"))
        out[code] = ScenarioData(code=code, sheet=sheet, months=months, lines=lines, services=list(services.values()),
                                 fmt=fmt)
    return out


# --------------------------------------------------------------------------- statuts

def real_movements(lines: list, months: list) -> dict:
    """Sépare mouvements réels et reclassements internes (compensés au sein d'un client).

    Renvoie {id(ligne): {"real": {type: {mois: montant}}, "remap": {mois: montant}}}.
    """
    out = {id(line): {"real": {t: defaultdict(Decimal) for t in MOVEMENTS}, "remap": defaultdict(Decimal)}
           for line in lines}
    by_customer = defaultdict(list)
    for line in lines:
        by_customer[norm(line.customer)].append(line)
    for group in by_customer.values():
        for movement in MOVEMENTS:
            for month in months:
                values = [(line, line.movements[movement].get(month, ZERO)) for line in group]
                values = [(line, v) for line, v in values if abs(v) > EPS]
                if not values:
                    continue
                net = sum((v for _, v in values), ZERO)
                sign = 1 if net >= 0 else -1
                same = sorted([x for x in values if x[1] * sign > 0], key=lambda x: abs(x[1] - net))
                remaining = abs(net)
                real = {}
                for line, value in same:
                    take = min(abs(value), remaining)
                    real[id(line)] = take * sign
                    remaining -= take
                for line, value in values:
                    part = real.get(id(line), ZERO)
                    if abs(part) > EPS:
                        out[id(line)]["real"][movement][month] += part
                    if abs(value - part) > EPS:
                        out[id(line)]["remap"][month] += value - part
    return out


def status_split(line: MrrLine, month: date, movements: dict, months_set: set) -> dict:
    """Décompose le Closing du mois en Carry-over + mouvements réels cumulés de l'exercice."""
    fiscal_open = date(month.year - 1, 12, 1)
    carry = line.closing[fiscal_open] if fiscal_open in months_set else line.opening.get(date(month.year, 1, 1), ZERO)
    carry += sum((v for m, v in movements["remap"].items() if m.year == month.year and m <= month), ZERO)
    parts = {"Carry-over": carry}
    for movement in MOVEMENTS:
        parts[movement] = sum((v for m, v in movements["real"][movement].items()
                               if m.year == month.year and m <= month), ZERO)
    return parts


def scale_split(parts: dict, amount: Decimal) -> dict:
    """Répartit ``amount`` entre statuts au prorata de ``parts``."""
    total = sum(parts.values(), ZERO)
    if abs(total) < EPS:
        return {"Carry-over": amount}
    return {k: v * amount / total for k, v in parts.items() if abs(v) > EPS}


# --------------------------------------------------------------------------- régimes

def mrr_regimes(line: MrrLine) -> list[Regime]:
    """Régime issu du MRR seul : Billing start date > Annual renewal date > 1er mois de MRR."""
    count = frequency(line.billing_mode)
    if count is None:
        return []
    if count == 1:
        return [Regime(mode=line.billing_mode, anchor=None, source="MRR (Monthly)")]
    if line.billing_start_date:
        return [Regime(mode=line.billing_mode, anchor=line.billing_start_date, source="Billing start date (MRR)")]
    if line.renewal_date:
        return [Regime(mode=line.billing_mode, anchor=line.renewal_date, source="Annual renewal date (MRR)")]
    return [Regime(mode=line.billing_mode, anchor=None, source=FIRST_MONTH_ORIGIN)]


def v6_regimes(line: MrrLine, ref: Referential, scenario: str) -> tuple[list[Regime], list]:
    """Ancrage v6 : Start date > régime du référentiel (Format = v6) > 1er mois de MRR (alerte)."""
    notes = []
    count = frequency(line.billing_mode)
    if count is None:
        return [], notes
    referential = ref.regimes(line.customer, line.project_code, line.sub_category, None, scenario, fmt="v6")
    if line.start_date:
        if referential:
            notes.append(_issue("REFERENTIAL_CONFLICT", f"Ligne n°{line.line_number} {line.customer} / {line.sub_category} : "
                                "une règle Facturation (v6) du référentiel vise une ligne qui a déjà une Start date "
                                f"({line.start_date:%d/%m/%Y}) ; règle non appliquée.", scenario=scenario))
        if count == 1:
            return [Regime(mode=line.billing_mode, anchor=None, source="MRR (Monthly)")], notes
        return [Regime(mode=line.billing_mode, anchor=line.start_date, source=START_DATE_ORIGIN)], notes
    if referential:
        regimes = list(referential)
        if regimes[0].start is not None:
            base = ([Regime(mode=line.billing_mode, anchor=None, source="MRR (Monthly)")] if count == 1 else
                    [Regime(mode=line.billing_mode, anchor=None, source=FIRST_MONTH_ORIGIN)])
            regimes = base + regimes
        return regimes, notes
    if count == 1:
        return [Regime(mode=line.billing_mode, anchor=None, source="MRR (Monthly)")], notes
    return [Regime(mode=line.billing_mode, anchor=None, source=FIRST_MONTH_ORIGIN)], notes


def line_regimes(line: MrrLine, ref: Referential, scenario: str) -> list[Regime]:
    regimes = ref.regimes(line.customer, line.project_code, line.sub_category, line.deal_status, scenario)
    if regimes:
        regimes = list(regimes)
        if regimes[0].start is not None:
            # Avant le premier régime daté du référentiel, la ligne suit son régime MRR.
            regimes = mrr_regimes(line) + regimes
        return regimes
    return mrr_regimes(line)


# --------------------------------------------------------------------------- génération

class _Builder:
    """Accumule décisions et lignes de sortie d'un scénario."""

    def __init__(self, scenario: ScenarioData, ref: Referential, delays: tuple, allow_incomplete: bool):
        self.sc, self.ref, self.allow_incomplete = scenario, ref, allow_incomplete
        lookup, global_days = delays if isinstance(delays, tuple) and len(delays) == 2 else ({}, None)
        self.delay_lookup = lookup if isinstance(lookup, Mapping) else {}
        self.global_days = global_days
        self.rows, self.decisions, self.issues = [], [], []
        self.scenario_issues = []   # alertes récapitulatives (Deal status, référentiel v2 ignoré, conflits)

    # -- identité et références
    def decision_id(self, *parts) -> str:
        return sha256("|".join(str(p) for p in (self.sc.code, *parts)).encode()).hexdigest()

    def decide(self, *, key, customer, project_code, period, status, issues, refs):
        decision_id = self.decision_id(*key, period)
        self.decisions.append(dict(decision_id=decision_id, scenario=self.sc.code, end_customer=customer,
                                   project_code=project_code, period=period, status=status,
                                   issues=tuple(issues), source_refs=tuple(refs)))
        return decision_id

    # -- données client
    def customer_terms(self, name: str, long_code: str | None) -> tuple[dict, list]:
        cust = self.ref.customer(name, long_code)
        issues = []
        label = cust.get("End customer") or name
        if not cust:
            issues.append(_issue("CUSTOMER_UNKNOWN", f"{name} : client absent du référentiel (TVA, client facturé "
                                 "et délai inconnus).", blocking=not self.allow_incomplete, scenario=self.sc.code))
        else:
            if cust.get("VAT rate") is None:
                issues.append(_issue("VAT_MISSING", f"{label} : taux de TVA absent du référentiel.",
                                     blocking=not self.allow_incomplete, scenario=self.sc.code))
            if not cust.get("Billable customer"):
                issues.append(_issue("BILLABLE_MISSING", f"{label} : client facturé absent du référentiel.",
                                     blocking=not self.allow_incomplete, scenario=self.sc.code))
        return cust, issues

    def payment_delay(self, cust: dict, names: tuple) -> tuple[int | None, list]:
        delay = cust.get("Délai paiement (j)")
        if delay is not None:
            return int(delay), []
        label = names[0]
        for name in names:
            days = self.delay_lookup.get(str(name or "").strip().casefold())
            if days is not None:
                return int(days), [_issue("DELAY_FROM_HISTORY", f"{label} : délai absent du référentiel, délai moyen "
                                          f"historique utilisé ({int(days)} j).", scenario=self.sc.code)]
        if self.global_days is not None:
            return int(self.global_days), [_issue("DELAY_FROM_HISTORY", f"{label} : délai absent du référentiel et de "
                                                  f"l'historique, délai moyen global utilisé ({int(self.global_days)} j).",
                                                  scenario=self.sc.code)]
        return None, [_issue("DELAY_MISSING", f"{label} : délai de paiement inconnu, date de paiement prévue laissée vide.",
                             scenario=self.sc.code)]

    def row(self, *, cust, start, end, amount, fields, issues, refs, decision_id, regime=None, anchor_origin=None):
        vat = cust.get("VAT rate")
        vat_amount = None if vat is None else cents(amount * vat)
        delay, delay_issues = self.payment_delay(cust, (fields["End customer"], fields.get("_mrr_customer")))
        all_issues = list(issues) + delay_issues
        status = "BLOCKED" if any(i["blocking"] for i in all_issues) else ("INCOMPLETE" if all_issues else "READY")
        record = {column: None for column in ROW_COLUMNS}
        record.update({
            "Billable customer": cust.get("Billable customer") or None, "TransType": "Forecast", "Invoice ID": start,
            "VAT rate": vat, "Invoice Line ID": "NA", "Source": "Forecast", "Invoice date": start,
            "Accrual date": start, "Period start date": start, "Period end date": end, "Payment status": "Unpaid",
            "Date payment expected": None if delay is None else start + timedelta(days=delay),
            "Bad debt status": "FALSE", "Currency": "EUR", "Base Amount Ex VAT": amount, "Amount VAT": vat_amount,
            "Amount Inc VAT": None if vat_amount is None else amount + vat_amount,
        })
        record.update({k: v for k, v in fields.items() if not k.startswith("_")})
        record.update(scenario=self.sc.code, decision_id=decision_id, status=status,
                      alerts=" | ".join(dict.fromkeys(i["message"] for i in all_issues)) or None,
                      billing_mode=regime.mode if regime else "Monthly",
                      anchor_date=regime.anchor if regime else None, anchor_origin=anchor_origin,
                      source_refs=tuple(refs))
        self.rows.append(record)
        return status, all_issues

    # -- licensing
    def licensing(self, horizon: list):
        sc, ref = self.sc, self.ref
        months_set = set(sc.months)
        movements = real_movements(sc.lines, sc.months)
        v6 = sc.fmt == "v6"
        missing_deal = 0
        if v6:
            self._v2_referential_report()
        for line in sc.lines:
            if not any(abs(line.closing[m]) > EPS for m in horizon):
                continue
            regimes, line_issues = self._resolve(line)
            reference_customer, reference_issues = self.customer_terms(line.customer, line.project_code)
            deal = line.deal_status or (ref.deal_status(line.customer, line.project_code, line.sub_category) if v6 else None)
            for month in horizon:
                cust, cust_issues = dict(reference_customer), list(reference_issues)
                if month in line.vat_by_month:
                    cust['VAT rate'] = line.vat_by_month[month]
                    cust_issues = [issue for issue in cust_issues if issue['code'] != 'VAT_MISSING']
                cells = line.cells.get(month, {})
                closing_ref = cells.get("Closing")
                base_refs = [dict(source_id=closing_ref[0], sheet=sc.sheet, row=closing_ref[2], cell=closing_ref[1],
                                  role="Closing", line=line.line_key)] if closing_ref else []
                key = (line.sheet, line.row)
                total = line.closing[month]
                if abs(total) < EPS:
                    self.decide(key=key, customer=line.customer, project_code=line.project_code, period=month,
                                status="NO_AMOUNT", issues=(), refs=base_refs)
                    continue
                active = [g for g in regimes if g.start is None or month_start(g.start) <= month]
                regime = active[-1] if active else None
                count = frequency(regime.mode) if regime else None
                if count is None:
                    issue = _issue("UNKNOWN_BILLING_MODE", f"{line.customer} / {line.sub_category} : mode de facturation "
                                   f"inconnu ({line.billing_mode!r}).", blocking=True, scenario=sc.code, refs=tuple(base_refs))
                    self.decide(key=key, customer=line.customer, project_code=line.project_code, period=month,
                                status="BLOCKED", issues=(issue,), refs=base_refs)
                    continue
                parts = status_split(line, month, movements[id(line)], months_set)
                chunks = []
                if count == 1:
                    chunks.append((1, total, regime))
                else:
                    part = total if regime.part is None else (regime.part if abs(regime.part) < abs(total) else total)
                    if (month_index(month) - month_index(regime.anchor)) % count == 0:
                        chunks.append((count, part, regime))
                    rest = total - part
                    if abs(rest) > EPS:
                        chunks.append((1, rest, Regime(mode="Monthly", anchor=None, source=regime.source)))
                if not chunks:
                    self.decide(key=key, customer=line.customer, project_code=line.project_code, period=month,
                                status="NOT_DUE", issues=(), refs=base_refs)
                    continue
                decision_id = self.decision_id(*key, month)
                statuses, decision_issues = [], []
                for count_months, amount, reg in chunks:
                    start = month if count_months == 1 else date(month.year, month.month,
                                                                 min(reg.anchor.day, calendar.monthrange(month.year, month.month)[1]))
                    end = add_months(start, count_months) - timedelta(days=1)
                    anchor_issues = line_issues if count_months > 1 and reg.source == FIRST_MONTH_ORIGIN else []
                    if RESIDUAL > abs(total) > 0:
                        anchor_issues = anchor_issues + [_issue(
                            "RESIDUAL_MRR", f"{line.customer} / {line.sub_category} : résidu de MRR "
                            f"({float(total):.2f} € sur {month:%m/%Y}) généré ; à vérifier dans le MRR.", scenario=sc.code)]
                    anchor_ref = dict(role="Ancrage", origin=reg.source, date=reg.anchor.isoformat() if reg.anchor else None)
                    refs = base_refs + [anchor_ref]
                    sub = (reg.sub_category if reg.sub_category is not None
                           else ref.subcategory(line.sub_category, fmt=sc.fmt))
                    fields = {
                        "End customer": cust.get("End customer") or line.customer, "_mrr_customer": line.customer,
                        "Short code": line.project_code.split("-")[0] if line.project_code else None,
                        "Long code": line.project_code,
                        "Project": line.project_name if line.project_name not in (None, "", "-") else None,
                        "Revenue category": cust.get("Revenue category") or "License",
                        "Revenue sub-category": sub if sub not in ("", "(vide)") else None,
                        "Deal status": deal, "Note": reg.comment,
                    }
                    if v6 and not deal:
                        missing_deal += 1
                    for status_name, value in scale_split(parts, amount).items():
                        value = cents(value * count_months)
                        if abs(value) < EPS:
                            continue
                        status, row_issues = self.row(cust=cust, start=start, end=end, amount=value,
                                                      fields={**fields, "Sales status": status_name},
                                                      issues=cust_issues + anchor_issues, refs=refs,
                                                      decision_id=decision_id, regime=reg, anchor_origin=reg.source)
                        statuses.append(status)
                        decision_issues.extend(row_issues)
                status = "BLOCKED" if "BLOCKED" in statuses else ("INCOMPLETE" if "INCOMPLETE" in statuses else
                                                                   ("READY" if statuses else "NO_AMOUNT"))
                self.decisions.append(dict(decision_id=decision_id, scenario=sc.code, end_customer=line.customer,
                                           project_code=line.project_code, period=month, status=status,
                                           issues=tuple({i["message"]: i for i in decision_issues}.values()),
                                           source_refs=tuple(base_refs)))
        if v6 and missing_deal:
            self.scenario_issues.append(_issue(
                "DEAL_STATUS_MISSING", f"Deal status absent du MRR v6 : colonne laissée vide sur {missing_deal} "
                "facture(s) de licence. Le renseigner dans l'onglet « Deal status » du référentiel.", scenario=sc.code))

    def _v2_referential_report(self):
        """Liste les régimes et renommages amorcés pour la v2 qui toucheraient une ligne v6 (non appliqués)."""
        ref, sc = self.ref, self.sc
        seen = set()
        for line in sc.lines:
            for key, regimes in ref.v2_regimes_matching(line.customer, line.project_code, line.sub_category):
                if key in seen:
                    continue
                seen.add(key)
                self.scenario_issues.append(_issue(
                    "V2_REGIME_IGNORED", f"Régime v2 du référentiel non appliqué à la v6 : ligne n°{line.line_number} "
                    f"{line.customer} / {line.project_code} / {line.sub_category} ({line.billing_mode}) ; règle "
                    f"{' → '.join(g.mode for g in regimes)}"
                    f"{', Deal status ' + key[3] if key[3] else ''}{', scénario ' + key[4] if key[4] else ''}. "
                    "Marquer Format = v6 pour l'appliquer.", scenario=sc.code))
        used = {norm(line.sub_category) for line in sc.lines} | {norm(s.sub_category) for s in sc.services if s.sub_category}
        for key, label in ref.subcategories.items():
            if key in used and label != next((l.sub_category for l in sc.lines if norm(l.sub_category) == key), label):
                self.scenario_issues.append(_issue(
                    "V2_SUBCATEGORY_IGNORED", f"Renommage v2 non appliqué à la v6 : « {key} » → « {label or '(vide)'} ». "
                    "Les libellés de la v6 font référence ; marquer Format = v6 pour garder une exception.", scenario=sc.code))

    def _resolve(self, line: MrrLine) -> tuple[list, list]:
        if line.fmt == "v6":
            raw, notes = v6_regimes(line, self.ref, self.sc.code)
            self.scenario_issues.extend(notes)
        else:
            raw = line_regimes(line, self.ref, self.sc.code)
        regimes = [replace(g) for g in raw]
        issues = []
        for index, regime in enumerate(regimes):
            count = frequency(regime.mode)
            if count is not None and count > 1 and regime.anchor is None:
                first = next((m for m in self.sc.months if abs(line.closing[m]) > EPS), None)
                regimes[index] = replace(regime, anchor=first, source=FIRST_MONTH_ORIGIN)
                if line.fmt == "v6":
                    message = (f"Ligne n°{line.line_number} {line.customer} / {line.project_code} / {line.sub_category} "
                               f"{regime.mode} : Start date à compléter dans la v6 ; 1er mois de MRR ({first:%m/%Y}) "
                               "utilisé en secours.")
                    code = "START_DATE_MISSING"
                else:
                    message = (f"{line.customer} / {line.sub_category} {regime.mode} sans date de début de facturation : "
                               f"1er mois de MRR ({first:%m/%Y}) utilisé.")
                    code = "ANCHOR_FIRST_MRR_MONTH"
                issues.append(_issue(code, message, scenario=self.sc.code))
        self.issues.extend(issues)
        return regimes, issues

    # -- professional services
    def services(self, horizon: list):
        # La saisie en sections fournit les mêmes identifiants de prestation que la v6.
        v6 = self.sc.fmt in ("v6", "manual_sections")
        for line in self.sc.services:
            customer = line.customer
            service = self.ref.services.get(norm(customer), {})
            if v6:
                # v6 : code, sous-catégorie et nom de projet viennent de la ligne ; le référentiel Services
                # ne fournit plus que les valeurs par défaut (Sales status, Deal status, nom de projet).
                long_code = line.project_code
                short_code = long_code.split("-")[0] if long_code else None
                sub = self.ref.subcategory(line.sub_category, fmt="v6")
                missing = []
            else:
                long_code, short_code, sub = service.get("Long code"), service.get("Short code"), None
                missing = [] if service else [_issue("SERVICE_UNKNOWN", f"{customer} : projet Professional services absent "
                                                     "de l'onglet Services du référentiel.", scenario=self.sc.code)]
            reference_customer, reference_issues = self.customer_terms(customer, long_code)
            key = ("Professional services", line.key or customer)
            for month in horizon:
                cust, cust_issues = dict(reference_customer), list(reference_issues)
                if month in line.vat_by_month:
                    cust['VAT rate'] = line.vat_by_month[month]
                    cust_issues = [issue for issue in cust_issues if issue['code'] != 'VAT_MISSING']
                amount, ref_cell = line.values.get(month, (ZERO, None))
                refs = [ref_cell] if ref_cell else []
                if abs(amount) < EPS:
                    self.decide(key=key, customer=customer, project_code=long_code, period=month,
                                status="NO_AMOUNT", issues=(), refs=refs)
                    continue
                project = (line.project_name if v6 and line.project_name not in (None, "", "-")
                           else service.get("Project"))
                decision_id = self.decision_id(*key, month)
                status, issues = self.row(
                    cust=cust, start=month, end=add_months(month, 1) - timedelta(days=1), amount=cents(amount),
                    fields={"End customer": cust.get("End customer") or customer, "_mrr_customer": customer,
                            "Short code": short_code, "Long code": long_code,
                            "Project": project.replace("{année}", str(month.year)) if isinstance(project, str) else project,
                            "Revenue category": "Services" if v6 else (service.get("Revenue category") or "Services"),
                            "Revenue sub-category": sub, "Deal status": service.get("Deal status") or "Open",
                            "Sales status": service.get("Sales status") or "Upsell"},
                    issues=cust_issues + missing, refs=refs, decision_id=decision_id)
                self.decisions.append(dict(decision_id=decision_id, scenario=self.sc.code, end_customer=customer,
                                           project_code=long_code, period=month, status=status,
                                           issues=tuple(issues), source_refs=tuple(refs)))

    # -- hors MRR
    def extra_lines(self, horizon: list):
        for extra in self.ref.extra_lines:
            if extra.get("Scénario") and extra["Scénario"] != self.sc.code:
                continue
            start, stop = extra.get("Du"), extra.get("Au")
            cust, cust_issues = self.customer_terms(extra["Client v2"], extra.get("Long code"))
            ref_cell = dict(sheet="Référentiel", row=extra.get("_row"), cell=None, role="Hors MRR")
            for month in horizon:
                if (start and month < month_start(start)) or (stop and month > month_start(stop)):
                    continue
                decision_id = self.decision_id("Hors MRR", extra.get("_row"), month)
                long_code = extra.get("Long code")
                status, issues = self.row(
                    cust=cust, start=month, end=add_months(month, 1) - timedelta(days=1),
                    amount=cents(extra["Montant mensuel"]),
                    fields={"End customer": cust.get("End customer") or extra["Client v2"], "_mrr_customer": extra["Client v2"],
                            "Short code": (long_code or "").split("-")[0] or None, "Long code": long_code,
                            "Project": extra.get("Project"), "Revenue category": extra.get("Revenue category"),
                            "Revenue sub-category": extra.get("Revenue sub-category"),
                            "Deal status": extra.get("Deal status") or "Backlog",
                            "Sales status": extra.get("Sales status") or "Carry-over", "Note": extra.get("Commentaire")},
                    issues=cust_issues, refs=[ref_cell], decision_id=decision_id)
                self.decisions.append(dict(decision_id=decision_id, scenario=self.sc.code, end_customer=extra["Client v2"],
                                           project_code=long_code, period=month, status=status,
                                           issues=tuple(issues), source_refs=(ref_cell,)))


def _sort_key(row: dict):
    def text(value):
        return (0, "") if value is None else (1, str(value))
    return (text(row["End customer"]), text(row["Long code"]), text(row["Revenue category"]),
            text(row["Revenue sub-category"]), text(row["Deal status"]), text(row["Sales status"]),
            row["Period start date"] or date.min)


def generate_scenario(scenario: ScenarioData, closing: date | None, ref: Referential, *,
                      delays: tuple = ({}, None), allow_incomplete: bool = True,
                      horizon_end: date | None = None) -> tuple[list, list, list]:
    """Renvoie (lignes de sortie, décisions, alertes) pour un scénario."""
    horizon = [m for m in scenario.months if (closing is None or m > closing)
               and (horizon_end is None or m <= horizon_end)]
    builder = _Builder(scenario, ref, delays, allow_incomplete)
    builder.licensing(horizon)
    builder.services(horizon)
    builder.extra_lines(horizon)
    builder.rows.sort(key=_sort_key)
    return builder.rows, builder.decisions, builder.issues + builder.scenario_issues
