"""Normalisation contrôlée des statuts et des dates (audit T1).

Références : Guide OpenCode (sous-tâches C1/C2, §22 points 4 et 6).

Aucune valeur source n'est modifiée : les colonnes normalisées sont des ajouts.
Aucune valeur inconnue n'est convertie implicitement en ``False``.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Iterable

import pandas as pd

from .config import (
    EXCEL_EPOCH,
    EXCEL_SERIAL_MAX,
    EXCEL_SERIAL_MIN,
    MISSING_MARKERS,
    PLAUSIBLE_DATE_MAX,
    PLAUSIBLE_DATE_MIN,
    STATUS_FALSE_VALUES,
    STATUS_TRUE_VALUES,
)

_QUALITY_KNOWN = "KNOWN"
_QUALITY_MISSING = "MISSING"
_QUALITY_UNKNOWN = "UNKNOWN"

_SERIAL_PATTERN = r"-?\d+(?:\.\d+)?"


@dataclass(frozen=True)
class DateParseReport:
    """Compteurs de conversion d'une colonne de dates."""

    column: str
    n_total: int
    n_missing_input: int
    n_datetime_passthrough: int
    n_excel_serial: int
    n_text_parsed: int
    n_invalid: int
    n_implausible: int
    min_date: str | None
    max_date: str | None

    def to_row(self, sheet: str) -> dict[str, object]:
        row = {"sheet": sheet}
        row.update(asdict(self))
        return row


def build_status_mapping(
    true_values: Iterable[str] = STATUS_TRUE_VALUES,
    false_values: Iterable[str] = STATUS_FALSE_VALUES,
) -> dict[str, bool]:
    """Table de correspondance statut source -> booléen (minuscules normalisées)."""
    mapping: dict[str, bool] = {}
    for value in true_values:
        mapping[value] = True
    for value in false_values:
        mapping[value] = False
    return mapping


def normalize_payment_status(
    series: pd.Series,
    true_values: Iterable[str] = STATUS_TRUE_VALUES,
    false_values: Iterable[str] = STATUS_FALSE_VALUES,
    missing_markers: Iterable[str] = MISSING_MARKERS,
) -> tuple[pd.Series, pd.Series]:
    """Retourne ``(payment_status_norm, status_quality)``.

    - ``Paid`` / ``True`` -> ``True`` ;
    - ``Unpaid`` / ``False`` -> ``False`` ;
    - vide ou marqueur manquant (``N/A``, ``null``...) -> ``<NA>`` + ``MISSING`` ;
    - valeur inconnue -> ``<NA>`` + ``UNKNOWN`` (jamais ``False``).
    """
    mapping = build_status_mapping(true_values, false_values)
    raw_as_string = series.astype("string")
    normalized_text = raw_as_string.str.strip().str.casefold()

    norm = normalized_text.map(mapping).astype("boolean")

    is_marker = normalized_text.isin(set(missing_markers))
    quality = pd.Series(_QUALITY_MISSING, index=series.index, dtype="string")
    observed = normalized_text.notna() & ~is_marker
    quality[observed & norm.isna()] = _QUALITY_UNKNOWN
    quality[observed & norm.notna()] = _QUALITY_KNOWN
    return norm, quality


def status_mapping_table(
    raw: pd.Series,
    norm: pd.Series,
    quality: pd.Series,
) -> pd.DataFrame:
    """Table de mapping des valeurs source vers la valeur normalisée + effectifs."""
    frame = pd.DataFrame(
        {
            "raw_value": raw.astype("string").fillna("<VIDE>"),
            "payment_status_norm": norm,
            "status_quality": quality,
        }
    )
    table = (
        frame.groupby(
            ["raw_value", "payment_status_norm", "status_quality"],
            dropna=False,
            observed=True,
            sort=True,
        )
        .size()
        .reset_index(name="n")
        .sort_values(["status_quality", "raw_value"], kind="mergesort")
        .reset_index(drop=True)
    )
    return table


def parse_dates(series: pd.Series, column: str = "") -> tuple[pd.Series, DateParseReport]:
    """Parse des dates Excel/texte sans perte silencieuse.

    - les valeurs déjà typées ``datetime`` sont conservées telles quelles ;
    - les nombres (ou chaînes numériques) sont interprétés comme des séries Excel
      avec l'origine ``1899-12-30`` ; hors bornes -> ``NaT`` + compteur ``invalid`` ;
    - le texte est tenté en format natif, puis ``mixed``, puis ``dayfirst=True`` ;
    - une chaîne vide ou absente reste ``NaT`` (comptée en ``missing``,
      jamais convertie en zéro) ;
    - les dates hors bornes de plausibilité sont conservées mais comptabilisées ;
    - les colonnes non-datetime sont typées ``datetime64[s]`` (pandas 3 accepte les
      résolutions non nanoseconde ; imposer ``[ns]`` provoque des upcasts en échec).
    """
    n_total = int(len(series))
    if not isinstance(series, pd.Series):
        series = pd.Series(series)

    if series.dtype.kind == "M":
        parsed = series.copy()
        n_missing = int(series.isna().sum())
        n_passthrough = int(parsed.notna().sum())
        n_serial = 0
        n_text = 0
        n_invalid = 0
    else:
        n_passthrough = 0
        n_serial = 0
        n_text = 0
        n_invalid = 0
        n_missing = 0
        as_string = series.astype("string")
        empty_mask = as_string.str.strip().eq("").fillna(False)
        missing_mask = series.isna() | empty_mask
        n_missing = int(missing_mask.sum())
        observed_mask = ~missing_mask

        parsed = pd.Series(pd.NaT, index=series.index, dtype="datetime64[s]")
        if bool(observed_mask.any()):
            observed = series[observed_mask]
            if pd.api.types.is_numeric_dtype(observed) and not pd.api.types.is_bool_dtype(
                observed
            ):
                numeric = observed.astype("float64")
                in_range = numeric.between(EXCEL_SERIAL_MIN, EXCEL_SERIAL_MAX)
                n_invalid = int((~in_range).sum())
                if bool(in_range.any()):
                    dates = pd.to_datetime(numeric.loc[in_range], unit="D", origin=EXCEL_EPOCH).astype(
                        "datetime64[s]"
                    )
                    parsed.loc[dates.index] = dates
                    n_serial = int(dates.notna().sum())
            else:
                text = observed.astype("string").str.strip()
                numeric_like = text.str.fullmatch(_SERIAL_PATTERN, na=False)
                if bool(numeric_like.any()):
                    numeric = pd.to_numeric(text[numeric_like], errors="coerce")
                    in_range = numeric.between(EXCEL_SERIAL_MIN, EXCEL_SERIAL_MAX)
                    n_invalid += int((~in_range).sum())
                    if bool(in_range.any()):
                        dates = pd.to_datetime(
                            numeric.loc[in_range], unit="D", origin=EXCEL_EPOCH
                        ).astype("datetime64[s]")
                        parsed.loc[dates.index] = dates
                        n_serial += int(dates.notna().sum())

                is_text = (~numeric_like) & text.notna() & (text != "")
                if bool(is_text.any()):
                    remaining = text[is_text].copy()
                    converted = pd.Series(pd.NaT, index=remaining.index, dtype="datetime64[s]")
                    attempts = (
                        {},
                        {"format": "mixed"},
                        {"dayfirst": True},
                        {"format": "mixed", "dayfirst": True},
                    )
                    for kwargs in attempts:
                        if remaining.empty:
                            break
                        pending = converted.isna() & remaining.notna()
                        if not bool(pending.any()):
                            break
                        attempt = pd.to_datetime(remaining[pending], errors="coerce", **kwargs)
                        attempt = attempt.astype("datetime64[s]")
                        succeeded = attempt.notna()
                        if bool(succeeded.any()):
                            converted.loc[attempt.index[succeeded]] = attempt[succeeded]
                    parsed.loc[converted.index] = converted
                    n_text = int(converted.notna().sum())
                    n_invalid += int(converted.isna().sum())

    n_implausible = 0
    min_date: str | None = None
    max_date: str | None = None
    if n_total:
        observed_parsed = parsed.notna()
        if bool(observed_parsed.any()):
            years = parsed.dt.year
            min_year = pd.Timestamp(PLAUSIBLE_DATE_MIN).year
            max_year = pd.Timestamp(PLAUSIBLE_DATE_MAX).year
            n_implausible = int((observed_parsed & ((years < min_year) | (years > max_year))).sum())
            min_date = str(parsed.min().date())
            max_date = str(parsed.max().date())

    report = DateParseReport(
        column=column,
        n_total=n_total,
        n_missing_input=n_missing,
        n_datetime_passthrough=n_passthrough,
        n_excel_serial=n_serial,
        n_text_parsed=n_text,
        n_invalid=n_invalid,
        n_implausible=n_implausible,
        min_date=min_date,
        max_date=max_date,
    )
    return parsed, report
