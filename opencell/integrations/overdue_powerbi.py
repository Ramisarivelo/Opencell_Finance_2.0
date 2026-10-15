"""Source Excel dédiée aux corrections Power BI, sans écriture Pennylane."""
from datetime import datetime, timezone
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from uuid import uuid4
import os
import shutil

import pandas as pd
from openpyxl import Workbook, load_workbook
from openpyxl.worksheet.table import Table, TableStyleInfo

from opencell.integrations.pennylane.overdue import COLUMNS, EXPECTED, validate_edits, business_date

TABLE = 'Overdue_invoices_XLS'
MARKER = 'Opencell overdue Power BI source v1'


def source_path(company_id):
    from opencell.billing.resources import user_data_directory
    company = str(company_id)
    if not company.isdigit():
        raise ValueError('Identifiant société invalide.')
    return user_data_directory() / 'powerbi' / company / (TABLE + '.xlsx')


def workbook_bytes(frame, snapshot):
    """Table structurée Excel ; identifiants textuels et dates Excel natives."""
    wb = Workbook()
    ws = wb.active
    ws.title = TABLE
    ws.append(COLUMNS)
    for values in frame[COLUMNS].itertuples(index=False, name=None):
        ws.append([None if pd.isna(v) else v for v in values])
    for row in ws:
        for cell in row:
            if cell.data_type == 'f':
                cell.data_type = 's'  # Un libellé saisi n'est jamais une formule.
            if cell.column in (5, 6, 8) and cell.row > 1:
                cell.number_format = 'dd/mm/yyyy'
    table = Table(displayName=TABLE, ref=f'A1:L{ws.max_row}')
    table.tableStyleInfo = TableStyleInfo(name='TableStyleMedium2', showRowStripes=True)
    ws.add_table(table)
    ws.freeze_panes = 'A2'
    for column in 'ABCDEFGHIJKL':
        ws.column_dimensions[column].width = 24
    metadata = wb.create_sheet('Publication')
    for row in [('Format', MARKER), ('Company ID', str(snapshot['company_id'])),
                ('Clôture du dernier chargement', snapshot['cutoff']),
                ('Écrit le (UTC)', datetime.now(timezone.utc).isoformat()),
                ('Actualisation Power BI', 'Non déclenchée : actualiser le rapport après connexion à cette source.')]:
        metadata.append(row)
    metadata.column_dimensions['A'].width = 34
    metadata.column_dimensions['B'].width = 95
    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def publish_source(original, edited, snapshot, destination):
    """Actualise la source dédiée, en conservant les autres factures corrigées."""
    frame = validate_edits(original, edited)
    if frame.empty:
        raise ValueError('Aucune ligne à charger.')
    keys = ['Invoice ID', 'Invoice Line ID']
    if frame[keys].isna().any().any() or frame[keys].astype(str).eq('').any().any() or frame.duplicated(keys).any():
        raise ValueError('Clés facture/ligne absentes ou dupliquées.')
    destination = Path(destination)
    if destination.suffix.lower() != '.xlsx':
        raise ValueError('La source Power BI doit être un fichier .xlsx.')
    destination.parent.mkdir(parents=True, exist_ok=True)
    lock = destination.with_suffix('.xlsx.lock')
    try:
        descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError as exc:
        raise ValueError('Un chargement est déjà en cours pour cette source.') from exc
    temporary = destination.with_name(f'.{destination.stem}-{uuid4().hex}.xlsx')
    try:
        os.close(descriptor)
        if destination.exists():
            wb = load_workbook(destination, data_only=False)
            try:
                meta = dict(wb['Publication'].values) if 'Publication' in wb else {}
                if meta.get('Format') != MARKER or str(meta.get('Company ID')) != str(snapshot['company_id']):
                    raise ValueError('Source non reconnue ou société différente : fichier conservé intact.')
                ws = wb[TABLE]
                values = list(ws.values)
                if list(values[0]) != COLUMNS:
                    raise ValueError('Structure de la source modifiée : chargement bloqué.')
                previous = pd.DataFrame(values[1:], columns=COLUMNS)
            finally:
                wb.close()
        else:
            previous = pd.DataFrame(columns=COLUMNS)
        frame, counts = merge_source(previous, frame)
        if not counts['added_rows'] and not counts['updated_rows']:
            return {'path': str(destination), 'rows': len(frame), **counts}
        content = workbook_bytes(frame, snapshot)
        temporary.write_bytes(content)
        if destination.exists():
            shutil.copy2(destination, destination.with_suffix('.previous.xlsx'))
        os.replace(temporary, destination)
        return {'path': str(destination), 'rows': len(frame), **counts}
    finally:
        temporary.unlink(missing_ok=True)
        lock.unlink(missing_ok=True)


def merge_source(previous, incoming):
    """Rapprocher par facture/ligne, comparer les valeurs, conserver les lignes absentes."""
    keys = ['Invoice ID', 'Invoice Line ID']
    dates = {'Invoice date', 'Due date', EXPECTED}
    amounts = {'Amount Incl VAT', 'Base Amount Ex VAT', 'Days past due'}
    def value(column, item):
        if pd.isna(item): return None
        if column in dates:
            parsed = business_date(item)
            if parsed is None: raise ValueError(f'Date source invalide : {column}')
            return parsed.isoformat()
        if column in amounts: return Decimal(str(item)).normalize()
        return str(item)
    def key(row):
        return tuple(str(row[c]) for c in keys)
    rows = previous.to_dict('records')
    lookup = {}
    for index, row in enumerate(rows):
        if any(pd.isna(row[c]) or not str(row[c]).strip() for c in keys) or key(row) in lookup:
            raise ValueError('Clés absentes ou dupliquées dans la source existante.')
        lookup[key(row)] = index
    counts = dict(added_rows=0, updated_rows=0, unchanged_rows=0)
    for row in incoming.to_dict('records'):
        identity = key(row)
        if identity not in lookup:
            lookup[identity] = len(rows)
            rows.append(row)
            counts['added_rows'] += 1
        else:
            index = lookup[identity]
            old = rows[index]
            if str(old['Pennylane Invoice ID']) != str(row['Pennylane Invoice ID']):
                raise ValueError('Identité Pennylane différente pour une même facture/ligne : rapprochement nécessaire.')
            if all(value(c, old[c]) == value(c, row[c]) for c in COLUMNS):
                counts['unchanged_rows'] += 1
            else:
                # Les données sources actuelles et la date corrigée remplacent la même ligne.
                rows[index] = row
                counts['updated_rows'] += 1
    return pd.DataFrame(rows, columns=COLUMNS), counts
