"""Conversion sûre du mois de clôture en date de fin de mois."""
from __future__ import annotations
import calendar
from datetime import date, datetime
from typing import Any
def closing_date_from_month(year: int, month: int) -> date:
    try: year, month = int(year), int(month)
    except (TypeError, ValueError) as exc: raise ValueError("L'année et le mois doivent être numériques.") from exc
    if not 1900 <= year <= 9999: raise ValueError("L'année doit être comprise entre 1900 et 9999.")
    if not 1 <= month <= 12: raise ValueError("Le mois doit être compris entre 1 et 12.")
    return date(year, month, calendar.monthrange(year, month)[1])
def parse_closing_month(value: Any) -> tuple[int, int]:
    if isinstance(value, (date, datetime)): return value.year, value.month
    if value is None or not str(value).strip(): raise ValueError("Le mois de clôture est obligatoire.")
    text = str(value).strip()
    for fmt in ("%m/%Y", "%Y-%m", "%Y-%m-%d", "%d/%m/%Y", "%Y/%m", "%m-%Y"):
        try:
            parsed = datetime.strptime(text, fmt); return parsed.year, parsed.month
        except ValueError: continue
    raise ValueError(f"Mois de clôture illisible : {value!r}. Formats acceptés : MM/YYYY ou YYYY-MM.")

OLDER_MONTHS = "__older_months__"

def rolling_closing_months(today: date | None = None) -> list[str]:
    """Mois de l'année précédente, courante et suivante, calculés dynamiquement."""
    current = today or date.today()
    return [f"{year:04d}-{month:02d}"
            for year in range(current.year - 1, current.year + 2)
            for month in range(1, 13)]

def historical_closing_months(today: date | None = None) -> list[str]:
    """Mois antérieurs à la fenêtre glissante (option « Mois antérieur… »)."""
    current = today or date.today()
    return [f"{year:04d}-{month:02d}"
            for year in range(2000, current.year - 1)
            for month in range(1, 13)]
def format_closing(value: date | datetime) -> str:
    if not isinstance(value, (date, datetime)): raise ValueError("Une date de clôture est attendue.")
    return value.strftime("%d/%m/%Y")
