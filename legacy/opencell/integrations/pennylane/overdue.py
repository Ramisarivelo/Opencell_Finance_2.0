"""Lecture des retards ; prévisions locales sans modification des échéances."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from io import BytesIO
import json
import pandas as pd
from .pca_publishing import all_pages

EXPECTED = 'Date payment expected'
COLUMNS = ['Invoice ID', 'Invoice Line ID', 'Amount Incl VAT', 'Base Amount Ex VAT',
           'Invoice date', 'Due date', 'Billable customer', EXPECTED,
           'Currency', 'Days past due', 'Aging bucket', 'Pennylane Invoice ID']
WRITE_BLOCK_REASON = ('Envoi automatique non disponible : « Date de paiement attendu » appartient au Plan de trésorerie '
    'Pennylane. Aucun endpoint public de mise à jour de cette prévision n’a été identifié dans la documentation consultée. '
    'Les dates restent locales et exportables. L’échéance contractuelle (deadline) reste inchangée.')

def business_date(value):
    if value is None or pd.isna(value): return None
    if isinstance(value, datetime): return value.date()
    if isinstance(value, date): return value
    if isinstance(value, str):
        try: return date.fromisoformat(value.strip())
        except ValueError: pass
    return None

def expected_date(due, today=None, *, days=60):
    """Prévision locale : échéance + délai ; today reste accepté pour compatibilité."""
    due = business_date(due)
    if due is None: raise ValueError('Échéance absente ou invalide.')
    if isinstance(days, bool) or not isinstance(days, int) or days < 0:
        raise ValueError('Le délai doit être un nombre entier positif ou nul de jours.')
    try:
        return due + timedelta(days=days)
    except OverflowError as exc:
        raise ValueError('Le délai dépasse la plage de dates autorisée.') from exc

def number(value):
    try:
        n = Decimal(str(value))
        return n if n.is_finite() else None
    except (InvalidOperation, ValueError): return None

def bucket(days):
    return next((label for upper, label in [(30, '1–30 jours'), (60, '31–60 jours'),
        (90, '61–90 jours'), (180, '91–180 jours')] if days <= upper), '>180 jours')

def extract_overdue(client, *, today=None, progress=None):
    """Factures actuellement impayées et échues avant aujourd'hui, toutes années.

    L'API ne filtre pas paid/deadline : lire les détails seulement après ce filtre local.
    Une erreur réseau ou de pagination bloque le résultat complet.
    """
    today = business_date(today if today is not None else date.today())
    if today is None: raise ValueError('Date de référence invalide.')
    company = client.get_current_company()
    filters = [{'field': 'date', 'operator': 'lteq', 'value': today.isoformat()},
        {'field': 'draft', 'operator': 'eq', 'value': 'false'},
        {'field': 'credit_note', 'operator': 'eq', 'value': 'false'}]
    invoices = all_pages(client, '/customer_invoices', {'filter': json.dumps(filters)})
    rows, audit, balances, customers, seen = [], [], [], {}, set()
    invoice_states = {}
    for position, inv in enumerate(invoices):
        if progress: progress(position + 1, len(invoices))
        identity = str(inv.get('id') or '')
        label = str(inv.get('invoice_number') or identity)
        def reject(reason):
            audit.append({'Invoice ID': label, 'Pennylane Invoice ID': identity, 'Motif': reason})
        if not identity.isdigit() or identity in seen:
            raise ValueError('Identifiant facture absent/dupliqué : lecture non fiable.')
        seen.add(identity)
        invoice_states[identity] = {'number': label,
            'paid_confirmed': inv.get('paid') in (True, 'true', 'True', 1)
                              and number(inv.get('remaining_amount_with_tax')) == Decimal(0)}
        if inv.get('draft') in (True, 'true') or inv.get('credit_note') in (True, 'true') or inv.get('archived_at'): continue
        if inv.get('paid') in (True, 'true', 'True', 1): continue
        if inv.get('paid') not in (False, 'false', 'False', 0):
            reject('Statut payé/non payé inconnu'); continue
        issued, due = business_date(inv.get('date')), business_date(inv.get('deadline'))
        if issued is None or due is None:
            reject('Date facture/échéance invalide'); continue
        if issued > today or due >= today: continue
        total, remaining = number(inv.get('currency_amount')), number(inv.get('remaining_amount_with_tax'))
        if total is None or remaining is None:
            reject('Montant ou solde invalide'); continue
        if total <= 0 or remaining <= 0: continue
        currency = str(inv.get('currency') or '').strip()
        if not currency:
            reject('Devise absente'); continue
        customer = inv.get('customer') or {}
        cid = str(customer.get('id') or '') if isinstance(customer, dict) else str(customer)
        if not cid.isdigit():
            reject('Identifiant client absent'); continue
        if cid not in customers:
            obj = client.get('/customers/' + cid)
            if not isinstance(obj, dict) or str(obj.get('id')) != cid: raise ValueError('Référentiel client incohérent.')
            customers[cid] = (obj.get('name') or obj.get('company_name') or
                ' '.join(str(obj.get(k) or '') for k in ('first_name', 'last_name')).strip())
        if not customers[cid]:
            reject('Nom client absent'); continue
        lines = all_pages(client, f'/customer_invoices/{identity}/invoice_lines')
        if not lines:
            reject('Aucune ligne de facture'); continue
        prepared, ids = [], set()
        for line in lines:
            lid = str(line.get('id') or '')
            gross, tax = number(line.get('currency_amount')), number(line.get('currency_tax'))
            # HT = TTC - TVA, dans la même devise ; jamais un total facture répliqué.
            if not lid.isdigit() or lid in ids or gross is None or tax is None:
                reject('Lignes incomplètes : ID, TTC ou TVA invalides'); prepared = []; break
            ids.add(lid)
            prepared.append({'Invoice ID': label, 'Invoice Line ID': lid,
                'Amount Incl VAT': float(gross), 'Base Amount Ex VAT': float(gross-tax),
                'Invoice date': issued, 'Due date': due, 'Billable customer': customers[cid],
                EXPECTED: expected_date(due, today), 'Currency': currency,
                'Days past due': (today-due).days, 'Aging bucket': bucket((today-due).days),
                'Pennylane Invoice ID': identity})
        if not prepared: continue
        if abs(sum(number(r['Amount Incl VAT']) for r in prepared)-total) > Decimal('0.02'):
            reject('Somme TTC des lignes différente du total facture'); continue
        rows.extend(prepared)
        # Soldes conservés une seule fois par facture, même pour une facture multi-lignes.
        balances.append({'Pennylane Invoice ID': identity, 'Invoice ID': label,
            'Billable customer': customers[cid], 'Currency': currency, 'Remaining Amount with VAT': float(remaining)})
    return {'rows': pd.DataFrame(rows, columns=COLUMNS), 'audit': pd.DataFrame(audit),
        'balances': pd.DataFrame(balances), 'company_id': str(company.id), 'company_name': company.name,
        # Alias technique conservé pour les consommateurs existants (Power BI inchangé).
        'cutoff': today.isoformat(), 'as_of_date': today.isoformat(),
        'scope': 'current_overdue', 'formula_today': today.isoformat(), 'formula_days': 60,
        'complete': True, 'invoice_states': invoice_states,
        'read_at': datetime.now(timezone.utc).isoformat(), 'invoices_scanned': len(invoices)}

def validate_edits(original, edited):
    fixed = [c for c in COLUMNS if c != EXPECTED]
    if list(edited.columns) != COLUMNS or not original[fixed].equals(edited[fixed]):
        raise ValueError('Les identifiants et données sources ne peuvent pas être modifiés.')
    result = edited.copy()
    result[EXPECTED] = result[EXPECTED].map(business_date)
    if result[EXPECTED].isna().any(): raise ValueError('Une date attendue est vide ou invalide.')
    if (result[EXPECTED] < result['Invoice date']).any(): raise ValueError('Date attendue antérieure à la facture.')
    if result.groupby('Pennylane Invoice ID')[EXPECTED].nunique().gt(1).any():
        raise ValueError('Plusieurs dates attendues pour une même facture : harmonisez ses lignes.')
    return result


def excel_export(frame, snapshot):
    buffer = BytesIO()
    with pd.ExcelWriter(buffer, engine='openpyxl') as writer:
        frame.to_excel(writer, sheet_name='Overdue invoices', index=False)
        snapshot['balances'].to_excel(writer, sheet_name='Soldes par facture', index=False)
        snapshot['audit'].to_excel(writer, sheet_name='Anomalies', index=False)
        pd.DataFrame([{'Date de référence': snapshot.get('as_of_date', snapshot['cutoff']), 'Lecture UTC': snapshot['read_at'],
            'Date calcul': snapshot['formula_today'],
            'Règle': (f"Due date + {snapshot['formula_days']} jours" if 'formula_days' in snapshot
                      else 'MAX(Due date + 60 jours, fin du mois actuel) — ancienne extraction'),
            'Modification manuelle': 'Les dates du tableau peuvent déroger à la formule appliquée.',
            'Limite': 'État impayé actuel, pas historique', 'Destination': 'Source Overdue_invoices_XLS pour Power BI ; aucun envoi à Pennylane'}]).to_excel(writer, sheet_name='Méthode', index=False)
        for sheet in writer.book:
            sheet.freeze_panes = 'A2'
            sheet.auto_filter.ref = sheet.dimensions
            for cells in sheet.columns: sheet.column_dimensions[cells[0].column_letter].width = 24
            for row in sheet:
                for cell in row:
                    if cell.data_type == 'f': cell.data_type = 's'
    return buffer.getvalue()
