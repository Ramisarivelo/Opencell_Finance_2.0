"""Frozen native serving payload. No fit, optimisation or model selection here."""
from __future__ import annotations
from dataclasses import dataclass
from opencell_payment.baselines import MedianBaselineModel
from opencell_payment.survival_models import CoxPHFit
from opencell_payment.rsf import RSFFit

METHODS = frozenset({"AUTO", "B3_CLIENT_MEDIAN", "COX_P50", "RSF_P50"})

@dataclass(frozen=True)
class FrozenClientSelector:
    """Route table exported after validation, not inferred from test scores."""
    routes: tuple[tuple[str, str], ...]
    default_method: str | None

    def method_for(self, client_id: str) -> str | None:
        return dict(self.routes).get(client_id, self.default_method)

    def validate(self) -> None:
        if len(dict(self.routes)) != len(self.routes):
            raise ValueError("SELECTOR_DUPLICATE_CLIENT")
        if any(not c or m not in METHODS for c, m in self.routes):
            raise ValueError("SELECTOR_ROUTE_UNSUPPORTED")
        if self.default_method is not None and self.default_method not in METHODS:
            raise ValueError("SELECTOR_DEFAULT_UNSUPPORTED")

@dataclass(frozen=True)
class FrozenNativeBundle:
    model_version: str
    rules_version: str
    feature_version: str
    trained_through: str
    selector: FrozenClientSelector
    median: MedianBaselineModel | None
    cox: CoxPHFit | None
    rsf: RSFFit | None
