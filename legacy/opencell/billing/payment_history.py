"""Délais moyens de paiement calculés depuis un export manuel de Fact_Revenue.

Alternative hors ligne à ``powerbi_payments`` : même règle que la requête DAX
(ligne retenue si la date de facture et la date de paiement existent, que le
paiement est passé et strictement postérieur à la facture ; pondération par
ligne ; arrondi au jour le plus proche). Le résultat a la même forme que
``load_payment_snapshot`` pour être utilisé tel quel par l'export.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from io import BytesIO
import re
import unicodedata

import openpyxl
import pandas as pd

MAX_BYTES = 100 * 1024 * 1024
EXCEL_EPOCH = date(1899, 12, 30)
COLUMNS = {
    "customer": ("end customer", "client", "customer", "client final"),
    "invoice": ("invoice date", "date de facture", "date facture"),
    "paid": ("date paid", "date de paiement", "date paiement", "date payee", "date de reglement"),
}
LABELS = {"customer": "End customer", "invoice": "Invoice date", "paid": "Date paid"}


def _key(value) -> str:
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode()
    return re.sub(r"[\s_\-]+", " ", text).strip().casefold()


def _locate(header) -> dict:
    keys = [_key(h) for h in header]
    found, missing = {}, []
    for role, aliases in COLUMNS.items():
        index = next((keys.index(a) for a in aliases if a in keys), None)
        if index is None:
            missing.append(LABELS[role])
        else:
            found[role] = index
    if missing:
        visible = ", ".join(str(h) for h in header if h not in (None, ""))[:300]
        raise ValueError(f"colonnes introuvables : {', '.join(missing)}. Colonnes présentes : {visible}.")
    return found


def parse_day(value) -> date | None:
    """Date civile depuis une date Excel, un numéro de série Excel ou un texte ISO / JJ/MM/AAAA."""
    if value is None or value == "" or (isinstance(value, float) and pd.isna(value)):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        # Numéros de série Excel plausibles (1954 à 2119) ; aucun autre entier n'est deviné.
        return EXCEL_EPOCH + timedelta(days=int(value)) if 20000 <= value <= 80000 else None
    text = str(value).strip()
    if re.fullmatch(r"\d{5}(\.0+)?", text):
        return parse_day(float(text))
    for pattern in ("%Y-%m-%d", "%d/%m/%Y", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%d/%m/%Y %H:%M:%S"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    return None


def _rows(content: bytes, name: str):
    lower = name.lower()
    if lower.endswith(".xlsx"):
        try:
            workbook = openpyxl.load_workbook(BytesIO(content), read_only=True, data_only=True)
        except Exception as exc:
            raise ValueError("classeur XLSX illisible ou endommagé.") from exc
        try:
            rows = workbook.worksheets[0].iter_rows(values_only=True)
            header = next(rows, None)
            if not header:
                raise ValueError("la première feuille est vide.")
            index = _locate(header)
            for row in rows:
                yield tuple(row[index[role]] if index[role] < len(row) else None for role in COLUMNS)
        finally:
            workbook.close()
    elif lower.endswith(".csv"):
        try:
            frame = pd.read_csv(BytesIO(content), sep=None, engine="python", encoding="utf-8-sig", dtype=str,
                                keep_default_na=False)
        except Exception as exc:
            raise ValueError("CSV illisible : utiliser un CSV UTF-8 avec une ligne d'en-têtes.") from exc
        index = _locate(list(frame.columns))
        for row in frame.itertuples(index=False):
            yield tuple(row[index[role]] for role in COLUMNS)
    else:
        raise ValueError("format attendu : .xlsx ou .csv.")


def read_payment_history(content: bytes, name: str, *, today: date | None = None) -> dict:
    """Agrège un export Fact_Revenue en délais moyens par client (jours calendaires)."""
    if not content:
        raise ValueError("le fichier est vide.")
    if len(content) > MAX_BYTES:
        raise ValueError("le fichier dépasse 100 Mo : exporter seulement End customer, Invoice date et Date paid.")
    today = today or date.today()
    totals: dict[str, list[int]] = {}
    rows = kept = unreadable = 0
    for customer, invoice_raw, paid_raw in _rows(content, name):
        rows += 1
        invoice, paid = parse_day(invoice_raw), parse_day(paid_raw)
        if (invoice_raw not in (None, "") and invoice is None) or (paid_raw not in (None, "") and paid is None):
            unreadable += 1
            continue
        if invoice is None or paid is None or paid > today or paid <= invoice:
            continue
        key = str(customer or "").strip().casefold()
        count_total = totals.setdefault(key, [0, 0])
        count_total[0] += 1
        count_total[1] += (paid - invoice).days
        kept += 1
    if not kept:
        raise ValueError("aucune facture payée exploitable (date de facture et date de paiement valides).")
    days = lambda total, count: int((Decimal(total) / Decimal(count)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    lookup = {key: days(total, count) for key, (count, total) in totals.items() if key}
    all_count = sum(count for count, _ in totals.values())
    all_total = sum(total for _, total in totals.values())
    return dict(lookup=lookup, global_days=days(all_total, all_count), observations=kept, customers=len(lookup),
                rows=rows, unreadable_rows=unreadable, source_name=name, status="import", warning="",
                fetched_at=None)
