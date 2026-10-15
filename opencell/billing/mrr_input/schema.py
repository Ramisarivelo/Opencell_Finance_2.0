"""Contrats de données canoniques pour MRR Input 3.0."""
from __future__ import annotations
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from enum import Enum
import math
from typing import Any, Iterable

CENT = Decimal("0.01")

class OpeningConvention(str, Enum):
    REFERENCE = "reference"
    NEW_CONTRACT = "new_contract"

def decimal_amount(value: Any, *, allow_none: bool = True) -> Decimal | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        if allow_none:
            return None
        raise ValueError("montant obligatoire")
    if isinstance(value, bool) or (isinstance(value, float) and not math.isfinite(value)):
        raise ValueError("montant fini attendu")
    text = str(value).strip().replace("\u00a0", "").replace(" ", "")
    if "," in text and "." in text and text.rfind(",") > text.rfind("."):
        text = text.replace(".", "").replace(",", ".")
    else:
        text = text.replace(",", ".")
    try:
        amount = Decimal(text)
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"montant numérique invalide : {value!r}") from exc
    if not amount.is_finite():
        raise ValueError("montant fini attendu")
    return amount.quantize(CENT, rounding=ROUND_HALF_UP)

def normalize_period(value: Any) -> date:
    if isinstance(value, datetime):
        return date(value.year, value.month, 1)
    if isinstance(value, date):
        return date(value.year, value.month, 1)
    if value is None or (isinstance(value, str) and not value.strip()):
        raise ValueError("mois obligatoire")
    text = str(value).strip()
    for fmt in ("%Y-%m", "%Y-%m-%d", "%m/%Y", "%m-%Y", "%d/%m/%Y"):
        try:
            parsed = datetime.strptime(text, fmt)
            return date(parsed.year, parsed.month, 1)
        except ValueError:
            continue
    raise ValueError(f"mois invalide : {value!r}")

def normalize_vat(value):
    """Taux en points de pourcentage ; absence historique distincte de zéro."""
    if value is None or (isinstance(value, float) and math.isnan(value)) or str(value).strip() in {'', '<NA>'}:
        return None
    try:
        rate = Decimal(str(value).strip().replace(',', '.'))
    except InvalidOperation as exc:
        raise ValueError('TVA autorisée : 0 % ou 20 %.') from exc
    if rate not in (Decimal('0'), Decimal('20')):
        raise ValueError('TVA autorisée : 0 % ou 20 %.')
    return rate


@dataclass(frozen=True)
class MRRInputRow:
    scenario: str
    client: str
    project_code: str
    product: str
    frequency: str
    period: Any
    mrr: Any
    opening_mrr: Any = None
    vat_percent: Any = None

    def normalized(self) -> "MRRInputRow":
        return MRRInputRow(str(self.scenario or "").strip(), str(self.client or "").strip(),
                           str(self.project_code or "").strip(), str(self.product or "").strip(),
                           str(self.frequency or "").strip(), normalize_period(self.period),
                           decimal_amount(self.mrr), decimal_amount(self.opening_mrr), normalize_vat(self.vat_percent))

    @property
    def series_key(self) -> tuple[str, str, str, str]:
        return (self.scenario, self.client, self.project_code, self.product)

@dataclass(frozen=True)
class CalculationIssue:
    code: str
    message: str
    severity: str = "ERROR"
    blocking: bool = True
    key: tuple[str, ...] | None = None
    period: date | None = None

@dataclass(frozen=True)
class MRRCalculatedRow:
    scenario: str
    client: str
    project_code: str
    product: str
    frequency: str
    period: date
    mrr: Decimal
    previous_mrr: Decimal
    carry_over: Decimal
    new_mrr: Decimal
    upsell: Decimal
    downsell: Decimal
    churn: Decimal
    bridge_gap: Decimal
    identity_gap: Decimal

    @property
    def key(self) -> tuple[str, str, str, str, date]:
        return (self.scenario, self.client, self.project_code, self.product, self.period)

@dataclass
class CalculationResult:
    rows: list[MRRCalculatedRow] = field(default_factory=list)
    issues: list[CalculationIssue] = field(default_factory=list)

    @property
    def valid(self) -> bool:
        return not any(issue.blocking for issue in self.issues)

    @property
    def blocking_issues(self) -> list[CalculationIssue]:
        return [issue for issue in self.issues if issue.blocking]

def as_rows(values: Iterable[MRRInputRow | dict[str, Any]]) -> list[MRRInputRow]:
    rows = []
    for value in values:
        row = value if isinstance(value, MRRInputRow) else MRRInputRow(**value)
        rows.append(row.normalized())
    return rows
