"""Préparation des composantes produit FAE selon les règles de saisie confirmées."""
import re
from datetime import datetime
from decimal import Decimal, InvalidOperation
import pandas as pd
from opencell.cutoff.schema import FAE_COLUMNS
from opencell.cutoff.fae import apply_computations
from opencell.cutoff.journal import build_fae_journal


def prepare_fae_input(result):
    records, issues = [], []
    if result.status != 'available' or not result.history_complete:
        return pd.DataFrame(columns=FAE_COLUMNS), issues
    for item in result.rows:
        raw=item['source']; identifier=raw.get('id')
        if item.get('account_number') != '706':
            issues.append({'ID ligne':identifier,'Motif':'Composante TVA conservée dans l’audit, non chargée comme facture.'})
            continue
        try:
            amount=Decimal(str(raw.get('credit')))
            if not amount.is_finite() or amount<=0: raise ValueError()
        except (InvalidOperation,ValueError):
            issues.append({'ID ligne':identifier,'Motif':'Montant HT nul, négatif ou invalide : ligne non chargée.'})
            continue
        label=str(raw.get('label') or '').strip()
        # Format constaté : prestation \ période \ client. Pas de déduction du préfixe tronqué.
        parts=[x.strip() for x in re.split(r'[\\|]',label) if x.strip()]
        client=parts[-1] if len(parts)>=3 else None
        dates=re.findall(r'\b(\d{2}/\d{2}/(?:\d{4}|\d{2}))\b', label)
        start=end=None
        if len(dates)==2:
            try:
                def parse(text):
                    d,m,y=text.split('/'); y=('20'+y) if len(y)==2 else y
                    return datetime.strptime(f'{d}/{m}/{y}','%d/%m/%Y').date()
                start,end=map(parse,dates)
                if start>end: raise ValueError()
            except ValueError:
                start=end=None
                issues.append({'ID ligne':identifier,'Motif':'Période invalide dans le libellé : dates laissées vides.'})
        categories=item.get('destination_pl_labels',[])
        analytic=categories[0] if len(categories)==1 else None
        if not client or not analytic or not label:
            issues.append({'ID ligne':identifier,'Motif':'Client, libellé ou code analytique absent/ambigu : saisie obligatoire avant génération.'})
        records.append({'Client':client,'Libellé facture':label,'Montant HT':amount,
            'Code analytique':analytic,'TVA %':Decimal('0.20'),'N° compte':'706',
            'Date début':start,'Date fin':end,'Date facturation anticipée':None,'Raisons':None,'Actions':None})
    return apply_computations(pd.DataFrame(records,columns=FAE_COLUMNS),{}),issues


def generate_prepared_fae(frame, closing):
    """Génération locale explicite 706/4181/44587, sans réutiliser la TVA source comme HT."""
    computed=apply_computations(frame,{})
    if computed.empty: raise ValueError('Aucune ligne produit FAE à générer.')
    for pos,(_,row) in enumerate(computed.iterrows(),1):
        for name in ['Client','Libellé facture','Code analytique']:
            if pd.isna(row.get(name)) or not str(row.get(name)).strip():
                raise ValueError(f'Ligne {pos} : {name} obligatoire.')
        if str(row.get('N° compte'))!='706': raise ValueError(f'Ligne {pos} : compte produit attendu 706.')
        amount=Decimal(str(row.get('Montant HT')))
        if not amount.is_finite() or amount<=0: raise ValueError(f'Ligne {pos} : HT strictement positif obligatoire.')
    journal=build_fae_journal(computed,closing,['valide']*len(computed))
    for index,row in journal.iterrows():
        source=computed.iloc[int(row['Ligne source'])-1]
        journal.at[index,'Libellé de ligne']=source['Libellé facture']
        credit=row['Crédit']
        credited=credit is not None and not pd.isna(credit) and Decimal(str(credit))!=0
        journal.at[index,'Famille de catégories']='Destination P&L' if credited else None
        journal.at[index,'Catégorie']=source['Code analytique'] if credited else None
    return computed,journal
