"""Simulation pure d'une opération sur un mouvement MRR (aucune sauvegarde)."""
from dataclasses import dataclass, replace
from datetime import date
from decimal import Decimal
from typing import Any, Iterable

from .calculations import calculate_mrr
from .movements import MOVEMENTS
from .schema import MRRInputRow, MRRCalculatedRow, OpeningConvention, as_rows, decimal_amount, normalize_period


class MovementOperationError(ValueError):
    """Opération refusée sans modification des données."""


@dataclass(frozen=True)
class MovementOperation:
    scenario: str
    client: str
    project_code: str
    product: str
    period: Any
    action: str  # add, modify, cancel (alias UI: delete)
    movement: str  # New, Upsell, Downsell, Churn
    scope: str  # month, period, future
    amount: Any = None  # nouveau montant signé du mouvement, pas un incrément
    end_period: Any = None  # obligatoire uniquement pour scope=period
    frequency: str | None = None  # attribut de toute la série, pas du montant mensuel


@dataclass(frozen=True)
class MovementChange:
    period: date
    before: MRRCalculatedRow
    after: MRRCalculatedRow


@dataclass(frozen=True)
class MovementSimulation:
    operation: MovementOperation
    before_rows: tuple[MRRInputRow, ...]
    after_rows: tuple[MRRInputRow, ...]
    before_calculated: tuple[MRRCalculatedRow, ...]
    after_calculated: tuple[MRRCalculatedRow, ...]
    delta: Decimal
    affected_periods: tuple[date, ...]
    changes: tuple[MovementChange, ...]  # inclut le successeur recalculé
    notes: tuple[str, ...]


def _checked_calculation(rows, convention):
    if any(row.opening_mrr is not None and row.opening_mrr < 0 for row in rows):
        raise MovementOperationError("Une ouverture MRR négative doit être corrigée.")
    result = calculate_mrr(rows, opening_convention=convention)
    if result.blocking_issues:
        raise MovementOperationError("Données MRR invalides : " + "; ".join(
            issue.message for issue in result.blocking_issues))
    return result.rows


def simulate_movement(values: Iterable[MRRInputRow | dict], operation: MovementOperation, *,
                      opening_convention: OpeningConvention = OpeningConvention.NEW_CONTRACT) -> MovementSimulation:
    """Décale les MRR sources ; conserve l'ordre, les ouvertures et les autres séries.

    Une portée future s'arrête au dernier mois disponible, sans créer de mois.
    Une portée limitée peut produire un mouvement compensatoire au mois suivant.
    Les variations ultérieures restent identiques dans la portée ; leur libellé
    peut changer lorsque le nouveau niveau MRR atteint ou quitte zéro.
    """
    try:
        rows = as_rows(values)
        start = normalize_period(operation.period)
        convention = OpeningConvention(opening_convention)
        amount = decimal_amount(operation.amount)
    except (TypeError, ValueError) as exc:
        raise MovementOperationError(str(exc)) from exc
    # ``cancel`` est le code historique ; ``delete`` est accepté pour les
    # appels externes qui reprennent le libellé de l'interface « Supprimer ».
    action = "cancel" if operation.action == "delete" else operation.action
    if action not in {"add", "modify", "cancel"}:
        raise MovementOperationError("Action attendue : add, modify ou delete.")
    if operation.scope not in {"month", "period", "future"}:
        raise MovementOperationError("Portée attendue : month, period ou future.")
    if operation.movement not in MOVEMENTS:
        raise MovementOperationError("Mouvement attendu : New, Upsell, Downsell ou Churn.")
    if operation.frequency is not None and operation.frequency not in {"Monthly", "Annual", "Semi-annual", "Quarterly"}:
        raise MovementOperationError("Fréquence inconnue.")
    if operation.scope != "period" and operation.end_period is not None:
        raise MovementOperationError("Une date de fin ne s'applique qu'à la portée period.")
    key = tuple(str(value).strip() for value in (
        operation.scenario, operation.client, operation.project_code, operation.product))
    before = _checked_calculation(rows, convention)
    series = sorted((row for row in rows if row.series_key == key), key=lambda row: row.period)
    if not series or start not in {row.period for row in series}:
        raise MovementOperationError("Série ou mois d'effet absent ; aucune ligne n'est créée implicitement.")
    try:
        end = (normalize_period(operation.end_period) if operation.scope == "period"
               else start if operation.scope == "month" else series[-1].period)
    except (TypeError, ValueError) as exc:
        raise MovementOperationError(str(exc)) from exc
    if end < start or end not in {row.period for row in series}:
        raise MovementOperationError("Fin de portée invalide ou hors de l'horizon disponible.")
    current = next(row for row in before if row.key == (*key, start))
    active = [name for name, attr in MOVEMENTS.items() if getattr(current, attr) != 0]
    old_amount = getattr(current, MOVEMENTS[operation.movement])
    if action == "add" and active:
        raise MovementOperationError("Un mouvement existe déjà à ce mois ; utilisez modify ou cancel.")
    if action in {"modify", "cancel"} and old_amount == 0:
        raise MovementOperationError("Le mouvement demandé n'existe pas au mois d'effet.")
    if action == "cancel":
        if amount not in (None, Decimal(0)):
            raise MovementOperationError("Une annulation n'accepte pas de nouveau montant non nul.")
        desired = Decimal(0)
    else:
        if amount is None or amount == 0:
            raise MovementOperationError("Saisissez un montant non nul ; pour supprimer, utilisez delete.")
        positive = operation.movement in {"New", "Upsell"}
        if (positive and amount < 0) or (not positive and amount > 0):
            raise MovementOperationError("New/Upsell doivent être positifs, Downsell/Churn négatifs.")
        desired = amount
    delta = desired - old_amount
    affected = tuple(row.period for row in series if start <= row.period <= end)
    updated = []
    for row in rows:
        if row.series_key == key and operation.frequency is not None and action != "cancel":
            row = replace(row, frequency=operation.frequency)
        if row.series_key == key and start <= row.period <= end:
            value = row.mrr + delta
            if value < 0:
                raise MovementOperationError(f"L'opération induit un MRR négatif en {row.period:%m/%Y}.")
            row = replace(row, mrr=value)
        updated.append(row)
    after = _checked_calculation(updated, convention)
    target = next(row for row in after if row.key == (*key, start))
    actual = {name: getattr(target, attr) for name, attr in MOVEMENTS.items()}
    expected = {name: desired if name == operation.movement else Decimal(0) for name in MOVEMENTS}
    if actual != expected:
        raise MovementOperationError(
            "Type ou montant incompatible avec le MRR précédent : New exige zéro avant, "
            "Upsell/Downsell un MRR positif avant et après, Churn un arrêt complet à zéro.")
    before_by_key = {row.key: row for row in before}
    changes = tuple(MovementChange(row.period, before_by_key[row.key], row)
                    for row in sorted(after, key=lambda item: item.key)
                    if row.key[:4] == key and row != before_by_key[row.key])
    notes = []
    if operation.frequency is not None and action != "cancel" and any(
            row.frequency != operation.frequency for row in series):
        notes.append("La fréquence est mise à jour sur toute la série ; le MRR reste mensuel, sans conversion.")
    if any(change.period > end for change in changes):
        notes.append("Le mois suivant la portée comporte un mouvement compensatoire ; vérifiez l'aperçu.")
    for change in changes:
        if change.period > start:
            old_types = {name for name, attr in MOVEMENTS.items() if getattr(change.before, attr) != 0}
            new_types = {name for name, attr in MOVEMENTS.items() if getattr(change.after, attr) != 0}
            if old_types != new_types:
                notes.append(f"Classification recalculée en {change.period:%m/%Y} : "
                             f"{', '.join(sorted(old_types)) or 'aucun'} → "
                             f"{', '.join(sorted(new_types)) or 'aucun'}.")
    normalized_op = replace(operation, action=action, scenario=key[0], client=key[1], project_code=key[2], product=key[3],
                            period=start, amount=desired,
                            end_period=end if operation.scope == "period" else None)
    return MovementSimulation(normalized_op, tuple(rows), tuple(updated), tuple(before), tuple(after),
                              delta, affected, changes, tuple(notes))
