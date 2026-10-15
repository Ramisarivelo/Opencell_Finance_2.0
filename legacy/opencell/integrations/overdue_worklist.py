"""File de travail et propositions locales, sans écriture dans l'historique."""
import pandas as pd
from .pennylane.overdue import EXPECTED, expected_date, business_date

ID = 'Pennylane Invoice ID'
VIEWS = ['À traiter', 'Déjà traitées', 'Toutes']


def worklist(frame, revisions, report, reference):
    result = frame.drop_duplicates(ID)[[ID, 'Invoice ID', EXPECTED]].copy()
    result['Statut'] = result[ID].astype(str).map(
        lambda key: 'Déjà traitées' if key in revisions else 'À traiter')
    reasons = {} if report.empty else report.set_index(ID)['Motif'].to_dict()
    result['Motif'] = result[ID].map(reasons).fillna('')
    result['Prévision dépassée'] = result[EXPECTED].map(
        lambda value: business_date(value) is not None and business_date(value) < reference)
    return result


def visible_ids(queue, view):
    if view == 'Toutes': selected = queue
    else: selected = queue[queue['Statut']==view]
    return set(selected[ID].astype(str))


def propose(frame, ids, days):
    proposed = frame.copy()
    mask = proposed[ID].astype(str).isin(ids)
    proposed.loc[mask, EXPECTED] = proposed.loc[mask, 'Due date'].map(lambda d: expected_date(d, days=days))
    preview = frame.loc[mask, [ID, 'Invoice ID', EXPECTED]].copy()
    preview = preview.rename(columns={EXPECTED: 'Ancienne date'})
    preview['Nouvelle date'] = proposed.loc[mask, EXPECTED]
    preview['Motif de révision'] = f'Échéance + {days} jours'
    return proposed, preview.drop_duplicates(ID)


def merge_manual(frame, displayed, edits):
    result = frame.copy()
    changed = set()
    for position, values in edits.items():
        if EXPECTED not in values: continue
        invoice = str(displayed.iloc[int(position)][ID])
        result.loc[result[ID].astype(str)==invoice, EXPECTED] = business_date(values[EXPECTED])
        changed.add(invoice)
    return result, changed
