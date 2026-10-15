from copy import deepcopy
from datetime import date
from unittest.mock import patch

import pytest

from test_overdue import Client
from opencell.integrations.pennylane.overdue import EXPECTED, extract_overdue
from opencell.integrations.overdue_history import OverdueHistory
from opencell.integrations.overdue_reconciliation import reconcile


def saved(tmp_path):
    client=Client(); client.invoices[0].update(date='2025-01-01',deadline='2025-02-01')
    source=extract_overdue(client,today=date(2026,10,8))
    edited=source['rows'].copy(); edited[EXPECTED]=date(2028,1,1)
    path=tmp_path/'history.sqlite3'
    with OverdueHistory(path) as repo:
        repo.save(source['rows'],edited,source,baseline=source['rows'],expected_revisions={})
    return path,client


def test_repeated_extractions_restore_2028_without_new_journal(tmp_path):
    path,client=saved(tmp_path)
    for _ in range(3):
        source=extract_overdue(client,today=date(2027,1,1))
        with OverdueHistory(path) as repo:
            frame,report,revisions=reconcile(source,repo.corrections('1'))
            assert frame[EXPECTED].tolist()==[date(2028,1,1)]*2
            assert report.iloc[0]['Statut']=='Déjà traitée'
            assert repo.save(source['rows'],frame,source,baseline=frame,expected_revisions=revisions)['saved']==0
            assert len(repo.history('1'))==1
            other=dict(source,company_id='2')
            assert reconcile(other,repo.corrections('1'))[0][EXPECTED].tolist()==source['rows'][EXPECTED].tolist()


def test_changed_deadline_new_lines_and_partial_balance_keep_date(tmp_path):
    path,client=saved(tmp_path)
    client.invoices[0].update(deadline='2025-03-01',remaining_amount_with_tax='25')
    client.lines.append(dict(id=12,currency_amount='0',currency_tax='0'))
    source=extract_overdue(client,today=date(2026,10,8))
    with OverdueHistory(path) as repo:
        frame,report,_=reconcile(source,repo.corrections('1'))
    assert frame[EXPECTED].tolist()==[date(2028,1,1)]*3
    assert report.iloc[0]['Statut']=='À vérifier'
    assert 'Solde restant diminué' in report.iloc[0]['Motif']
    assert source['balances']['Remaining Amount with VAT'].tolist()==[25]


def test_missing_paid_and_unknown_are_distinguished(tmp_path):
    path,client=saved(tmp_path)
    with OverdueHistory(path) as repo:
        corrections=repo.corrections('1')
        for change,expected in [({'paid':True,'remaining_amount_with_tax':'0'},'Payée confirmée'),
                                 ({'paid':True,'remaining_amount_with_tax':'50'},'Absente / à vérifier')]:
            client.invoices[0].update(change)
            frame,report,_=reconcile(extract_overdue(client,today=date(2026,10,8)),corrections)
            assert frame.empty and report.iloc[0]['Statut']==expected
        client.invoices=[]
        source=extract_overdue(client,today=date(2026,10,8))
        assert reconcile(source,corrections)[1].iloc[0]['Statut']=='Absente / à vérifier'
        source['complete']=False
        with pytest.raises(ValueError,match='complète'): reconcile(source,corrections)
        assert len(repo.history('1'))==1


def test_new_invoice_and_expired_forecast(tmp_path):
    path,client=saved(tmp_path)
    other=deepcopy(client.invoices[0]); other['id']=2; client.invoices.append(other)
    source=extract_overdue(client,today=date(2029,1,1))
    with OverdueHistory(path) as repo:
        frame,report,_=reconcile(source,repo.corrections('1'))
    assert report['Statut'].tolist()==['Déjà traitée','Nouvelle / non traitée']
    assert bool(report.iloc[0]['Prévision dépassée'])
    assert frame[frame['Pennylane Invoice ID']=='1'][EXPECTED].eq(date(2028,1,1)).all()


def test_new_invoice_date_requires_correction_but_does_not_erase_history(tmp_path):
    path,client=saved(tmp_path)
    client.invoices[0].update(date='2028-02-01',deadline='2028-03-01')
    source=extract_overdue(client,today=date(2029,1,1))
    with OverdueHistory(path) as repo:
        frame,report,revisions=reconcile(source,repo.corrections('1'))
        assert 'antérieure' in report.iloc[0]['Motif']
        edited=frame.copy(); edited[EXPECTED]=date(2029,2,1)
        assert repo.save(source['rows'],edited,source,baseline=frame,expected_revisions=revisions)['saved']==1
        assert repo.history('1')[0]['previous_date']=='2028-01-01'
