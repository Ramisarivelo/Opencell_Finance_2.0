from datetime import date
import pandas as pd
import pytest
from opencell.ui.mrr_manager import _assistant_amount, INPUT_COLUMNS, _recalculate


def frame(values):
    return pd.DataFrame([['Client', 'P', 'Licence', 'Annual', date(2026, month, 1), amount]
                         for month, amount in values], columns=INPUT_COLUMNS)


def test_empty_and_constant_do_not_scale_annual_mrr():
    data = frame([(1, 100)])
    args = (data, 'Client', 'P', 'Licence', date(2026, 2, 1))
    assert _assistant_amount(*args, 'Vide — saisie mois par mois', 90) is None
    assert _assistant_amount(*args, 'Montant mensuel constant', 90) == 90


def test_reconduction_keeps_zero_and_ignores_future_and_other_products():
    data = frame([(1, 100), (2, 0), (4, 999)])
    data.loc[len(data)] = ['Client', 'P', 'Autre', 'Annual', date(2026, 2, 1), 800]
    assert _assistant_amount(data, 'Client', 'P', 'Licence', date(2026, 3, 1), 'Reconduction', 999) == 0


def test_missing_history_or_latest_blank_is_not_zero():
    for data in [frame([]), frame([(1, 100), (2, None)])]:
        with pytest.raises(ValueError, match='Aucun montant'):
            _assistant_amount(data, 'Client', 'P', 'Licence', date(2026, 3, 1), 'Reconduction', 0)


def test_amount_change_recalculates_successor():
    data = frame([(1, 100), (2, 150), (3, 100)])
    _, result, grid = _recalculate('SF', data)
    assert not result.issues
    assert grid.iloc[1]['Upsell'] == 50
    assert grid.iloc[2]['Downsell'] == -50
