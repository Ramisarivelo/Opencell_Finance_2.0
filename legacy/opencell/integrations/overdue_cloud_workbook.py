"""Modification ciblée du XML Excel : les autres parties du classeur restent intactes."""
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from io import BytesIO
import posixpath
from zipfile import ZipFile, ZIP_DEFLATED
from xml.dom import minidom

import pandas as pd
from openpyxl import load_workbook
from openpyxl.utils import get_column_letter, range_boundaries
from .pennylane.overdue import EXPECTED, business_date

FIELDS = ['Invoice ID', 'Invoice Line ID', 'Amount Incl VAT', 'Base Amount Ex VAT',
          'Invoice date', 'Due date', 'Billable customer', EXPECTED]
KEYS = FIELDS[:2]
NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'


def canonical(column, value):
    if value is None or pd.isna(value) or str(value).strip() == '': return None
    if column in ('Invoice date', 'Due date', EXPECTED):
        parsed = business_date(value)
        if parsed is None and isinstance(value, str):
            for fmt in ('%d/%m/%Y', '%Y-%m-%d %H:%M:%S'):
                try: parsed = datetime.strptime(value.strip(), fmt).date(); break
                except ValueError: pass
        if parsed is None: raise ValueError(f'Date invalide dans Revenue : {column}')
        return parsed.isoformat()
    if column in ('Amount Incl VAT', 'Base Amount Ex VAT'):
        try:
            result = Decimal(str(value).replace(' ', '').replace('\u00a0', '').replace(',', '.'))
            if not result.is_finite(): raise ValueError('Montant non fini.')
            return result.normalize()
        except InvalidOperation as exc: raise ValueError(f'Montant invalide : {column}') from exc
    if column == 'Invoice Line ID' and isinstance(value, (float, int)):
        if int(value) != value: raise ValueError('Identifiant ligne non entier.')
        return str(int(value))
    return str(value).strip()


def prepare_workbook(content, incoming, sheet_name='overdue_invoices'):
    """Compare toutes les lignes avant toute écriture ; conflit source = lot bloqué."""
    wb = load_workbook(BytesIO(content), data_only=False)
    try:
        matched = [name for name in wb.sheetnames if name.casefold() == sheet_name.casefold()]
        if len(matched) != 1: raise ValueError(f'Feuille absente ou ambiguë : {sheet_name}')
        sheet_name = matched[0]
        ws = wb[sheet_name]
        headers = None
        for row in ws.iter_rows(max_row=min(ws.max_row, 20)):
            aliases = {name.casefold(): name for name in FIELDS}
            aliases['amount inc vat'] = 'Amount Incl VAT'
            candidate = {}
            for c in row:
                key = aliases.get(str(c.value).strip().casefold())
                if key:
                    if key in candidate: raise ValueError('En-têtes de colonnes ambigus dans Revenue.')
                    candidate[key] = c.column
            if all(c in candidate for c in FIELDS): headers = candidate; header_row = row[0].row; break
        if headers is None: raise ValueError('Colonnes attendues absentes dans overdue_invoices : ' + ', '.join(FIELDS))
        previous = {}; last_row = header_row
        for rowno in range(header_row+1, ws.max_row+1):
            row = {c: ws.cell(rowno, headers[c]).value for c in FIELDS}
            if all(v is None for v in row.values()): continue
            if any(ws.cell(rowno, headers[c]).data_type == 'f' for c in FIELDS):
                raise ValueError('Formule dans les colonnes de saisie : comparaison non fiable.')
            values = {c: canonical(c, v) for c,v in row.items()}
            key = tuple(values[c] for c in KEYS)
            if None in key or key in previous: raise ValueError('Clés absentes ou dupliquées dans Revenue.')
            previous[key] = (rowno, values); last_row = rowno
        changes=[]; preview=[]; seen=set(); added=updated=unchanged=0
        next_row = max(ws.max_row, last_row)+1
        for row in incoming[FIELDS].to_dict('records'):
            values = {c: canonical(c, v) for c,v in row.items()}
            key = tuple(values[c] for c in KEYS)
            if None in key or key in seen or values[EXPECTED] is None: raise ValueError('Clé ou date attendue invalide/dupliquée.')
            seen.add(key)
            if key in previous:
                rowno, old = previous[key]
                conflict = [c for c in FIELDS[:-1] if old[c] != values[c]]
                if conflict: raise ValueError(f'Conflit pour {key[0]} / {key[1]} : ' + ', '.join(conflict))
                if old[EXPECTED] == values[EXPECTED]: unchanged+=1; continue
                changes.append((rowno, EXPECTED, values[EXPECTED])); updated+=1
                preview.append({'Facture':key[0], 'Ligne':key[1], 'Action':'Mise à jour', 'Ancienne date':old[EXPECTED], 'Nouvelle date':values[EXPECTED]})
            else:
                if next_row > 1048576: raise ValueError('Limite de lignes Excel dépassée.')
                for c in FIELDS: changes.append((next_row,c,values[c]))
                preview.append({'Facture':key[0], 'Ligne':key[1], 'Action':'Ajout', 'Ancienne date':None, 'Nouvelle date':values[EXPECTED]})
                next_row+=1; added+=1
        counts=dict(added_rows=added, updated_rows=updated, unchanged_rows=unchanged)
        if not changes: return content, counts, preview
        # Les tables doivent pouvoir s'étendre sans déplacer une ligne de totaux.
        tables=[]
        for table in ws.tables.values():
            bounds=range_boundaries(table.ref)
            if bounds[1]==header_row and bounds[0] <= min(headers.values()) and bounds[2] >= max(headers.values()):
                if table.totalsRowCount or table.totalsRowShown: raise ValueError('Table avec totaux : ajout automatique non pris en charge.')
                tables.append((table.name,bounds))
        with ZipFile(BytesIO(content)) as z:
            book=minidom.parseString(z.read('xl/workbook.xml'))
            rels=minidom.parseString(z.read('xl/_rels/workbook.xml.rels'))
            sheet=next(n for n in book.getElementsByTagName('sheet') if n.getAttribute('name')==sheet_name)
            rel=next(n for n in rels.getElementsByTagName('Relationship') if n.getAttribute('Id')==sheet.getAttribute('r:id'))
            target=rel.getAttribute('Target')
            part=target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/'+target)
            doc=minidom.parseString(z.read(part)); data=doc.getElementsByTagName('sheetData')[0]
            rows={int(n.getAttribute('r')):n for n in data.getElementsByTagName('row')}
            for rowno,column,value in changes:
                if rowno not in rows:
                    node=doc.createElementNS(NS,'row'); node.setAttribute('r',str(rowno)); data.appendChild(node); rows[rowno]=node
                node=rows[rowno]; coord=f'{get_column_letter(headers[column])}{rowno}'
                cell=next((n for n in node.getElementsByTagName('c') if n.getAttribute('r')==coord),None)
                if cell is None:
                    cell=doc.createElementNS(NS,'c'); cell.setAttribute('r',coord)
                    after=next((n for n in node.getElementsByTagName('c') if range_boundaries(n.getAttribute('r'))[0]>headers[column]),None)
                    node.insertBefore(cell,after) if after else node.appendChild(cell)
                for child in list(cell.childNodes): cell.removeChild(child)
                # Écrire les dates avec le type date natif XML Excel.
                cell.setAttribute('t','inlineStr')
                inline=doc.createElementNS(NS,'is'); text=doc.createElementNS(NS,'t')
                text.appendChild(doc.createTextNode('' if value is None else str(value))); inline.appendChild(text); cell.appendChild(inline)
                if column in ('Invoice date', 'Due date', EXPECTED) and value is not None:
                    cell.removeChild(inline); cell.setAttribute('t','d'); native=doc.createElementNS(NS,'v'); native.appendChild(doc.createTextNode(value)); cell.appendChild(native)
                if column in ('Amount Incl VAT','Base Amount Ex VAT') and value is not None:
                    cell.removeChild(inline); cell.setAttribute('t','n'); number=doc.createElementNS(NS,'v'); number.appendChild(doc.createTextNode(str(value))); cell.appendChild(number)
            bottom=max(ws.max_row,next_row-1)
            dimensions=doc.getElementsByTagName('dimension')
            if dimensions: dimensions[0].setAttribute('ref',f'A1:{get_column_letter(ws.max_column)}{bottom}')
            replacements={part:doc.toxml(encoding='utf-8')}
            if added:
                for name in z.namelist():
                    if not name.startswith('xl/tables/') or not name.endswith('.xml'): continue
                    td=minidom.parseString(z.read(name)); root=td.documentElement
                    match=next((bounds for t,bounds in tables if t==root.getAttribute('name')),None)
                    if match:
                        ref=f'{get_column_letter(match[0])}{match[1]}:{get_column_letter(match[2])}{bottom}'
                        root.setAttribute('ref',ref)
                        for f in root.getElementsByTagName('autoFilter'): f.setAttribute('ref',ref)
                        replacements[name]=td.toxml(encoding='utf-8')
            output=BytesIO()
            with ZipFile(output,'w',ZIP_DEFLATED) as result:
                for info in z.infolist(): result.writestr(info,replacements.get(info.filename,z.read(info.filename)))
            return output.getvalue(),counts,preview
    finally:
        wb.close()
