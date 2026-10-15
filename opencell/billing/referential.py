"""Référentiel Forecast : données que le MRR ne contient pas.

Onglets lus (voir ``MRR/referentiel_forecast_modele.xlsx``) :

- ``Clients`` : nom Forecast, client facturé, TVA, délai de paiement (par client,
  ou par code long quand il diffère) et catégorie de revenu ;
- ``Sous-categories`` : nomenclature MRR -> Forecast (``(vide)`` = laisser vide) ;
- ``Services`` : code long et projet des Professional services (``{année}``
  remplacé par l'année facturée) ;
- ``Hors MRR`` : lignes récurrentes absentes du MRR ;
- ``Facturation`` : régimes de facturation par ligne MRR quand le MRR ne suffit
  pas (régimes successifs « À partir du », part « MRR concerné », « Scénario ») ;
- ``Deal status`` (facultatif) : Deal status par ligne du MRR v6, qui n'en porte plus.

Colonne ``Format`` (Facturation, Sous-categories) : ``v2`` ou ``v6``. Vide = ``v2`` :
les lignes amorcées pour la v2 ne s'appliquent jamais à une MRR v6.

Aucune valeur par défaut n'est inventée : une donnée absente reste ``None`` et
le moteur la signale. Les montants et taux sont des ``Decimal``.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from io import BytesIO
from pathlib import Path
import re
import unicodedata
from typing import Any

import openpyxl

EMPTY_LABEL = "(vide)"
FREQUENCIES = {"monthly": 1, "quarterly": 3, "semi annual": 6, "semiannual": 6, "annual": 12, "yearly": 12}
SCENARIOS = {"BC", "MC", "WC"}
SHEETS = {
    "Clients": ("Client v2", "Long code", "End customer", "Billable customer", "VAT rate", "Délai paiement (j)",
                "Revenue category"),
    "Sous-categories": ("Sous-catégorie v2", "Sous-catégorie Forecast", "Format"),
    "Services": ("Client v2", "Short code", "Long code", "Project", "Revenue category", "Deal status", "Sales status"),
    "Hors MRR": ("Client v2", "Long code", "Project", "Revenue category", "Revenue sub-category", "Deal status",
                 "Sales status", "Montant mensuel", "Du", "Au", "Scénario", "Commentaire"),
    "Facturation": ("Client v2", "Project Code", "Sous-catégorie v2", "Deal status", "Scénario", "À partir du",
                    "Billing mode", "Billing start date", "MRR concerné", "Sous-catégorie Forecast", "Commentaire",
                    "Format"),
    "Deal status": ("Client v2", "Project Code", "Sous-catégorie v2", "Deal status"),
}
FORMATS = {"v2", "v6"}
# « Client MRR » est accepté à la place de « Client v2 » (la colonne sert aux deux formats).
HEADER_ALIASES = {"Client MRR": "Client v2", "Sous-catégorie MRR": "Sous-catégorie v2"}
REQUIRED = {
    "Clients": ("Client v2",),
    "Sous-categories": ("Sous-catégorie v2", "Sous-catégorie Forecast"),
    "Services": ("Client v2",),
    "Hors MRR": ("Client v2", "Montant mensuel"),
    "Facturation": ("Client v2", "Billing mode"),
    "Deal status": ("Client v2", "Deal status"),
}
OPTIONAL_SHEETS = {"Deal status"}


def norm(text: Any) -> str:
    """Clé de rapprochement : minuscules, sans accents ni ponctuation."""
    if text is None:
        return ""
    value = str(text).replace("’", "'").replace("‘", "'")
    value = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def frequency(mode: Any) -> int | None:
    return FREQUENCIES.get(norm(mode))


def _clean(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, float) and value != value:
        return None
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return value


def _decimal(value: Any) -> Decimal | None:
    value = _clean(value)
    if value is None:
        return None
    if isinstance(value, bool):
        raise ValueError("valeur booléenne")
    try:
        text = str(value).replace(" ", "").replace(" ", "")
        percent = text.endswith("%")
        number = Decimal(text.rstrip("%").replace(",", "."))
    except InvalidOperation as exc:
        raise ValueError(f"nombre illisible : {value!r}") from exc
    if not number.is_finite():
        raise ValueError(f"nombre non fini : {value!r}")
    return number / 100 if percent else number


def _date(value: Any) -> date | None:
    value = _clean(value)
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value)
    for pattern in ("%Y-%m-%d", "%d/%m/%Y", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    raise ValueError(f"date illisible : {value!r}")


@dataclass(frozen=True)
class Regime:
    """Mode de facturation et date d'ancrage, éventuellement datés et partiels."""
    mode: str
    anchor: date | None
    start: date | None = None          # « À partir du » (mois inclus)
    part: Decimal | None = None        # part de MRR concernée ; le reste est mensuel
    source: str = ""
    sub_category: str | None = None    # libellé Forecast imposé par le régime
    comment: str | None = None


@dataclass
class Referential:
    customers: dict = field(default_factory=dict)      # (client, code long | None) -> dict
    billing: dict = field(default_factory=dict)        # (client, code, sous-cat, deal | None, scénario | None) -> [Regime]
    billing_v6: dict = field(default_factory=dict)     # mêmes clés, lignes Format = v6
    subcategories: dict = field(default_factory=dict)  # sous-cat MRR normalisée -> libellé Forecast ("" = vide)
    subcategories_v6: dict = field(default_factory=dict)
    deal_statuses: dict = field(default_factory=dict)  # (client, code, sous-cat | "") -> Deal status (MRR v6)
    services: dict = field(default_factory=dict)       # client -> dict
    extra_lines: list = field(default_factory=list)    # lignes hors MRR
    source_name: str | None = None
    issues: list = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not (self.customers or self.billing or self.billing_v6 or self.subcategories or self.subcategories_v6
                    or self.services or self.extra_lines or self.deal_statuses)

    @property
    def errors(self) -> list:
        return [issue for issue in self.issues if issue["severity"] == "ERROR"]

    def customer(self, name: Any, long_code: Any = None) -> dict:
        key = norm(name)
        return self.customers.get((key, _clean(long_code))) or self.customers.get((key, None)) or {}

    def regimes(self, customer: Any, project_code: Any, sub_category: Any, deal_status: Any, scenario: str,
                fmt: str = "v2") -> list | None:
        table = self.billing_v6 if fmt == "v6" else self.billing
        client, code, sub = norm(customer), _clean(project_code) or "", norm(sub_category)
        deal = _clean(deal_status)
        for key in ((client, code, sub, deal, scenario), (client, code, sub, deal, None),
                    (client, code, sub, None, scenario), (client, code, sub, None, None)):
            if key in table:
                return table[key]
        return None

    def v2_regimes_matching(self, customer: Any, project_code: Any, sub_category: Any) -> list:
        """Régimes amorcés pour la v2 qui viseraient cette ligne (quel que soit le Deal status)."""
        client, code, sub = norm(customer), _clean(project_code) or "", norm(sub_category)
        return [(key, regimes) for key, regimes in self.billing.items() if key[:3] == (client, code, sub)]

    def subcategory(self, sub_category: Any, fmt: str = "v2") -> str | None:
        """Libellé Forecast ; ``None`` = laisser vide ; libellé MRR si non référencé.

        En v6, les libellés du MRR sont la nomenclature de référence : seules les
        exceptions marquées Format = v6 s'appliquent.
        """
        table = self.subcategories_v6 if fmt == "v6" else self.subcategories
        label = table.get(norm(sub_category), sub_category)
        return None if label in (None, "", EMPTY_LABEL) else label

    def deal_status(self, customer: Any, project_code: Any, sub_category: Any) -> str | None:
        client, code = norm(customer), _clean(project_code) or ""
        return (self.deal_statuses.get((client, code, norm(sub_category)))
                or self.deal_statuses.get((client, code, "")))


def _issue(code: str, message: str, sheet: str | None = None, row: int | None = None, severity: str = "ERROR") -> dict:
    return dict(code=code, message=message, sheet=sheet, row=row, severity=severity)


def _records(workbook, name: str, issues: list) -> list[tuple[int, dict]]:
    if name not in workbook.sheetnames:
        if name not in OPTIONAL_SHEETS:
            issues.append(_issue("REFERENTIAL_SHEET_MISSING", f"Onglet « {name} » absent du référentiel.", name, severity="WARNING"))
        return []
    rows = workbook[name].iter_rows(values_only=True)
    header = [(_clean(h) if not isinstance(h, str) else h.strip()) for h in next(rows, ())]
    header = [HEADER_ALIASES.get(h, h) if isinstance(h, str) else h for h in header]
    missing = [column for column in REQUIRED[name] if column not in header]
    if missing:
        issues.append(_issue("REFERENTIAL_COLUMN_MISSING", f"Onglet « {name} » : colonnes absentes : {', '.join(missing)}.", name))
        return []
    records = []
    for number, values in enumerate(rows, 2):
        record = {h: _clean(v) for h, v in zip(header, values) if h}
        if any(v is not None for v in record.values()):
            records.append((number, record))
    return records


def load_referential(source: str | Path | bytes, name: str | None = None) -> Referential:
    """Charge le référentiel depuis un chemin ou des octets ; les problèmes sont dans ``issues``."""
    ref = Referential(source_name=name or (Path(source).name if not isinstance(source, bytes) else None))
    try:
        stream = BytesIO(source) if isinstance(source, bytes) else source
        workbook = openpyxl.load_workbook(stream, read_only=True, data_only=True)
    except Exception:
        ref.issues.append(_issue("REFERENTIAL_UNREADABLE", "Référentiel illisible : un classeur .xlsx est attendu."))
        return ref
    try:
        _load_clients(ref, _records(workbook, "Clients", ref.issues))
        _load_subcategories(ref, _records(workbook, "Sous-categories", ref.issues))
        _load_services(ref, _records(workbook, "Services", ref.issues))
        _load_extra(ref, _records(workbook, "Hors MRR", ref.issues))
        _load_billing(ref, _records(workbook, "Facturation", ref.issues))
        _load_deal_statuses(ref, _records(workbook, "Deal status", ref.issues))
    finally:
        workbook.close()
    return ref


def _load_clients(ref: Referential, records):
    for row, record in records:
        if not record.get("Client v2"):
            continue
        key = (norm(record["Client v2"]), record.get("Long code"))
        if key in ref.customers:
            ref.issues.append(_issue("REFERENTIAL_DUPLICATE", f"Client en double : {record['Client v2']}.", "Clients", row))
            continue
        try:
            vat = _decimal(record.get("VAT rate"))
            if vat is not None and vat > 1:
                vat = vat / 100  # « 20 » saisi pour 20 %
            if vat is not None and not Decimal(0) <= vat <= Decimal(1):
                raise ValueError("taux de TVA hors de 0 à 100 %")
            delay = _decimal(record.get("Délai paiement (j)"))
            if delay is not None and (delay < 0 or delay != delay.to_integral_value()):
                raise ValueError("délai de paiement : nombre entier de jours attendu")
        except ValueError as exc:
            ref.issues.append(_issue("REFERENTIAL_VALUE", f"Client {record['Client v2']} : {exc}.", "Clients", row))
            continue
        ref.customers[key] = {**record, "VAT rate": vat, "Délai paiement (j)": None if delay is None else int(delay),
                              "_row": row}


def _format(ref: Referential, record: dict, sheet: str, row: int) -> str | None:
    value = str(record.get("Format") or "v2").strip().casefold()
    if value not in FORMATS:
        ref.issues.append(_issue("REFERENTIAL_VALUE", f"{sheet} : Format « {record.get('Format')} » inconnu (v2 ou v6).", sheet, row))
        return None
    return value


def _load_subcategories(ref: Referential, records):
    for row, record in records:
        fmt = _format(ref, record, "Sous-categories", row)
        if fmt is None:
            continue
        table = ref.subcategories_v6 if fmt == "v6" else ref.subcategories
        table[norm(record["Sous-catégorie v2"])] = record.get("Sous-catégorie Forecast") or ""


def _load_deal_statuses(ref: Referential, records):
    for row, record in records:
        if not record.get("Client v2") or not record.get("Deal status"):
            continue
        key = (norm(record["Client v2"]), str(record.get("Project Code") or "").strip(), norm(record.get("Sous-catégorie v2")))
        if key in ref.deal_statuses:
            ref.issues.append(_issue("REFERENTIAL_DUPLICATE", f"Deal status en double : {record['Client v2']}.", "Deal status", row))
            continue
        ref.deal_statuses[key] = str(record["Deal status"]).strip()


def _load_services(ref: Referential, records):
    for _, record in records:
        if record.get("Client v2"):
            ref.services[norm(record["Client v2"])] = record


def _load_extra(ref: Referential, records):
    for row, record in records:
        if not record.get("Client v2"):
            continue
        try:
            amount = _decimal(record.get("Montant mensuel"))
            start, stop = _date(record.get("Du")), _date(record.get("Au"))
            if amount is None:
                raise ValueError("montant mensuel absent")
            scenario = record.get("Scénario")
            if scenario is not None and scenario not in SCENARIOS:
                raise ValueError(f"scénario inconnu : {scenario}")
        except ValueError as exc:
            ref.issues.append(_issue("REFERENTIAL_VALUE", f"Hors MRR {record['Client v2']} : {exc}.", "Hors MRR", row))
            continue
        ref.extra_lines.append({**record, "Montant mensuel": amount, "Du": start, "Au": stop, "_row": row})


def _load_billing(ref: Referential, records):
    for row, record in records:
        if not record.get("Client v2") or not record.get("Billing mode"):
            continue
        fmt = _format(ref, record, "Facturation", row)
        if fmt is None:
            continue
        try:
            if frequency(record["Billing mode"]) is None:
                raise ValueError(f"mode de facturation inconnu : {record['Billing mode']}")
            scenario = record.get("Scénario")
            if scenario is not None and scenario not in SCENARIOS:
                raise ValueError(f"scénario inconnu : {scenario}")
            regime = Regime(mode=str(record["Billing mode"]), anchor=_date(record.get("Billing start date")),
                            start=_date(record.get("À partir du")), part=_decimal(record.get("MRR concerné")),
                            source="Référentiel (Facturation)", sub_category=record.get("Sous-catégorie Forecast"),
                            comment=record.get("Commentaire"))
        except ValueError as exc:
            ref.issues.append(_issue("REFERENTIAL_VALUE", f"Facturation {record['Client v2']} : {exc}.", "Facturation", row))
            continue
        key = (norm(record["Client v2"]), str(record.get("Project Code") or "").strip(),
               norm(record.get("Sous-catégorie v2")), record.get("Deal status"), scenario)
        (ref.billing_v6 if fmt == "v6" else ref.billing).setdefault(key, []).append(regime)
    for key, regimes in [*ref.billing.items(), *ref.billing_v6.items()]:
        regimes.sort(key=lambda g: g.start or date.min)
        starts = [g.start for g in regimes]
        if len(starts) != len(set(starts)):
            ref.issues.append(_issue("REFERENTIAL_DUPLICATE", f"Facturation : deux régimes à la même date pour {key[0]} / {key[2]}.",
                                     "Facturation"))
