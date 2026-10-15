"""Rapprochement en lecture seule : conserver les dates, actualiser les données sources."""
import json
from decimal import Decimal
import pandas as pd

from .pennylane.overdue import EXPECTED, business_date


def reconcile(snapshot, corrections):
    if snapshot.get('complete') is not True:
        raise ValueError('Rapprochement refusé : extraction complète non confirmée.')
    company = str(snapshot['company_id'])
    saved = {r['invoice_id']: r for r in corrections if str(r['company_id']) == company}
    revisions = {key: r['revision'] for key,r in saved.items()}
    frame = snapshot['rows'].copy()
    report, present = [], set()
    reference = business_date(snapshot.get('as_of_date'))
    if reference is None:
        raise ValueError('Date de référence du rapprochement invalide.')
    def canonical(value):
        if value is None or pd.isna(value): return ''
        return str(value)
    def lines_signature(rows):
        fields = ['Invoice Line ID','Invoice date','Due date','Billable customer','Currency',
                  'Amount Incl VAT','Base Amount Ex VAT']
        amounts = {'Amount Incl VAT','Base Amount Ex VAT'}
        return sorted(tuple(format(Decimal(str(row[f])).normalize(), 'f') if f in amounts else canonical(row.get(f))
                            for f in fields) for row in rows)
    for invoice,group in frame.groupby('Pennylane Invoice ID'):
        invoice = str(invoice)
        present.add(invoice)
        correction = saved.get(invoice)
        reasons = []
        status = 'Nouvelle / non traitée'
        restored = None
        if correction:
            restored = business_date(correction['expected_date'])
            if restored is None:
                raise ValueError(f'Date enregistrée invalide pour la facture {invoice}.')
            frame.loc[group.index, EXPECTED] = restored
            status = 'Déjà traitée'
            previous = json.loads(correction['source_json'])
            if lines_signature(previous['lines']) != lines_signature(group.to_dict(orient='records')):
                reasons.append('Échéance, facture, client, devise, montants ou lignes modifiés depuis la validation')
            current_balance = snapshot['balances'][snapshot['balances']['Pennylane Invoice ID'].astype(str)==invoice]
            old_balances = previous.get('balance', [])
            if old_balances and not current_balance.empty:
                old = Decimal(str(old_balances[0]['Remaining Amount with VAT']))
                new = Decimal(str(current_balance.iloc[0]['Remaining Amount with VAT']))
                if new != old:
                    reasons.append('Solde restant diminué (paiement partiel possible)' if new < old else 'Solde restant augmenté')
            if restored < max(group['Invoice date']):
                reasons.append('Date sauvegardée antérieure à la nouvelle date de facture : corriger avant enregistrement/export')
            if reasons: status = 'À vérifier'
        expired = restored is not None and restored < reference
        if expired: reasons.append('Prévision dépassée ; date conservée sans report automatique')
        report.append({'Pennylane Invoice ID': invoice, 'Facture': str(group.iloc[0]['Invoice ID']),
                       'Statut': status, 'Date restaurée': restored, 'Prévision dépassée': expired,
                       'Motif': ' ; '.join(reasons)})
    # Absence != paiement. Seule une preuve explicite et cohérente permet ce statut.
    for invoice in sorted(set(saved)-present):
        observed = snapshot.get('invoice_states', {}).get(invoice)
        paid = observed is not None and observed.get('paid_confirmed') is True
        report.append({'Pennylane Invoice ID': invoice, 'Facture': observed.get('number',invoice) if observed else invoice,
            'Statut': 'Payée confirmée' if paid else 'Absente / à vérifier',
            'Date restaurée': business_date(saved[invoice]['expected_date']), 'Prévision dépassée': False,
            'Motif': 'Paiement confirmé par Pennylane ; historique conservé' if paid else
                     'Absente des retards exploitables ; aucune conclusion de paiement ni suppression'})
    return frame, pd.DataFrame(report), revisions
