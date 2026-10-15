"""Consolidation des revenus prévus : un montant par mois, jamais les mouvements."""
from dataclasses import dataclass
from decimal import Decimal
import pandas as pd

from .professional_services import ProfessionalServiceRow
from .import_excel import _label

PS_LABELS = {'ps', 'professional services', 'professional service', 'professionnal service',
             'services professionnels', 'non recurring'}


@dataclass
class Consolidation:
    annual: pd.DataFrame
    monthly: pd.DataFrame
    recurring: pd.DataFrame
    services: pd.DataFrame
    controls: pd.DataFrame


def consolidate(mrr_rows, ps_rows=None, mapping=None):
    mrr = [r.normalized() for r in mrr_rows]
    ps = [(r if isinstance(r, ProfessionalServiceRow) else ProfessionalServiceRow(**r)).normalized()
          for r in (ps_rows or [])]
    mapping = mapping or {}
    issues, blocked = [], set()
    def control(code, message, scenario=None, year=None):
        issues.append({'Contrôle': code, 'Scénario': scenario, 'Année': year, 'Information': message})
    def target(r):
        return mapping.get(r.scenario) or r.target_scenario or r.scenario
    sources = {}
    for r in ps:
        sources.setdefault(target(r), set()).add(r.scenario)
    if any(len(s) > 1 for s in sources.values()):
        raise ValueError('Deux scénarios PS ne peuvent pas être fusionnés dans le même scénario.')
    if any(v not in (None, 'BC', 'SF') for v in mapping.values()):
        raise ValueError('Correspondance attendue : BC, SF ou scénario source conservé.')
    mr, pr, groups = {}, {}, set()
    recurring, services, seen = [], [], set()
    for r in mrr:
        scenario = 'SF' if r.scenario == 'MC' else r.scenario
        key = (scenario, r.client, r.project_code, r.product, r.period)
        group = (scenario, r.period.year)
        groups.add(group)
        if _label(r.product) in PS_LABELS:
            control('PS_EXCLU_DU_MRR', 'Ligne identifiée PS : exclue du revenu récurrent ; utiliser le détail PS dédié.', *group)
            continue
        if key in seen or r.mrr is None:
            blocked.add(group)
            control('MRR_INVALIDE', 'Doublon ou montant vide : total combiné non disponible.', *group)
            continue
        seen.add(key)
        mr[(scenario, r.period)] = mr.get((scenario, r.period), Decimal(0)) + r.mrr
        recurring.append({'Scénario': scenario, 'Client': r.client, 'Projet': r.project_code,
                          'Produit': r.product, 'Mois': r.period, 'Montant HT (€)': float(r.mrr)})
    ps_seen = set()
    series = {}
    for key in seen:
        series.setdefault(key[:-1], set()).add(key[-1])
    for identity, periods in series.items():
        first, last = min(periods), max(periods)
        from datetime import date
        current = first
        while current <= last:
            if current not in periods:
                blocked.add((identity[0], current.year))
                control('MOIS_MRR_MANQUANT', f'{identity[1]} / {identity[2]} / {identity[3]} : {current:%m/%Y} absent.', identity[0], current.year)
            current = date(current.year+(current.month==12), current.month%12+1, 1)
    for r in ps:
        scenario = target(r)
        key = (scenario, r.client, r.project_code, r.product, r.period)
        group = (scenario, r.period.year)
        groups.add(group)
        if key in ps_seen:
            raise ValueError('Observation PS dupliquée dans la consolidation.')
        ps_seen.add(key)
        if r.project_code and r.product and key in seen:
            blocked.add(group)
            control('CHEVAUCHEMENT', 'Même identité/mois dans MRR et PS : vérifier le classement ; total combiné bloqué.', *group)
        pr[(scenario, r.period)] = pr.get((scenario, r.period), Decimal(0)) + r.amount_ht
        services.append({'Scénario': r.scenario, 'Scénario consolidé': scenario, 'Client': r.client,
            'Projet': r.project_code, 'Produit': r.product, 'Mois': r.period,
            'Montant HT (€)': float(r.amount_ht), 'TVA (%)': None if r.vat_percent is None else float(r.vat_percent),
            'Feuille source': r.source_sheet, 'Cellule source': r.source_cell, 'Empreinte source': r.source_hash})
    control('PERIMETRE', 'MRR = revenus récurrents prévus selon la saisie HT. Les libellés PS reconnus sont exclus ; un libellé ambigu reste à vérifier métier.')
    if any(not r.project_code or not r.product for r in ps):
        control('IDENTITES_PS_INCOMPLETES', 'Sans projet/produit, le non-chevauchement avec le MRR ne peut pas être prouvé automatiquement.')
    monthly, annual = [], []
    for scenario, year in sorted(groups):
        mk = sorted(k for k in mr if k[0] == scenario and k[1].year == year)
        pk = sorted(k for k in pr if k[0] == scenario and k[1].year == year)
        # Ne pas inventer des zéros pour un périmètre absent ou un mois non fourni.
        for key in sorted(set(mk) | set(pk)):
            a, b = mr.get(key), pr.get(key)
            monthly.append({'Scénario': scenario, 'Mois': key[1], 'Récurrent HT (€)': a,
                            'PS HT (€)': b, 'Total HT (€)': a+b if a is not None and b is not None and (scenario,year) not in blocked else None})
        a = sum((mr[k] for k in mk), Decimal(0)) if mk else None
        b = sum((pr[k] for k in pk), Decimal(0)) if pk else None
        same_months = {k[1] for k in mk} == {k[1] for k in pk} and bool(mk)
        closing = next((mr[k] for k in mk if k[1].month == 12), None)
        status = 'Année complète' if same_months and len(mk) == 12 else 'Période partielle ou couvertures différentes'
        if not same_months:
            control('COUVERTURES_DIFFERENTES', 'Total combiné indisponible : aligner les scénarios et les mois MRR/PS (zéro explicite si confirmé).', scenario,year)
        annual.append({'Scénario': scenario, 'Année': year, 'Revenus récurrents HT (€)': a,
            'Revenus PS HT (€)': b, 'Total combiné HT (€)': a+b if same_months and (scenario,year) not in blocked else None,
            'Mois MRR': len(mk), 'Mois PS': len(pk), 'Couverture': status,
            'MRR décembre HT (€)': closing, 'ARR décembre HT (€)': closing*12 if closing is not None else None})
    def frame(records):
        return pd.DataFrame([{k: float(v) if isinstance(v, Decimal) else v for k,v in r.items()} for r in records])
    services_frame = frame(services).reindex(columns=['Scénario', 'Scénario consolidé', 'Client',
        'Projet', 'Produit', 'Mois', 'Montant HT (€)', 'TVA (%)', 'Feuille source', 'Cellule source', 'Empreinte source'])
    return Consolidation(frame(annual), frame(monthly), frame(recurring), services_frame, frame(issues))


def append_consolidation(workbook, report, *, ps_version=None, scope='Version de travail'):
    """Valeurs calculées par l'application, traçables et lisibles sans recalcul Excel."""
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter
    def table(sheet, frame, start=1):
        for col, label in enumerate(frame.columns, 1):
            cell = sheet.cell(start, col, label)
            cell.font = Font(bold=True)
            cell.fill = PatternFill('solid', fgColor='D9EAF7')
            sheet.column_dimensions[get_column_letter(col)].width = min(45, max(18,len(label)+2))
        for ri, row in enumerate(frame.itertuples(index=False), start+1):
            for ci, value in enumerate(row, 1):
                cell = sheet.cell(ri,ci, None if pd.isna(value) else value)
                if isinstance(value,str): cell.data_type = 's'  # Un nom client n'est pas une formule.
                if isinstance(value,(float,Decimal)): cell.number_format = '#,##0.00'
                if frame.columns[ci-1] == 'Mois': cell.number_format = 'mm/yyyy'
        sheet.freeze_panes = f'A{start+1}'
    summary = workbook['Summary'] if 'Summary' in workbook.sheetnames else workbook.create_sheet('Summary',0)
    start = summary.max_row+3
    summary.cell(start,1,'Revenus annuels consolidés — EUR HT — '+scope)
    summary.cell(start+1,1,'Sommes mensuelles prévues ; ARR = 12 × MRR décembre. Blanc = indisponible. Contrôler les couvertures.')
    summary.cell(start+2,1,'Brouillon PS : '+(ps_version or 'non enregistré / version de travail'))
    table(summary, report.annual, start+4)
    for name, frame in [('Revenus mensuels',report.monthly),('Détail récurrent',report.recurring),
                         ('Professional Services',report.services),('Contrôles consolidation',report.controls)]:
        table(workbook.create_sheet(name),frame)


def export_services(rows, *, version_id=None, scope='Version de travail'):
    from openpyxl import Workbook
    from io import BytesIO
    report = consolidate([], rows)
    workbook = Workbook()
    workbook.active.title = 'Summary'
    append_consolidation(workbook,report,ps_version=version_id,scope=scope)
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()
