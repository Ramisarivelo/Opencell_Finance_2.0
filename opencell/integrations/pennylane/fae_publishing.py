"""Publication FAE : même contrat API et reprise persistante que le PCA."""
import json
from decimal import Decimal, InvalidOperation

from .pca_publishing import PcaPublisher, all_pages, plan, text


def prepare_fae(journal, closing, refs, journal_id, account_ids):
    allowed = {'706', '4181', '44587'}
    if 'Numéro de compte' not in journal:
        raise ValueError('Colonne Numéro de compte manquante.')
    if not {text(v).removesuffix('.0') for v in journal['Numéro de compte']} <= allowed:
        raise ValueError('Comptes FAE autorisés : 706, 4181 et 44587.')
    # Une correspondance choisie manuellement ne doit pas changer le compte métier.
    accounts = {str(a['id']): str(a['number']) for a in refs['accounts']}
    for number, identity in account_ids.items():
        if accounts.get(str(identity)) != number:
            raise ValueError(f'Le compte Pennylane choisi doit correspondre exactement à {number}.')
    try:
        prepared = plan(journal, closing, refs, journal_id, account_ids, cutoff_type='FAE')
    except ValueError as exc:
        raise ValueError(str(exc).replace('PCA', 'FAE')) from exc
    prepared['fae_credit_account_ids'] = sorted({
        int(a['id']) for a in refs['accounts'] if str(a['number']) in {'706', '44587'}})
    return prepared


class FaePublisher(PcaPublisher):
    cutoff_type = 'FAE'

    def check_before_creation(self, prepared):
        # Lire uniquement la clôture cible, pas tout l'historique ni les factures.
        payload = prepared['payload']
        account_ids = prepared['fae_credit_account_ids']
        if not account_ids:
            raise ValueError('Comptes FAE introuvables : contrôle des doublons impossible.')
        lines = all_pages(self.client, '/ledger_entry_lines', {'filter': json.dumps([
            {'field': 'date', 'operator': 'eq', 'value': payload['date']},
            {'field': 'journal_id', 'operator': 'eq', 'value': payload['journal_id']},
            {'field': 'ledger_account_id', 'operator': 'in', 'value': account_ids},
        ])})
        for line in lines:
            try:
                debit, credit = Decimal(str(line['debit'])), Decimal(str(line['credit']))
                if not debit.is_finite() or not credit.is_finite():
                    raise ValueError('Montant non fini')
            except (KeyError, InvalidOperation, ValueError) as exc:
                raise ValueError('Lecture FAE invalide : contrôle des doublons impossible.') from exc
            if debit == 0 and credit != 0:
                raise ValueError('Des lignes FAE existent déjà dans SIT à cette clôture. '
                                 'Rapprochez-les avant toute nouvelle création.')
