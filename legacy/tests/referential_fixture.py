"""Fabrique un référentiel Forecast de test (mêmes onglets et en-têtes que le modèle)."""
from io import BytesIO
from pathlib import Path

import openpyxl

from opencell.billing.referential import SHEETS

DEFAULT_CLIENTS = [{"Client v2": "Client A", "End customer": "Client A", "Billable customer": "Client A SA",
                    "VAT rate": 0.2, "Délai paiement (j)": 30, "Revenue category": "License"}]
DEFAULT_SERVICES = [{"Client v2": "Client A", "Short code": "SEAAA", "Long code": "SEAAA-FR-PS",
                     "Project": "Services {année}", "Revenue category": "Services", "Deal status": "Open",
                     "Sales status": "Upsell"}]


def referential_bytes(clients=None, services=None, billing=(), extra=(), subcategories=(), deal_statuses=(),
                      drop=()) -> bytes:
    """Classeur .xlsx en mémoire ; chaque argument est une liste de dictionnaires (en-tête -> valeur)."""
    content = {"Clients": DEFAULT_CLIENTS if clients is None else clients,
               "Services": DEFAULT_SERVICES if services is None else services,
               "Facturation": list(billing), "Hors MRR": list(extra), "Sous-categories": list(subcategories),
               "Deal status": list(deal_statuses)}
    book = openpyxl.Workbook()
    book.remove(book.active)
    for name, columns in SHEETS.items():
        if name in drop:
            continue
        sheet = book.create_sheet(name)
        sheet.append(list(columns))
        for record in content[name]:
            sheet.append([record.get(column) for column in columns])
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


def write_referential(path: Path, **kwargs) -> Path:
    path.write_bytes(referential_bytes(**kwargs))
    return path
