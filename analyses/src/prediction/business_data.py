"""Conversions métier communes aux notebooks 01 et 02 (aucune sélection de modèle)."""
from datetime import datetime, date
from functools import lru_cache
import re
import numpy as np
import pandas as pd

DATE_MIN = pd.Timestamp('1990-01-01')
DATE_MAX = pd.Timestamp('2100-01-01')
EXCEL_ORIGIN = '1899-12-30'

def normalize_name(value):
    return re.sub(r'[^a-z0-9]', '', str(value).lower())

ALIASES = {
    'Invoice_ID': ['Invoice ID', 'Invoice_ID', 'Invoice number'],
    'Invoice_Line_ID': ['Invoice Line ID'],
    'End_Customer': ['End customer', 'End_Customer'],
    'Invoice_Date': ['Invoice date', 'Invoice_Date'],
    'Date_Paid': ['Date paid', 'Date_Paid', 'Paid date'],
    'Due_Date': ['Due date', 'Due_Date'],
    'Payment_Terms': ['Payment terms'],
    'Base_Amount_Ex_VAT': ['Base Amount Ex VAT'],
    'Currency': ['Currency'], 'Project': ['Project'],
    'Revenue_Category': ['Revenue category'],
    'Revenue_Subcategory': ['Revenue sub-category', 'Revenue subcategory'],
    'Payment_Status': ['Payment status'],
}

def resolve_columns(columns):
    result = {}
    for target, aliases in ALIASES.items():
        matches = [c for c in columns if normalize_name(c) in {normalize_name(a) for a in aliases}]
        if len(matches) > 1:
            raise ValueError(f'Correspondance ambiguë pour {target} : {matches}')
        result[target] = matches[0] if matches else None
    return result


@lru_cache(maxsize=50000)
def _parse_date_value(value, numeric_kind, excel_origin):
    if value is None or value is pd.NA or value is pd.NaT:
        return pd.NaT, 'missing'
    if isinstance(value, float) and np.isnan(value):
        return pd.NaT, 'missing'
    if isinstance(value, (bool, np.bool_)):
        return pd.NaT, 'invalid_boolean'
    try:
        if isinstance(value, (datetime, date, pd.Timestamp, np.datetime64)):
            parsed, method = pd.Timestamp(value), 'datetime'
        else:
            text = str(value).strip()
            if text.lower() in {'', 'nan', 'nat', 'none', 'null', 'na', 'n/a'}:
                return pd.NaT, 'missing'
            if re.fullmatch(r'[+-]?\d+(?:\.\d+)?', text):
                number = float(text)
                if not np.isfinite(number):
                    return pd.NaT, 'invalid_numeric'
                if re.fullmatch(r'(?:19|20)\d{6}', text):
                    parsed, method = pd.to_datetime(text, format='%Y%m%d', errors='raise'), 'yyyymmdd'
                elif numeric_kind == 'excel' or (numeric_kind == 'auto' and 20000 <= number <= 80000):
                    parsed = pd.to_datetime(number, unit='D', origin=excel_origin, errors='raise')
                    method = 'excel_serial'
                else:
                    unit = next((u for lo, hi, u in [(1e8, 1e10, 's'), (1e11, 1e13, 'ms'),
                                                     (1e14, 1e16, 'us'), (1e17, 1e19, 'ns')]
                                 if lo <= abs(number) < hi), None)
                    if numeric_kind in {'s', 'ms', 'us', 'ns'}:
                        unit = numeric_kind
                    if unit is None:
                        return pd.NaT, 'invalid_numeric_encoding'
                    parsed, method = pd.to_datetime(number, unit=unit, errors='raise'), f'unix_{unit}'
            elif re.fullmatch(r'\d{4}-\d{2}-\d{2}(?:[T ].*)?', text):
                parsed, method = pd.Timestamp(text), 'iso_text'
            elif re.fullmatch(r'\d{1,2}[/.-]\d{1,2}[/.-]\d{4}(?: \d{2}:\d{2}(?::\d{2})?)?', text):
                fmt = '%d/%m/%Y' + (' %H:%M:%S' if text.count(':') == 2 else ' %H:%M' if ':' in text else '')
                parsed = pd.to_datetime(re.sub(r'[.-]', '/', text), format=fmt, errors='raise')
                method = 'french_text'
            else:
                return pd.NaT, 'invalid_text_format'
        if parsed.tzinfo is not None:
            parsed = parsed.tz_convert('UTC').tz_localize(None)
        if not DATE_MIN <= parsed <= DATE_MAX:
            return pd.NaT, 'invalid_out_of_range'
        return parsed.normalize(), method
    except (ValueError, TypeError, OverflowError):
        return pd.NaT, 'invalid_conversion'

def parse_business_date(series, numeric_kind='auto', excel_origin=EXCEL_ORIGIN):
    """Retourne dates normalisées et méthode/statut de conversion, sans mutation."""
    pairs = [_parse_date_value(v, numeric_kind, excel_origin) for v in series]
    dates = pd.Series([p[0] for p in pairs], index=series.index, dtype='datetime64[ns]')
    status = pd.Series([p[1] for p in pairs], index=series.index, dtype='string')
    return dates, status

