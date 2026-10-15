"""Données PS distinctes des stocks et mouvements MRR (montants mensuels HT)."""
from dataclasses import dataclass, replace
from typing import Any

from .schema import decimal_amount, normalize_period, normalize_vat


@dataclass(frozen=True)
class ProfessionalServiceRow:
    scenario: str  # Libellé source, jamais réduit implicitement à BC/SF.
    client: str
    period: Any
    amount_ht: Any
    project_code: str | None = None
    product: str | None = None
    vat_percent: Any = None
    target_scenario: str | None = None
    source_sheet: str | None = None
    source_cell: str | None = None
    source_hash: str | None = None

    def normalized(self):
        def text(value):
            return str(value).strip() if value is not None else ''
        if not text(self.scenario) or not text(self.client):
            raise ValueError('Scénario et client PS obligatoires.')
        if self.target_scenario not in (None, 'BC', 'SF'):
            raise ValueError('Correspondance PS attendue : BC, SF ou non renseignée.')
        return replace(self, scenario=text(self.scenario), client=text(self.client),
                       project_code=text(self.project_code) or None,
                       product=text(self.product) or None,
                       period=normalize_period(self.period),
                       amount_ht=decimal_amount(self.amount_ht, allow_none=False),
                       vat_percent=normalize_vat(self.vat_percent))

    @property
    def key(self):
        return (self.scenario, self.client, self.project_code, self.product, self.period)
