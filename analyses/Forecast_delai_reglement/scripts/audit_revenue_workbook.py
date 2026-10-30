#!/usr/bin/env python
"""T1 — Audit de chargement du classeur Revenue (lecture seule).

Références :
- Guide OpenCode, section 22 « Premier prompt concret » (points 1 à 7) ;
- Spécification, étape T1 « Audit de chargement » (livrables et critères).

Ce script :
- lit le classeur source en lecture seule et contrôle son empreinte SHA-256
  avant/après (aucune écriture dans le fichier source) ;
- produit les dimensions et colonnes des feuilles ``Revenue_database`` et ``Query1`` ;
- produit les valeurs distinctes et fréquences de ``Source``, ``Payment status``,
  ``Deal status``, ``Sales status``, ``Scenario``, ``TransType``, ``Revenue category`` ;
- produit la complétude des colonnes critiques ;
- contrôle la normalisation ``Paid/True -> True``, ``Unpaid/False -> False``,
  valeurs inconnues/vides -> ``NA`` ;
- produit l'audit des doublons exacts et des clés candidates, par scénario ;
- produit le contrôle des dates et des types ;
- écrit un rapport Markdown et des CSV dans ``data/reports/eda/``, plus
  ``audit_t1_report.json`` et des copies tabulaires dans ``data/t1/``.

Aucune modélisation n'est exécutée. Aucune ligne n'est supprimée.
"""

from __future__ import annotations

import argparse
import json
import logging
import platform
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import pandas as pd

from opencell_payment import __version__ as package_version
from opencell_payment.config import AuditConfig, ConfigError
from opencell_payment.io import (
    compare_sheets,
    frame_memory_mb,
    profile_columns,
    read_revenue_workbook,
    sha256_file,
    value_frequencies,
)
from opencell_payment.normalize import normalize_payment_status, parse_dates, status_mapping_table

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.audit_t1")

FREQUENCY_CSV = "value_frequencies.csv"
SCHEMA_CSV = "sheet_schema.csv"
MISSINGNESS_CSV = "missingness.csv"
STATUS_CSV = "status_mapping.csv"
DUPLICATES_CSV = "duplicate_audit.csv"
DATES_CSV = "date_type_checks.csv"
COMPARISON_CSV = "source_sheet_comparison.csv"
COMPARISON_DETAIL_CSV = "source_sheet_comparison_detail.csv"
REPORT_MD = "audit_report.md"
REPORT_JSON = "audit_t1_report.json"
LOG_FILENAME = "audit_t1_run.log"

COMPARISON_DETAIL_CAP = 2000


def setup_logging(reports_dir: Path, level: str = "INFO") -> Path:
    """Journal console + fichier dans ``reports_dir``."""
    reports_dir.mkdir(parents=True, exist_ok=True)
    log_path = reports_dir / LOG_FILENAME
    LOGGER.setLevel(getattr(logging, level.upper(), logging.INFO))
    LOGGER.handlers.clear()
    formatter = logging.Formatter("%(asctime)s | %(levelname)s | %(name)s | %(message)s")
    console = logging.StreamHandler(sys.stdout)
    console.setFormatter(formatter)
    file_handler = logging.FileHandler(log_path, mode="w", encoding="utf-8")
    file_handler.setFormatter(formatter)
    LOGGER.addHandler(console)
    LOGGER.addHandler(file_handler)
    return log_path


def _journal(journal: list[dict[str, Any]], step: str, started: float, **extra: Any) -> None:
    entry = {"step": step, "seconds": round(time.perf_counter() - started, 3)}
    entry.update(extra)
    journal.append(entry)
    LOGGER.info("Étape %s terminée en %.3f s | %s", step, entry["seconds"], extra)


def _audit_status(frame: pd.DataFrame, sheet: str) -> tuple[pd.DataFrame, dict[str, Any]]:
    if "Payment status" not in frame.columns:
        empty = pd.DataFrame(
            columns=["sheet", "raw_value", "payment_status_norm", "status_quality", "n"]
        )
        return empty, {"error": "colonne Payment status absente"}
    norm, quality = normalize_payment_status(frame["Payment status"])
    table = status_mapping_table(frame["Payment status"], norm, quality)
    table.insert(0, "sheet", sheet)
    table["payment_status_norm"] = table["payment_status_norm"].map(
        {True: "True", False: "False"}
    ).fillna("<NA>")
    summary = {
        "n_rows": int(len(frame)),
        "n_known_true": int((norm == True).sum()),
        "n_known_false": int((norm == False).sum()),
        "n_missing": int((quality == "MISSING").sum()),
        "n_unknown": int((quality == "UNKNOWN").sum()),
    }
    unknown_values = (
        frame.loc[quality == "UNKNOWN", "Payment status"]
        .astype("string")
        .fillna("<VIDE>")
        .value_counts()
        .to_dict()
    )
    summary["unknown_values"] = {str(k): int(v) for k, v in unknown_values.items()}
    return table, summary


def _audit_duplicates(frame: pd.DataFrame, sheet: str, candidate_keys: tuple[tuple[str, ...], ...]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    n_exact_extra = int(frame.duplicated().sum())
    n_exact_involved = int(frame.duplicated(keep=False).sum())
    rows.append(
        {
            "sheet": sheet,
            "check_type": "exact_row",
            "key": "<toutes les colonnes>",
            "scenario": "TOUS",
            "n_rows_considered": int(len(frame)),
            "n_duplicate_groups": n_exact_involved - n_exact_extra if n_exact_involved else 0,
            "n_rows_in_duplicates": n_exact_involved,
            "n_extra_rows": n_exact_extra,
        }
    )
    scenarios = (
        sorted(frame["Scenario"].dropna().astype("string").unique())
        if "Scenario" in frame.columns
        else []
    )
    for key in candidate_keys:
        missing_cols = [c for c in key if c not in frame.columns]
        if missing_cols:
            rows.append(
                {
                    "sheet": sheet,
                    "check_type": "candidate_key",
                    "key": " + ".join(key),
                    "scenario": "ABSENT",
                    "n_rows_considered": 0,
                    "n_duplicate_groups": 0,
                    "n_rows_in_duplicates": 0,
                    "n_extra_rows": 0,
                    "note": f"colonnes absentes: {missing_cols}",
                }
            )
            continue
        for scenario in ["TOUS", *scenarios]:
            subset = frame if scenario == "TOUS" else frame.loc[
                frame["Scenario"].astype("string") == scenario
            ]
            if subset.empty:
                continue
            duplicated = subset.duplicated(subset=list(key), keep=False)
            extra = int(subset.duplicated(subset=list(key)).sum())
            involved = int(duplicated.sum())
            groups = 0
            if involved:
                group_sizes = subset.loc[duplicated].groupby(
                    list(key), dropna=False, observed=True
                ).size()
                groups = int((group_sizes > 1).sum())
            rows.append(
                {
                    "sheet": sheet,
                    "check_type": "candidate_key",
                    "key": " + ".join(key),
                    "scenario": scenario,
                    "n_rows_considered": int(len(subset)),
                    "n_duplicate_groups": groups,
                    "n_rows_in_duplicates": involved,
                    "n_extra_rows": extra,
                    "note": "",
                }
            )
    return rows


def _audit_dates(frame: pd.DataFrame, sheet: str, configured: tuple[str, ...]) -> pd.DataFrame:
    columns_present = [str(c) for c in frame.columns]
    date_like = [c for c in columns_present if "date" in c.casefold()]
    targets: dict[str, str] = {}
    for column in configured:
        if column in columns_present:
            targets[column] = "config"
    for column in date_like:
        targets.setdefault(column, "nom_de_colonne")
    rows: list[dict[str, Any]] = []
    for column, origin in targets.items():
        _, report = parse_dates(frame[column], column=column)
        row = report.to_row(sheet)
        row["dtype_source"] = str(frame[column].dtype)
        row["column_origin"] = origin
        rows.append(row)
    return pd.DataFrame(rows)


def _to_csv(frame: pd.DataFrame, path: Path) -> dict[str, Any]:
    frame.to_csv(path, index=False, encoding="utf-8")
    return {"file": str(path), "rows": int(len(frame)), "bytes": path.stat().st_size}


def _write_copies(frames: dict[str, pd.DataFrame], config: AuditConfig) -> dict[str, Any]:
    if not config.write_copies:
        return {"enabled": False, "format": None, "files": []}
    config.t1_dir.mkdir(parents=True, exist_ok=True)
    copy_format = "parquet"
    try:
        import pyarrow  # noqa: F401
    except Exception:  # pragma: no cover - dépend de l'environnement
        copy_format = "csv"
        LOGGER.warning(
            "pyarrow indisponible : copies tabulaires en CSV (limite documentée, "
            "pas de Parquet)."
        )
    files: list[dict[str, Any]] = []
    if copy_format == "parquet":
        try:
            for sheet, frame in frames.items():
                frame.to_parquet(config.t1_dir / f"{sheet}.parquet", index=False)
        except Exception as exc:
            # Les classeurs Excel peuvent contenir une colonne date mélangeant
            # numéro de série, texte et date. Ne pas forcer une conversion
            # silencieuse : conserver une copie fidèle en CSV.
            LOGGER.warning("Parquet incompatible avec les types source (%s) : repli CSV.", type(exc).__name__)
            for target in config.t1_dir.glob("*.parquet"):
                target.unlink(missing_ok=True)
            copy_format = "csv"
    for sheet, frame in frames.items():
        target = config.t1_dir / f"{sheet}.csv" if copy_format == "csv" else config.t1_dir / f"{sheet}.parquet"
        if copy_format == "csv":
            frame.to_csv(target, index=False, encoding="utf-8")
        files.append({"sheet": sheet, "file": str(target), "bytes": target.stat().st_size})
    return {"enabled": True, "format": copy_format, "files": files}


def _md_table(frame: pd.DataFrame, max_rows: int = 60) -> str:
    if frame.empty:
        return "*(vide)*\n"
    view = frame.head(max_rows)
    header = "| " + " | ".join(str(c) for c in view.columns) + " |"
    sep = "|" + "|".join(["---"] * len(view.columns)) + "|"
    lines = [header, sep]
    for _, row in view.iterrows():
        cells = ["" if pd.isna(value) else str(value) for value in row.tolist()]
        lines.append("| " + " | ".join(cells) + " |")
    if len(frame) > max_rows:
        lines.append(f"| *… {len(frame) - max_rows} lignes supplémentaires dans le CSV* |  |")
    return "\n".join(lines) + "\n"


def _build_markdown(report: dict[str, Any], tables: dict[str, pd.DataFrame]) -> str:
    source = report["source"]
    lines: list[str] = []
    lines.append("# T1 — Rapport d'audit de chargement du classeur Revenue\n")
    lines.append(f"- **Run** : `{report['run_id']}`")
    lines.append(f"- **Généré le** : {report['generated_at_utc']} (UTC)")
    lines.append(f"- **Script** : `scripts/audit_revenue_workbook.py` v{SCRIPT_VERSION} "
                 f"(package v{package_version})")
    lines.append(f"- **Source** : `{source['filename']}`")
    lines.append(f"- **SHA-256** : `{source['sha256_before']}`")
    lines.append(f"- **Taille** : {source['size_bytes']} octets")
    lines.append(f"- **Intégrité source inchangée après lecture** : "
                 f"**{source['sha256_unchanged']}**")
    lines.append(f"- **Python** {report['environment']['python']} · pandas "
                 f"{report['environment']['pandas']} · openpyxl "
                 f"{report['environment']['openpyxl']}")
    lines.append(f"- **Durée totale** : {report['elapsed_seconds']} s")
    lines.append(f"- **Modélisation exécutée** : **{report['modeling_performed']}**")
    lines.append(f"- **Données déclarées prêtes pour le modèle** : **{report['data_ready']}**")
    lines.append("")
    lines.append("Commandes de reproduction :\n")
    lines.append("```bash")
    for command in report["commands"]:
        lines.append(command)
    lines.append("```\n")

    lines.append("## 1. Dimensions et colonnes des feuilles\n")
    for sheet, sheet_info in report["sheets"].items():
        lines.append(f"### {sheet}\n")
        lines.append(f"- lignes : **{sheet_info['rows']}** · colonnes : "
                     f"**{sheet_info['columns']}** · mémoire : "
                     f"{sheet_info['memory_mb']} Mo")
        lines.append("- dtypes : " + json.dumps(sheet_info["dtype_counts"], ensure_ascii=False))
        lines.append("")
    lines.append("Détail des colonnes (schéma) :\n")
    lines.append(_md_table(tables["schema"], max_rows=120))

    lines.append("## 2. Valeurs distinctes et fréquences\n")
    freq = tables["frequencies"]
    for column in report["frequency_columns"]:
        lines.append(f"### `{column}`\n")
        subset = freq[freq["column"] == column]
        if subset.empty:
            lines.append("*(aucune ligne)*\n")
            continue
        lines.append(_md_table(subset, max_rows=40))

    lines.append("## 3. Complétude des colonnes critiques\n")
    lines.append(_md_table(tables["missingness_critical"], max_rows=60))
    lines.append("Colonnes avec valeurs manquantes (toutes colonnes, extrait CSV "
                 f"`{MISSINGNESS_CSV}`) :\n")
    all_missing = tables["missingness"].query("n_missing > 0")
    lines.append(_md_table(all_missing, max_rows=60))

    lines.append("## 4. Contrôle de normalisation des statuts\n")
    lines.append("Règle : `Paid`/`True` → `True` ; `Unpaid`/`False` → `False` ; "
                 "vide ou inconnu → `NA` (jamais `False`).\n")
    lines.append(_md_table(tables["status_mapping"], max_rows=80))
    lines.append("Synthèse par feuille :\n")
    lines.append(_md_table(tables["status_summary"], max_rows=10))

    lines.append("## 5. Doublons exacts et clés candidates par scénario\n")
    lines.append("Les clés testées sont des **candidats audités** : aucune n'est déclarée "
                 "unique à ce stade (grain à démontrer en T2).\n")
    lines.append(_md_table(tables["duplicates"], max_rows=120))

    lines.append("## 6. Contrôle des dates et des types\n")
    lines.append(_md_table(tables["dates"], max_rows=60))
    lines.append("Le détail des types par colonne figure dans le tableau de schéma "
                 "(section 1) et dans `sheet_schema.csv`.\n")

    lines.append("## 7. Comparaison des feuilles Revenue_database / Query1\n")
    lines.append(_md_table(tables["comparison"], max_rows=60))
    comparison_note = report["sheet_comparison"].get("interpretation", "")
    if comparison_note:
        lines.append(f"**Lecture** : {comparison_note}\n")

    lines.append("## 8. Contrôles d'intégrité\n")
    lines.append(_md_table(tables["integrity"], max_rows=30))

    lines.append("## 9. Journal des transformations\n")
    lines.append(_md_table(tables["journal"], max_rows=60))

    lines.append("## 10. Questions métier non résolues (OPEN_DECISION)\n")
    for question in report["open_questions"]:
        lines.append(f"- {question}")
    lines.append("")

    lines.append("## 11. Limites de ce rapport\n")
    for limit in report["limitations"]:
        lines.append(f"- {limit}")
    lines.append("")
    lines.append("**Ce rapport ne déclare pas les données prêtes** : les écarts de grain, "
                 "le statut des scénarios et les contradictions de paiement ne sont pas "
                 "encore expliqués (étapes T2 et suivantes).\n")
    return "\n".join(lines)


def run_audit(config: AuditConfig, write_outputs: bool = True) -> dict[str, Any]:
    """Exécute l'audit complet et retourne la structure du rapport JSON."""
    started = time.perf_counter()
    journal: list[dict[str, Any]] = []
    outputs: list[dict[str, Any]] = []

    if write_outputs:
        setup_logging(config.reports_dir, config.log_level)

    source = Path(config.source_path)
    if not source.exists():
        raise FileNotFoundError(f"Classeur source introuvable: {source}")

    step = time.perf_counter()
    size_bytes = source.stat().st_size
    sha_before = sha256_file(source)
    _journal(journal, "sha256_source_avant", step, sha256=sha_before, size_bytes=size_bytes)

    step = time.perf_counter()
    frames = read_revenue_workbook(source, config.sheet_names)
    row_counts = {name: int(len(frame)) for name, frame in frames.items()}
    _journal(journal, "lecture_feuilles", step, rows=row_counts)

    sheet_info: dict[str, Any] = {}
    schema_frames: list[pd.DataFrame] = []
    frequency_frames: list[pd.DataFrame] = []
    missingness_frames: list[pd.DataFrame] = []
    status_frames: list[pd.DataFrame] = []
    status_summary: dict[str, Any] = {}
    duplicate_rows: list[dict[str, Any]] = []
    date_frames: list[pd.DataFrame] = []

    for sheet, frame in frames.items():
        step = time.perf_counter()
        schema = profile_columns(frame, sheet)
        schema_frames.append(schema)
        frequency_frames.append(value_frequencies(frame, config.frequency_columns, sheet))
        missing = schema[["sheet", "column", "n_missing", "pct_missing", "n_distinct", "dtype"]].copy()
        missing["is_critical"] = missing["column"].isin(config.critical_columns)
        missingness_frames.append(missing)
        status_table, status_sum = _audit_status(frame, sheet)
        status_frames.append(status_table)
        status_summary[sheet] = status_sum
        duplicate_rows.extend(
            _audit_duplicates(frame, sheet, config.candidate_keys)
        )
        date_frames.append(_audit_dates(frame, sheet, config.date_columns))
        sheet_info[sheet] = {
            "rows": int(frame.shape[0]),
            "columns": int(frame.shape[1]),
            "column_names": [str(c) for c in frame.columns],
            "memory_mb": round(frame_memory_mb(frame), 3),
            "dtype_counts": {str(k): int(v) for k, v in frame.dtypes.astype(str).value_counts().items()},
        }
        _journal(journal, f"controles_{sheet}", step, rows=int(len(frame)))

    step = time.perf_counter()
    comparison_metrics, comparison_detail = compare_sheets(
        frames[config.sheet_names[0]],
        frames[config.sheet_names[1]],
        config.sheet_names[0],
        config.sheet_names[1],
    )
    comparison_dict = {
        str(row["metric"]): row["value"] for _, row in comparison_metrics.iterrows()
    }
    n_delta = int(comparison_dict.get("n_hash_values_with_delta", 0))
    shared = int(comparison_dict.get("n_rows_shared_value_a_and_b", 0))
    only_a = int(comparison_dict.get(f"n_rows_value_only_{config.sheet_names[0]}", 0))
    only_b = int(comparison_dict.get(f"n_rows_value_only_{config.sheet_names[1]}", 0))
    rules = str(comparison_dict.get("canonicalization_rules", ""))
    common_cols = int(comparison_dict.get("n_columns_common", 0))
    if n_delta == 0 and shared > 0:
        comparison_dict["interpretation"] = (
            f"Après normalisation technique des représentations (règles appliquées : {rules or 'aucune'}), "
            f"les {common_cols} colonnes communes présentent exactement les mêmes valeurs dans les deux "
            f"feuilles ({shared} lignes appariées sur {row_counts[config.sheet_names[0]]}), "
            "quelle que soit l'ordre des lignes (comparaison en multiset de hachages). "
            "Query1 n'ajoute que ses colonnes dérivées. La feuille de référence reste à arbitrer "
            "(OPEN_DECISION)."
        )
    else:
        diff_cols = str(comparison_dict.get("columns_with_different_values", ""))
        shared_total = int(
            comparison_dict.get(f"n_rows_{config.sheet_names[0]}", 0)
        ) + int(comparison_dict.get(f"n_rows_{config.sheet_names[1]}", 0))
        pct = (100.0 * shared / shared_total) if shared_total else 0.0
        comparison_dict["interpretation"] = (
            f"{shared}/{shared_total} lignes ({pct:.2f} %) appariées en multiset après "
            f"normalisation technique (règles appliquées : {rules or 'aucune'}). "
            f"{n_delta} valeurs de hachage diffèrent : {only_a} lignes présentes uniquement "
            f"dans {config.sheet_names[0]}, {only_b} uniquement dans {config.sheet_names[1]}. "
            f"Colonnes dont les multiset de valeurs diffèrent entre les feuilles : {diff_cols or '<aucune>'}. "
            "L'égalité du nombre de lignes ne prouve pas l'équivalence des feuilles ; "
            "la feuille de référence reste à arbitrer (OPEN_DECISION)."
        )
    _journal(journal, "comparaison_feuilles", step, n_delta=n_delta)

    step = time.perf_counter()
    sha_after = sha256_file(source)
    source_unchanged = sha_before == sha_after
    _journal(journal, "sha256_source_apres", step, unchanged=source_unchanged)
    if not source_unchanged:
        raise RuntimeError("Le classeur source a changé pendant l'audit !")

    tables = {
        "schema": pd.concat(schema_frames, ignore_index=True),
        "frequencies": pd.concat(frequency_frames, ignore_index=True),
        "missingness": pd.concat(missingness_frames, ignore_index=True),
        "status_mapping": pd.concat(status_frames, ignore_index=True),
        "duplicates": pd.DataFrame(duplicate_rows),
        "dates": pd.concat(date_frames, ignore_index=True),
        "comparison": comparison_metrics,
        "comparison_detail": comparison_detail,
    }
    tables["missingness_critical"] = tables["missingness"].loc[
        tables["missingness"]["is_critical"]
    ].reset_index(drop=True)
    status_summary_frame = pd.DataFrame(
        [
            {"sheet": sheet, **{k: v for k, v in values.items() if k != "unknown_values"}}
            for sheet, values in status_summary.items()
        ]
    )
    tables["status_summary"] = status_summary_frame

    integrity_rows = [
        {"control": "lignes_lues_par_feuille", "value": str(row_counts)},
        {"control": "lignes_supprimees", "value": 0},
        {"control": "colonnes_modifiees", "value": 0},
        {"control": "sha256_inchange", "value": str(source_unchanged)},
        {"control": "ecriture_dans_source", "value": "aucune (lecture seule)"},
        {"control": "modelisation_executee", "value": "False"},
    ]
    tables["integrity"] = pd.DataFrame(integrity_rows)
    tables["journal"] = pd.DataFrame(journal)

    copies_info = {"enabled": False, "format": None, "files": []}
    if write_outputs:
        config.reports_dir.mkdir(parents=True, exist_ok=True)
        step = time.perf_counter()
        outputs.append(_to_csv(tables["schema"], config.reports_dir / SCHEMA_CSV))
        outputs.append(_to_csv(tables["frequencies"], config.reports_dir / FREQUENCY_CSV))
        outputs.append(_to_csv(tables["missingness"], config.reports_dir / MISSINGNESS_CSV))
        outputs.append(_to_csv(tables["status_mapping"], config.reports_dir / STATUS_CSV))
        outputs.append(_to_csv(tables["duplicates"], config.reports_dir / DUPLICATES_CSV))
        outputs.append(_to_csv(tables["dates"], config.reports_dir / DATES_CSV))
        outputs.append(_to_csv(tables["comparison"], config.reports_dir / COMPARISON_CSV))
        if not tables["comparison_detail"].empty:
            detail = tables["comparison_detail"].head(COMPARISON_DETAIL_CAP)
            outputs.append(_to_csv(detail, config.reports_dir / COMPARISON_DETAIL_CSV))
        _journal(journal, "ecriture_csv", step, n_files=len(outputs))

        step = time.perf_counter()
        copies_info = _write_copies(frames, config)
        _journal(journal, "copies_t1", step, **{k: v for k, v in copies_info.items() if k != "files"})

    report: dict[str, Any] = {
        "run_id": uuid.uuid4().hex[:12],
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "source": {
            "path": str(source),
            "filename": source.name,
            "size_bytes": size_bytes,
            "sha256_before": sha_before,
            "sha256_after": sha_after,
            "sha256_unchanged": source_unchanged,
        },
        "environment": {
            "python": platform.python_version(),
            "pandas": pd.__version__,
            "openpyxl": _package_version("openpyxl"),
            "pyarrow": _package_version("pyarrow"),
            "platform": platform.platform(),
        },
        "sheets": sheet_info,
        "row_counts": row_counts,
        "frequency_columns": list(config.frequency_columns),
        "status_normalization": status_summary,
        "duplicates": duplicate_rows,
        "date_checks": tables["dates"].to_dict(orient="records"),
        "sheet_comparison": comparison_dict,
        "copies": copies_info,
        "integrity": {
            "source_unchanged": source_unchanged,
            "rows_read": row_counts,
            "dropped_rows": 0,
            "columns_modified": 0,
            "write_access_to_source": False,
        },
        "modeling_performed": False,
        "data_ready": False,
        "open_questions": list(config.open_questions),
        "limitations": [
            "La comparaison des feuilles repose sur un multiset de hachages de colonnes "
            "communes : elle ne prouve pas l'équivalence ligne par ligne ni le grain.",
            "Les clés candidates sont auditées, pas validées : l'identité d'événement et "
            "la table canonique sont traitées en T2.",
            "Les contradictions de paiement (statut/date/avoir) ne sont pas résolues ici.",
            "pyarrow indisponible dans cet environnement : copies tabulaires en CSV au "
            "lieu de Parquet (voir README)."
            if copies_info.get("format") != "parquet"
            else "Copies Parquet produites.",
            "Aucune modélisation ni statistique de délai n'est produite en T1.",
        ],
        "commands": [
            "python -m pip install -r requirements.txt  # ou : python -m pip install pandas numpy openpyxl pytest",
            "python scripts/audit_revenue_workbook.py --source data/raw/20260930_Revenue_f20261005_a20260930.xlsx",
            "python -m pytest -q",
        ],
        "journal": journal,
        "outputs": outputs,
        "log_file": str(config.reports_dir / LOG_FILENAME),
    }

    report["elapsed_seconds"] = round(time.perf_counter() - started, 3)

    if write_outputs:
        step = time.perf_counter()
        tables["journal"] = pd.DataFrame(journal)
        markdown = _build_markdown(report, tables)
        md_path = config.reports_dir / REPORT_MD
        md_path.write_text(markdown, encoding="utf-8")
        outputs.append({"file": str(md_path), "bytes": md_path.stat().st_size})
        _journal(journal, "ecriture_rapport_markdown", step, md=str(md_path))
        report["journal"] = journal
        report["outputs"] = outputs
        step = time.perf_counter()
        report_path = config.reports_dir / REPORT_JSON
        report_path.write_text(
            json.dumps(report, indent=2, ensure_ascii=False, default=str), encoding="utf-8"
        )
        outputs.append({"file": str(report_path), "bytes": report_path.stat().st_size})
        _journal(journal, "ecriture_rapport_json", step, json=str(report_path))
        report["journal"] = journal
        report["outputs"] = outputs

    report["elapsed_seconds"] = round(time.perf_counter() - started, 3)
    return report


def _package_version(name: str) -> str | None:
    try:
        from importlib.metadata import version

        return version(name)
    except Exception:
        return None


def build_parser() -> argparse.ArgumentParser:
    default_source = AuditConfig().source_path
    parser = argparse.ArgumentParser(description="Audit de chargement T1 (lecture seule).")
    parser.add_argument("--source", type=Path, default=default_source)
    parser.add_argument("--outdir", type=Path, default=None, help="Dossier des rapports (CSV/MD/JSON)")
    parser.add_argument("--t1-dir", type=Path, default=None, help="Dossier des copies tabulaires")
    parser.add_argument("--no-copies", action="store_true", help="Ne pas écrire de copies tabulaires")
    parser.add_argument("--log-level", default="INFO", choices=["DEBUG", "INFO", "WARNING", "ERROR"])
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    kwargs: dict[str, Any] = {
        "source_path": args.source,
        "log_level": args.log_level,
        "write_copies": not args.no_copies,
    }
    if args.outdir is not None:
        kwargs["reports_dir"] = args.outdir
    if args.t1_dir is not None:
        kwargs["t1_dir"] = args.t1_dir
    try:
        config = AuditConfig(**kwargs)
    except ConfigError as exc:
        print(f"Configuration invalide : {exc}", file=sys.stderr)
        return 2

    log_path = setup_logging(config.reports_dir, config.log_level)
    LOGGER.info("Début de l'audit T1 — source=%s", config.source_path)
    try:
        report = run_audit(config, write_outputs=True)
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        LOGGER.error("Échec de l'audit : %s", exc)
        return 1

    LOGGER.info(
        "Audit terminé en %s s | SHA-256 inchangé=%s | rapports dans %s | journal %s",
        report["elapsed_seconds"],
        report["source"]["sha256_unchanged"],
        config.reports_dir,
        log_path,
    )
    print("\n--- RÉSUMÉ ---")
    for sheet, info in report["sheets"].items():
        print(f"{sheet}: {info['rows']} lignes x {info['columns']} colonnes")
    print(f"SHA-256 source inchangée : {report['source']['sha256_unchanged']}")
    print(f"Fichiers générés : {len(report['outputs'])}")
    for output in report["outputs"]:
        print(f"  - {output['file']}")
    print(f"Questions métier ouvertes : {len(report['open_questions'])}")
    print("Aucune modélisation exécutée. Les données ne sont PAS déclarées prêtes.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
