"""Lecture seule, empreinte SHA-256 et profils de schéma.

Références : Guide OpenCode (sous-tâche B1) et Spécification (§4.1).
Le classeur source n'est jamais ouvert en écriture.
"""

from __future__ import annotations

import hashlib
import logging
import time
from pathlib import Path
from typing import Iterable

import pandas as pd

from .config import REQUIRED_SHEETS

logger = logging.getLogger(__name__)

_READ_CHUNK = 1024 * 1024


def sha256_file(path: str | Path) -> str:
    """Empreinte SHA-256 d'un fichier, lu en binaire uniquement."""
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(path)
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(_READ_CHUNK), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_revenue_workbook(
    path: str | Path,
    sheets: Iterable[str] = REQUIRED_SHEETS,
) -> dict[str, pd.DataFrame]:
    """Lit les feuilles demandées en lecture seule.

    Le fichier source n'est jamais modifié : seule la lecture est utilisée.
    """
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(path)
    sheets = tuple(sheets)
    started = time.perf_counter()
    xls = pd.ExcelFile(path, engine="openpyxl")
    try:
        missing = set(sheets) - set(xls.sheet_names)
        if missing:
            raise ValueError(f"Feuilles manquantes: {sorted(missing)}")
        frames: dict[str, pd.DataFrame] = {}
        for sheet in sheets:
            frame = pd.read_excel(xls, sheet_name=sheet)
            frames[sheet] = frame
            logger.info(
                "Feuille %s lue: %d lignes x %d colonnes", sheet, frame.shape[0], frame.shape[1]
            )
    finally:
        xls.close()
    logger.info("Lecture du classeur terminée en %.2f s", time.perf_counter() - started)
    return frames


def frame_memory_mb(frame: pd.DataFrame) -> float:
    """Mémoire occupée par un DataFrame (estimation profonde, en Mo)."""
    return float(frame.memory_usage(index=True, deep=True).sum()) / (1024 * 1024)


def profile_columns(frame: pd.DataFrame, sheet: str) -> pd.DataFrame:
    """Profil de complétude : type, manquants, cardinalité, valeurs fréquentes."""
    rows: list[dict[str, object]] = []
    total = len(frame)
    for column in frame.columns:
        series = frame[column]
        observed = series.dropna()
        top_values = ""
        if len(observed):
            top = observed.astype("string").value_counts().head(3)
            top_values = " | ".join(f"{value} ({count})" for value, count in top.items())
        rows.append(
            {
                "sheet": sheet,
                "column": str(column),
                "dtype": str(series.dtype),
                "n_rows": total,
                "n_missing": int(series.isna().sum()),
                "pct_missing": round(100.0 * float(series.isna().mean()), 4) if total else 0.0,
                "n_distinct": int(series.nunique(dropna=True)),
                "top_values": top_values,
            }
        )
    return pd.DataFrame(rows)


def value_frequencies(
    frame: pd.DataFrame,
    columns: Iterable[str],
    sheet: str,
) -> pd.DataFrame:
    """Valeurs distinctes et fréquences des colonnes demandées.

    Les colonnes absentes de la feuille sont signalées avec ``present=False``.
    """
    rows: list[dict[str, object]] = []
    for column in columns:
        if column not in frame.columns:
            rows.append(
                {
                    "sheet": sheet,
                    "column": column,
                    "value": "<COLONNE ABSENTE>",
                    "count": 0,
                    "pct": 0.0,
                    "present": False,
                }
            )
            continue
        series = frame[column]
        total = len(series)
        counts = series.astype("string").fillna("<VIDE>").value_counts(dropna=False)
        for value, count in counts.items():
            rows.append(
                {
                    "sheet": sheet,
                    "column": column,
                    "value": str(value),
                    "count": int(count),
                    "pct": round(100.0 * float(count) / total, 4) if total else 0.0,
                    "present": True,
                }
            )
    return pd.DataFrame(rows)


def _combined_hashes(frame: pd.DataFrame, columns: list[str]) -> "np.ndarray":
    """Hash combiné (addition uint64 mod 2^64) colonne par colonne.

    La conversion en mémoire reste faible : un hash par ligne, calculé colonne par
    colonne, sans conversion de la table entière en texte.
    """
    import numpy as np

    combined = np.zeros(len(frame), dtype=np.uint64)
    for column in columns:
        column_hash = pd.util.hash_pandas_object(frame[column], index=False).to_numpy(
            dtype=np.uint64, copy=False
        )
        combined = combined + column_hash  # débordement uint64 assumé
    return combined


def _is_datetime(series: pd.Series) -> bool:
    return series.dtype.kind == "M"


def _is_numeric(series: pd.Series) -> bool:
    return bool(pd.api.types.is_numeric_dtype(series))


def _serial_to_datetime(series: pd.Series) -> pd.Series:
    """Séries Excel (numériques) → dates canoniques ``datetime64[s]``."""
    numeric = pd.to_numeric(series, errors="coerce")
    converted = pd.to_datetime(numeric, unit="D", origin="1899-12-30", errors="coerce")
    return converted.astype("datetime64[s]")


def _coerce_numeric_like(series: pd.Series) -> pd.Series | None:
    """Tente une conversion numérique (dont booléens) ; ``None`` si échec."""
    observed = series.notna()
    if not bool(observed.any()):
        return pd.to_numeric(series, errors="coerce").astype("float64")
    numeric = pd.to_numeric(series, errors="coerce")
    if float(numeric[observed].notna().mean()) >= 0.9:
        return numeric.astype("float64")
    text = series.astype("string").str.strip().str.casefold()
    mapped = text.map({"true": 1.0, "false": 0.0, "yes": 1.0, "no": 0.0})
    if float(mapped[observed].notna().mean()) >= 0.9:
        return mapped.astype("float64")
    return None


def _coerce_datetime_like(series: pd.Series) -> pd.Series | None:
    """Tente un parsing de dates ; ``None`` si échec."""
    text = series.astype("string").str.strip()
    observed = series.notna() & (text != "")
    if not bool(observed.any()):
        return None
    parsed = pd.to_datetime(text, errors="coerce", format="mixed")
    if float(parsed[observed].notna().mean()) >= 0.9:
        return parsed.astype("datetime64[s]")
    return None


def _canonicalize_pair(
    left: pd.Series, right: pd.Series
) -> tuple[pd.Series, pd.Series, str]:
    """Normalisation technique non destructive d'une colonne sur les deux feuilles.

    Règles, dans l'ordre : datetime+datetime, numérique+numérique (dont booléens),
    datetime+numérique (série Excel), tentative coercition du côté ``object``,
    sinon conversion en texte des deux côtés.
    """
    left_dt, right_dt = _is_datetime(left), _is_datetime(right)
    left_num, right_num = _is_numeric(left), _is_numeric(right)

    if left_dt and right_dt:
        return left.astype("datetime64[s]"), right.astype("datetime64[s]"), "datetime"
    if left_num and right_num:
        return left.astype("float64"), right.astype("float64"), "numeric"
    if left_dt and right_num:
        return left.astype("datetime64[s]"), _serial_to_datetime(right), "datetime_vs_serial"
    if left_num and right_dt:
        return _serial_to_datetime(left), right.astype("datetime64[s]"), "serial_vs_datetime"

    if left_num:
        coerced = _coerce_numeric_like(right)
        if coerced is not None:
            return left.astype("float64"), coerced, "object_to_numeric"
        return left.astype("string"), right.astype("string"), "string_fallback"
    if right_num:
        coerced = _coerce_numeric_like(left)
        if coerced is not None:
            return coerced, right.astype("float64"), "numeric_to_object"
        return left.astype("string"), right.astype("string"), "string_fallback"
    if left_dt:
        coerced = _coerce_datetime_like(right)
        if coerced is not None:
            return left.astype("datetime64[s]"), coerced, "object_to_datetime"
        return left.astype("string"), right.astype("string"), "string_fallback"
    if right_dt:
        coerced = _coerce_datetime_like(left)
        if coerced is not None:
            return coerced, right.astype("datetime64[s]"), "datetime_to_object"
        return left.astype("string"), right.astype("string"), "string_fallback"
    return left.astype("string"), right.astype("string"), "string"


def compare_sheets(
    frame_a: pd.DataFrame,
    frame_b: pd.DataFrame,
    name_a: str,
    name_b: str,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Comparaison des deux feuilles sur colonnes communes.

    Retourne (métriques, hachages par valeur) : la comparaison est un multiset de
    hachages de lignes sur les colonnes communes après normalisation technique non
    destructive des représentations (dates en séries Excel, booléens, types) ; elle
    n'affirme pas l'équivalence ligne par ligne sans preuve supplémentaire.
    """
    cols_a = [str(c) for c in frame_a.columns]
    cols_b = [str(c) for c in frame_b.columns]
    common = [c for c in cols_a if c in cols_b]
    only_a = [c for c in cols_a if c not in cols_b]
    only_b = [c for c in cols_b if c not in cols_a]

    metrics: list[dict[str, object]] = [
        {"metric": f"n_rows_{name_a}", "value": len(frame_a)},
        {"metric": f"n_rows_{name_b}", "value": len(frame_b)},
        {"metric": "n_columns_common", "value": len(common)},
        {"metric": f"n_columns_only_{name_a}", "value": len(only_a)},
        {"metric": f"n_columns_only_{name_b}", "value": len(only_b)},
        {"metric": f"columns_only_{name_a}", "value": ", ".join(only_a) or "<aucune>"},
        {"metric": f"columns_only_{name_b}", "value": ", ".join(only_b) or "<aucune>"},
        {"metric": "n_duplicate_rows_exact_a", "value": int(frame_a.duplicated().sum())},
        {"metric": "n_duplicate_rows_exact_b", "value": int(frame_b.duplicated().sum())},
    ]

    detail_rows: list[dict[str, object]] = []
    metrics.append({"metric": "hash_method", "value": "addition uint64 des hashes par colonne"})
    if common:
        # Normalisation technique non destructive (guide B2) : représentations des
        # dates, booléens et types harmonisés avant hachage, sans modifier les sources.
        dtype_differences = [
            c for c in common if frame_a[c].dtype != frame_b[c].dtype
        ]
        metrics.append(
            {
                "metric": "columns_with_dtype_differences",
                "value": ", ".join(dtype_differences) or "<aucune>",
            }
        )
        prepared_a = frame_a[common].copy()
        prepared_b = frame_b[common].copy()
        rules: list[str] = []
        for column in common:
            canon_a, canon_b, rule = _canonicalize_pair(frame_a[column], frame_b[column])
            prepared_a[column] = canon_a
            prepared_b[column] = canon_b
            if rule not in {"datetime", "numeric", "string"}:
                rules.append(f"{column}:{rule}")
        metrics.append(
            {
                "metric": "canonicalization_rules",
                "value": " | ".join(rules) or "<aucune>",
            }
        )

        hash_a = pd.Series(_combined_hashes(prepared_a, common), index=frame_a.index)
        hash_b = pd.Series(_combined_hashes(prepared_b, common), index=frame_b.index)

        # Pour chaque colonne commune : les multisets de valeurs diffèrent-ils ?
        columns_differing: list[str] = []
        for column in common:
            counts_col_a = pd.util.hash_pandas_object(
                prepared_a[column], index=False
            ).value_counts()
            counts_col_b = pd.util.hash_pandas_object(
                prepared_b[column], index=False
            ).value_counts()
            index_union = counts_col_a.index.union(counts_col_b.index)
            if bool(
                (
                    counts_col_a.reindex(index_union, fill_value=0)
                    != counts_col_b.reindex(index_union, fill_value=0)
                ).any()
            ):
                columns_differing.append(column)
        metrics.append(
            {
                "metric": "n_columns_with_different_values",
                "value": len(columns_differing),
            }
        )
        metrics.append(
            {
                "metric": "columns_with_different_values",
                "value": ", ".join(columns_differing) or "<aucune>",
            }
        )

        counts_a = hash_a.value_counts()
        counts_b = hash_b.value_counts()
        shared_index = counts_a.index.intersection(counts_b.index)
        # Nombre de lignes dont la valeur apparaît dans les deux feuilles (multiset).
        shared_rows = int(counts_a.loc[shared_index].sum() + counts_b.loc[shared_index].sum())
        only_rows_a = int(counts_a.sum() - counts_a.loc[shared_index].sum())
        only_rows_b = int(counts_b.sum() - counts_b.loc[shared_index].sum())
        metrics.extend(
            [
                {"metric": "comparison_method", "value": "multiset de hachages (colonnes communes)"},
                {"metric": "n_rows_shared_value_a_and_b", "value": shared_rows},
                {"metric": f"n_rows_value_only_{name_a}", "value": only_rows_a},
                {"metric": f"n_rows_value_only_{name_b}", "value": only_rows_b},
                {"metric": "n_distinct_hashes_a", "value": int(counts_a.size)},
                {"metric": "n_distinct_hashes_b", "value": int(counts_b.size)},
            ]
        )
        delta_rows: list[dict[str, object]] = []
        for hash_value, count in counts_a.items():
            other = int(counts_b.get(hash_value, 0))
            if int(count) != other:
                delta_rows.append(
                    {
                        "row_hash": int(hash_value),
                        f"n_{name_a}": int(count),
                        f"n_{name_b}": other,
                        "delta": int(count) - other,
                    }
                )
        for hash_value, count in counts_b.items():
            if int(count) != int(counts_a.get(hash_value, 0)) and hash_value not in counts_a.index:
                delta_rows.append(
                    {
                        "row_hash": int(hash_value),
                        f"n_{name_a}": 0,
                        f"n_{name_b}": int(count),
                        "delta": -int(count),
                    }
                )
        delta_rows.sort(key=lambda row: -abs(int(row["delta"])))
        metrics.append({"metric": "n_hash_values_with_delta", "value": len(delta_rows)})
        detail_rows = delta_rows
    return pd.DataFrame(metrics), pd.DataFrame(detail_rows)
