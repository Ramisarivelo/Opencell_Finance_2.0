"""Import en lecture seule des blocs PS des classeurs historiques Opencell.

Les valeurs cache Excel sont lues, jamais recalculées approximativement.
Les bornes viennent des SUM verticaux ; un format non reconnu est bloqué.
"""
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from io import BytesIO
from pathlib import Path
import hashlib
import re

from .import_excel import ImportIssue, _label, _header, _excel_period, is_ps_project
from .. import scenarios as scenario_table
from .schema import decimal_amount
from .professional_services import ProfessionalServiceRow


@dataclass
class ProfessionalServicesImport:
    source_name: str
    source_hash: str
    rows: list = field(default_factory=list)
    issues: list = field(default_factory=list)
    blocks: list = field(default_factory=list)
    totals: list = field(default_factory=list)
    provenance: list = field(default_factory=list)
    summary_references: list = field(default_factory=list)
    scenario_mapping: dict = field(default_factory=dict)

    @property
    def valid(self):
        return not any(i.blocking for i in self.issues)

    def report(self):
        return dict(source_name=self.source_name, source_hash=self.source_hash,
                    unit='EUR HT', rows=len(self.rows), valid=self.valid,
                    scenario_mapping=self.scenario_mapping, blocks=self.blocks,
                    totals=self.totals, provenance=self.provenance, summary_references=self.summary_references,
                    issues=[i.as_dict() for i in self.issues])


def import_professional_services(source: str | Path | bytes, *, scenario_mapping=None):
    """Retourne lignes PS et diagnostic ; ne sauvegarde pas de brouillon implicite.

    scenario_mapping associe explicitement un nom de feuille à BC/SF. En son
    absence les scénarios source restent utilisables et distincts dans le stockage.
    """
    import openpyxl
    raw = source if isinstance(source, bytes) else Path(source).read_bytes()
    result = ProfessionalServicesImport('import.xlsx' if isinstance(source, bytes) else Path(source).name,
                                        hashlib.sha256(raw).hexdigest())
    mapping = {str(k).strip(): v for k, v in (scenario_mapping or {}).items()}
    if any(v not in ('BC', 'SF') for v in mapping.values()) or len(set(mapping.values())) != len(mapping):
        raise ValueError('Correspondance BC/SF explicite et sans fusion de scénarios requise.')
    book = openpyxl.load_workbook(BytesIO(raw), data_only=False)
    cached = openpyxl.load_workbook(BytesIO(raw), data_only=True)
    seen = set()

    def issue(code, message, sheet, cell=None, blocking=True):
        result.issues.append(ImportIssue(code, message, 'ERROR' if blocking else 'WARNING',
                                        blocking, sheet.title, cell.row if cell else None,
                                        cell.coordinate if cell else None))

    def value(sheet, cell):
        value = cached[sheet.title][cell.coordinate].value if cell.data_type == 'f' else cell.value
        if cell.data_type == 'f' and value is None:
            issue('MISSING_FORMULA_CACHE', 'Formule sans résultat Excel : recalculer le classeur source.', sheet, cell)
        return value

    try:
        for sheet in book:
            # Input 3.0 final : les lignes PS partagent les feuilles BC/SF avec le MRR.
            header, columns = _header(sheet)
            if header is not None:
                ps_indices = [idx for idx in range(header + 1, sheet.max_row + 1)
                    if is_ps_project(value(sheet, sheet.cell(idx, columns['project_code'])))]
                if ps_indices:
                    code = mapping.get(sheet.title) or scenario_table.scenario_for(sheet.title)
                    code = 'SF' if code == 'MC' else code
                    if code not in ('BC', 'SF'):
                        issue('UNKNOWN_PS_SCENARIO', 'Scénario PS inconnu : définir une correspondance BC/SF.', sheet)
                        continue
                    result.scenario_mapping[sheet.title] = code
                    result.blocks.append(dict(sheet=sheet.title, layout='Input 3.0 mixte MRR/PS',
                                              rows=len(ps_indices), unit='EUR HT'))
                    for idx in ps_indices:
                        def read_input(name):
                            return value(sheet, sheet.cell(idx, columns[name])) if name in columns else None
                        amount_cell = sheet.cell(idx, columns['mrr'])
                        try:
                            row = ProfessionalServiceRow(code, read_input('client'),
                                _excel_period(read_input('period')), read_input('mrr'),
                                project_code=read_input('project_code'), product=read_input('product'),
                                vat_percent=read_input('vat_percent'), target_scenario=code,
                                source_sheet=sheet.title, source_cell=amount_cell.coordinate,
                                source_hash=result.source_hash).normalized()
                            if row.key in seen:
                                raise ValueError('Observation PS dupliquée : client/projet/produit/mois.')
                            seen.add(row.key)
                            result.rows.append(row)
                            result.provenance.append(dict(sheet=sheet.title, cell=amount_cell.coordinate,
                                raw=amount_cell.value, cached=str(row.amount_ht), period=row.period.isoformat(), unit='EUR HT'))
                            if row.amount_ht < 0:
                                issue('NEGATIVE_PS_AMOUNT', 'Montant PS négatif conservé : ajustement à confirmer.',
                                      sheet, amount_cell, blocking=False)
                        except (ValueError, TypeError) as exc:
                            issue('INVALID_PS_VALUE', str(exc), sheet, amount_cell)
                    continue
            # Format détaillé exporté par l'application : aucune formule à reconstruire.
            if sheet.title == 'Professional Services':
                columns = {c.value: c.column for c in sheet[1] if c.value is not None}
                required = {'Scénario', 'Client', 'Mois', 'Montant HT (€)'}
                if required <= set(columns):
                    result.blocks.append(dict(sheet=sheet.title, layout='PS détaillé', unit='EUR HT'))
                    for row_index in range(2, sheet.max_row+1):
                        def read(label):
                            return value(sheet, sheet.cell(row_index, columns[label])) if label in columns else None
                        if all(read(label) is None for label in required):
                            continue
                        try:
                            scenario = str(read('Scénario') or '').strip()
                            mapped = mapping.get(scenario) or read('Scénario consolidé')
                            row = ProfessionalServiceRow(scenario, read('Client'), read('Mois'), read('Montant HT (€)'),
                                project_code=read('Projet'), product=read('Produit'), vat_percent=read('TVA (%)'),
                                target_scenario=mapped if mapped in ('BC','SF') else None,
                                source_sheet=read('Feuille source') or sheet.title,
                                source_cell=read('Cellule source') or sheet.cell(row_index,columns['Montant HT (€)']).coordinate,
                                source_hash=read('Empreinte source') or result.source_hash).normalized()
                            if row.key in seen:
                                raise ValueError('Observation PS dupliquée.')
                            seen.add(row.key)
                            result.rows.append(row)
                            result.scenario_mapping[scenario] = row.target_scenario
                        except (ValueError,TypeError) as exc:
                            issue('INVALID_PS_VALUE',str(exc),sheet,sheet.cell(row_index,columns['Montant HT (€)']))
                    continue
            # Le Summary peut être en milliers ; il sert uniquement de traçabilité.
            if _label(sheet.title) in ('summary', 'recap'):
                for row in sheet:
                    if any(_label(c.value) == 'professional services' for c in row[:4]):
                        result.summary_references.extend(dict(sheet=sheet.title, cell=c.coordinate,
                            formula=c.value, cached=cached[sheet.title][c.coordinate].value)
                            for c in row if c.data_type == 'f')
                continue
            markers = [c for row in sheet for c in row[:4]
                       if _label(c.value) == 'professional services']
            if not markers:
                continue
            scenario = sheet.title.strip()
            result.scenario_mapping[scenario] = mapping.get(scenario)
            if scenario not in mapping:
                issue('UNMAPPED_SCENARIO', 'Scénario source conservé ; correspondance BC/SF non validée.', sheet, blocking=False)
            # Les deux formats ont leur calendrier en ligne 1 ; les FY/YTD ne sont pas des mois.
            months = {}
            for cell in cached[sheet.title][1]:
                if isinstance(cell.value, (date, datetime)) and cell.value.day == 1:
                    months[cell.column] = date(cell.value.year, cell.value.month, 1)
            if not months or len(set(months.values())) != len(months):
                issue('INVALID_MONTH_HEADERS', 'Calendrier mensuel absent ou dupliqué.', sheet)
                continue
            headers = {_label(c.value): c.column for c in sheet[1] if c.value is not None}
            for marker in markers:
                bounds = []
                for col in months:
                    cell = sheet.cell(marker.row, col)
                    match = re.fullmatch(r'=SUM\(\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)\)', str(cell.value), re.I)
                    if match and match[1] == match[3] == cell.column_letter:
                        bounds.append((int(match[2]), int(match[4])))
                if len(bounds) != len(months) or len(set(bounds)) != 1:
                    issue('AMBIGUOUS_PS_BOUNDS', 'Plages mensuelles SUM absentes ou incohérentes.', sheet, marker)
                    continue
                start, end = bounds[0]
                if start != marker.row + 1 or end < start or end > sheet.max_row:
                    issue('INVALID_PS_BOUNDS', 'Bornes PS hors du bloc attendu.', sheet, marker)
                    continue
                result.blocks.append(dict(sheet=sheet.title, marker=marker.coordinate,
                    first_row=start, last_row=end, months=len(months), unit='EUR HT',
                    aggregates=[dict(cell=c.coordinate, formula=c.value,
                                     cached=cached[sheet.title][c.coordinate].value)
                                for c in sheet[marker.row] if c.data_type == 'f' and c.column not in months]))
                sums = {col: Decimal(0) for col in months}
                incomplete = set()
                for r in range(start, end + 1):
                    client_cell = sheet.cell(r, 3)  # Client en C dans les deux modèles inspectés.
                    client = value(sheet, client_cell)
                    for col, month in months.items():
                        cell = sheet.cell(r, col)
                        amount = value(sheet, cell)
                        if amount is None:
                            if cell.data_type == 'f': incomplete.add(col)
                            continue  # Un blanc n'est jamais transformé en zéro.
                        result.provenance.append(dict(sheet=sheet.title, cell=cell.coordinate,
                            client_cell=client_cell.coordinate, raw=cell.value,
                            cached=amount, period=month.isoformat(), unit='EUR HT'))
                        if client is None or not str(client).strip() or _label(client) in ('total', 'subtotal', 'sous total', 'professional services'):
                            issue('INVALID_PS_CLIENT', 'Montant sans client ou sous-total dans les détails.', sheet, cell)
                            incomplete.add(col)
                            continue
                        try:
                            optional = {}
                            for name, label in [('project_code', 'project code'), ('product', 'revenue sub category')]:
                                optional[name] = value(sheet, sheet.cell(r, headers[label])) if label in headers else None
                            row = ProfessionalServiceRow(scenario, str(client), month, amount,
                                **optional, target_scenario=mapping.get(scenario),
                                source_sheet=sheet.title, source_cell=cell.coordinate,
                                source_hash=result.source_hash).normalized()
                            if row.key in seen:
                                raise ValueError('Client/projet/produit/mois dupliqué : vérifier avant agrégation.')
                            seen.add(row.key)
                            result.rows.append(row)
                            sums[col] += row.amount_ht
                        except (ValueError, TypeError) as exc:
                            issue('INVALID_PS_VALUE', str(exc), sheet, cell)
                            incomplete.add(col)
                for col, month in months.items():
                    cell = sheet.cell(marker.row, col)
                    try:
                        expected = decimal_amount(value(sheet, cell))
                    except ValueError:
                        expected = None
                    difference = sums[col] - expected if expected is not None else None
                    # Tolérance aux arrondis au centime de chaque ligne importée.
                    tolerance = Decimal('0.01') * (end - start + 1)
                    ok = col not in incomplete and difference is not None and abs(difference) <= tolerance
                    result.totals.append(dict(sheet=sheet.title, cell=cell.coordinate, formula=cell.value,
                        period=month.isoformat(), source_total=str(expected) if expected is not None else None,
                        imported_total=str(sums[col]), difference=str(difference) if difference is not None else None,
                        tolerance=str(tolerance), matched=ok))
                    if not ok:
                        issue('PS_TOTAL_NOT_RECONCILED', 'Total PS non rapproché ; import non validé.', sheet, cell)
        if not result.blocks:
            result.issues.append(ImportIssue('NO_PS_BLOCK', 'Aucun bloc PS compatible détecté.'))
        if set(mapping) - set(result.scenario_mapping):
            raise ValueError('Correspondance portant sur un scénario absent du classeur.')
        return result
    finally:
        book.close()
        cached.close()
