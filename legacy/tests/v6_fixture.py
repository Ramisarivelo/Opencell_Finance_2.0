"""Petit MRR au format v6, fidèle à la structure du fichier du directeur (sans ses données).

Feuilles « Summary », « High - Sales  », « Mid - Board  », « Low - Cash » (ou les feuilles
``sheet_names`` : le MRR final a « Board - Forecast  » et « Sales - Funnel ») ; colonnes
B (n°), C (client), D..H (Project Code, Project Name, Revenue sub-category, Billing
frequency, Start date), puis les mois de décembre 2025 à décembre 2026. Décembre 2025
est une colonne d'ouverture (Opening et mouvements vides). Les sections RECURRING
(synthèse + six blocs), NON RECURRING, REVENUE BY CUSTOMER sont cohérentes entre elles.
"""
from datetime import datetime
from pathlib import Path

import openpyxl

MONTHS = [datetime(2025, 12, 1)] + [datetime(2026, m, 1) for m in range(1, 13)]
BLOCKS = ("Opening MRR", "Churn", "Downsell", "Upsell", "New", "Closing MRR")
FIRST_MONTH_COL = 9  # colonne I
SHEET_NAMES = ("High - Sales ", "Mid - Board ", "Low - Cash")
FINAL_SHEET_NAMES = ("Board - Forecast ", "Sales - Funnel")
FINAL_TITLES = ("BOARD CASE: Forecast", "SALES CASE: Sales funnel")
# n°, client, code, projet, sous-catégorie, fréquence, Start date, MRR mensuel (constant) ou {mois: MRR}
LINES = [
    (1, "Client A", "SUAAA-FR-A", "Projet A", "License Enterprise", "Monthly", None, 100),
    (2, "Client A", "SUAAA-FR-A", "Projet A", "Saas Hosting", "Annual", datetime(2025, 10, 15), 50),
    (3, "Client A", "SUAAA-FR-B", "-", "Advanced Support", "Quarterly", None, 30),
    (4, "Client A", "SUAAA-FR-C", "Projet C", "License AI", "Monthly", None,
     {m: (5 if m < datetime(2026, 9, 1) else 0.33) for m in MONTHS}),
]
SERVICES = [("Client A", "PSAAA-FR-X", "Mission", "Expertise Services", {datetime(2026, 10, 1): 1000, datetime(2026, 3, 1): 400})]


def _mrr(line, month):
    value = line[7]
    return value[month] if isinstance(value, dict) else value


def build(path: Path, *, lines=None, services=None, sheet_edit=None, sheet_names=SHEET_NAMES) -> Path:
    """Écrit le classeur ; ``sheet_edit(sheet, rows)`` permet d'introduire une anomalie."""
    lines = LINES if lines is None else lines
    services = SERVICES if services is None else services
    book = openpyxl.Workbook()
    book.active.title = "Summary"
    book["Summary"]["B2"] = "BEST CASE: Sales outlook"
    for name in sheet_names:
        s = book.create_sheet(name)
        s.append([None, None, None, "Project Code", "Project Name", "Revenue \nsub-category", "Billing frequency",
                  "Start date", *MONTHS, None, "FY26 YTD", "FY26", "FY27"])
        s["A3"] = "RECURRING REVENUE"
        closing = {m: sum(_mrr(l, m) for l in lines) for m in MONTHS}
        # Synthèse (lignes 5 à 10) : comme dans la v6, la colonne d'ouverture vaut 0.
        for i, label in enumerate(BLOCKS):
            s.cell(5 + i, 2, label)
            for j, month in enumerate(MONTHS):
                if j == 0:
                    value = 0
                elif label == "Opening MRR":
                    value = closing[MONTHS[j - 1]]
                elif label == "Closing MRR":
                    value = closing[month]
                elif label == "Downsell":
                    value = closing[month] - closing[MONTHS[j - 1]]
                else:
                    value = 0
                s.cell(5 + i, FIRST_MONTH_COL + j, value)
        rows = {}
        start = 12
        for label in BLOCKS:
            s.cell(start, 2, label)
            rows[label] = []
            for k, line in enumerate(lines):
                r = start + 1 + k
                rows[label].append(r)
                number, customer, code, project, sub, freq, begin, _ = line
                if label == "Closing MRR" and sub == "Saas Hosting":
                    sub = "SaaS Hosting"  # variante de casse, comme dans la v6
                for c, value in enumerate((number, customer, code, project, sub, freq, begin), 2):
                    s.cell(r, c, value)
                for j, month in enumerate(MONTHS):
                    now, before = _mrr(line, month), (_mrr(line, MONTHS[j - 1]) if j else None)
                    if label == "Closing MRR":
                        value = now
                    elif j == 0:
                        value = None  # colonne d'ouverture
                    elif label == "Opening MRR":
                        value = before
                    elif label == "Downsell":
                        value = now - before
                    else:
                        value = 0
                    s.cell(r, FIRST_MONTH_COL + j, value)
            start += len(lines) + 2
        nrr = start
        s.cell(nrr, 1, "NON RECURRING REVENUE")
        s.cell(nrr + 2, 2, "Total")
        for j, month in enumerate(MONTHS):
            s.cell(nrr + 2, FIRST_MONTH_COL + j, sum(v.get(month, 0) for *_, v in services))
        for k, (customer, code, project, sub, values) in enumerate(services):
            r = nrr + 3 + k
            for c, value in enumerate((1, customer, code, project, sub), 2):
                s.cell(r, c, value)
            for j, month in enumerate(MONTHS):
                s.cell(r, FIRST_MONTH_COL + j, values.get(month, 0))
        rbc = nrr + 5 + len(services)
        s.cell(rbc, 1, "REVENUE BY CUSTOMER")
        s.cell(rbc + 2, 2, "Total")
        customers = sorted({l[1] for l in lines} | {sv[0] for sv in services})
        for k, customer in enumerate(customers):
            lic = {m: sum(_mrr(l, m) for l in lines if l[1] == customer) for m in MONTHS}
            ps = {m: sum(v.get(m, 0) for c, *_, v in services if c == customer) for m in MONTHS}
            s.cell(rbc + 3 + k, 2, k + 1)
            s.cell(rbc + 3 + k, 3, customer)
            s.cell(rbc + 5 + len(customers) + k, 3, customer)
            s.cell(rbc + 7 + 2 * len(customers) + k, 3, customer)
            for j, month in enumerate(MONTHS):
                s.cell(rbc + 3 + k, FIRST_MONTH_COL + j, lic[month] + ps[month])
                s.cell(rbc + 5 + len(customers) + k, FIRST_MONTH_COL + j, lic[month])
                s.cell(rbc + 7 + 2 * len(customers) + k, FIRST_MONTH_COL + j, ps[month])
        s.cell(rbc + 4 + len(customers), 3, "Licensing")
        s.cell(rbc + 6 + 2 * len(customers), 3, "Professional services")
        if sheet_edit:
            sheet_edit(s, rows)
    book.save(path)
    return path


def closing_total(lines, month):
    return sum(_mrr(line, month) for line in lines)


def write_summary(path: Path, *, lines=None, ytd_month=datetime(2026, 8, 1), titles=FINAL_TITLES, ytd_shift=0) -> Path:
    """Remplace le Summary par des blocs de scénario comme ceux du MRR final.

    Net MRR « FY26 YTD » = Closing MRR total de ``ytd_month`` (en k€) ; ``ytd_shift`` le décale pour simuler un Summary
    qui ne correspond à aucun mois. Les mouvements YTD sont cumulés de janvier à ``ytd_month`` (toute variation est
    portée par Downsell dans la fixture).
    """
    lines = LINES if lines is None else lines
    book = openpyxl.load_workbook(path)
    summary = book["Summary"]
    summary.delete_rows(1, summary.max_row)
    opening = closing_total(lines, MONTHS[0])
    now = closing_total(lines, ytd_month)
    row = 2
    for title in titles:
        summary.cell(row, 2, title)
        for column, label in ((12, "FY26 YTD"), (14, "FY26 F"), (16, "FY27 P")):
            summary.cell(row, column, label)
        metrics = (("Net MRR", (now + ytd_shift) / 1000, 2), ("Carry-over", opening / 1000, 3), ("Churn", 0, 3),
                   ("Downsell", (now - opening) / 1000, 3), ("Upsell", 0, 3), ("New", 0, 3))
        for offset, (label, value, column) in enumerate(metrics, 2):
            summary.cell(row + offset, column, label)
            summary.cell(row + offset, 12, value)
        row += 10
    book.save(path)
    return path
