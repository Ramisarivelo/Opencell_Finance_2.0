#!/usr/bin/env python
"""T4 — EDA des délais et baselines de référence.

Références :
- Spécification étape T4 « EDA et baselines » ;
- guide OpenCode §D6/D7 (EDA, figures anonymisées) et §I (baselines) ;
- BR-03, BR-07, BR-18/21, BR-25.

Ce script :
- lit la copie tabulaire T1 (ou le classeur source) en lecture seule ;
- reconstruit les cibles T3 à la clôture finale et à l'origine d'entraînement ;
- attache des attributs descriptifs pseudonymisés (client, catégorie, termes) ;
- produit les distributions, profils clients, taux d'exclusion et figures PNG ;
- ajuste les baselines B1/B2/B3 uniquement sur les paiements observés avant
  ``train_end`` et les évalue sur un holdout chronologique **exploratoire** ;
- compare B0 (date théorique source) lorsque la colonne est disponible ;
- écrit CSV + Markdown + JSON dans ``data/reports/eda/`` et ``data/t4/``.

Ce n'est PAS le protocole temporel gelé de T5. Aucun modèle de survie n'est
ajusté et aucun modèle final n'est sélectionné. Les données ne sont pas
déclarées prêtes.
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
from opencell_payment.baselines import (
    BASELINE_B1,
    BASELINE_METHODS,
    MEDIAN_BASELINES,
    baseline_scores,
    baseline_scores_by_segment,
    build_baseline_predictions,
    client_threshold_sensitivity,
    fallback_level_counts,
    fit_median_baselines,
    paired_baseline_scores,
)
from opencell_payment.config import (
    TARGET_STATE_CANDIDATE,
    TARGET_STATE_CENSORED,
    T4Config,
    ConfigError,
)
from opencell_payment.eda import (
    client_profile_table,
    delay_bucket_table,
    delay_overall_summary,
    exclusion_rate_table,
    figure_paths,
    group_delay_summary,
    plot_censoring_by_category,
    plot_client_dispersion,
    plot_delay_buckets,
    plot_delay_by_category,
    plot_delay_histogram,
    plot_temporal_trend,
    temporal_delay_summary,
)
from opencell_payment.invoice_attributes import (
    attach_invoice_descriptors,
    build_invoice_descriptors,
)
from opencell_payment.io import sha256_file
from opencell_payment.normalize import parse_dates
from opencell_payment.targets import build_targets_from_historical, resolve_cutoff_date

SCRIPT_VERSION = "1.0.0"
LOGGER = logging.getLogger("opencell_payment.baselines_eda_t4")

DELAY_SUMMARY_CSV = "t4_delay_summary.csv"
BUCKETS_CSV = "t4_delay_buckets.csv"
CATEGORY_CSV = "t4_delay_by_category.csv"
TERMS_CSV = "t4_delay_by_payment_terms.csv"
TEMPORAL_CSV = "t4_delay_temporal.csv"
CLIENT_PROFILE_CSV = "t4_client_profile.csv"
EXCLUSION_CSV = "t4_exclusion_rates.csv"
SCORES_CSV = "t4_baseline_scores.csv"
PAIRED_CSV = "t4_baseline_paired.csv"
BY_CATEGORY_CSV = "t4_baseline_by_category.csv"
FALLBACK_CSV = "t4_baseline_fallback.csv"
THRESHOLD_CSV = "t4_client_threshold_sensitivity.csv"
VALIDATION_CSV = "t4_validation_checks.csv"
PREDICTIONS_CSV = "t4_baseline_predictions.csv"
MODEL_JSON = "median_baselines.json"
REPORT_MD = "t4_baselines_eda_report.md"
REPORT_JSON = "t4_baselines_eda_report.json"
LOG_FILENAME = "t4_baselines_eda_run.log"

DATE_COLUMNS_TO_PARSE = (
    "Invoice date",
    "Date paid",
    "Date payment expected",
    "Due date",
    "Period start date",
    "Period end date",
    "Accrual date",
    "Period",
)

PREDICTION_OUTPUT_COLUMNS = (
    "Source",
    "Invoice ID",
    "target_state",
    "invoice_date",
    "event",
    "duration_days",
    "actual_delay",
    "actual_payment_date",
    "client_id",
    "revenue_category",
    "payment_terms",
    "date_payment_expected",
    "B0_delay",
    "B0_THEORETICAL_DATE_date",
    "B1_delay",
    "B1_GLOBAL_MEDIAN_date",
    "B2_delay",
    "B2_CATEGORY_MEDIAN_date",
    "B3_delay",
    "B3_CLIENT_MEDIAN_date",
    "B3_CLIENT_MEDIAN_fallback",
)


def setup_logging(reports_dir: Path, level: str = "INFO") -> Path:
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


def _to_csv(frame: pd.DataFrame, path: Path) -> dict[str, Any]:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(path, index=False, encoding="utf-8")
    return {"file": str(path), "rows": int(len(frame)), "bytes": path.stat().st_size}


def _md_table(frame: pd.DataFrame, max_rows: int = 30) -> str:
    if frame.empty:
        return "*(vide)*\n"
    view = frame.head(max_rows)
    header = "| " + " | ".join(str(c) for c in view.columns) + " |"
    sep = "|" + "|".join(["---"] * len(view.columns)) + "|"
    lines = [header, sep]
    for _, row in view.iterrows():
        cells = []
        for value in row.tolist():
            if pd.isna(value):
                cells.append("")
            elif isinstance(value, float):
                cells.append(f"{value:.4g}")
            else:
                cells.append(str(value))
        lines.append("| " + " | ".join(cells) + " |")
    if len(frame) > max_rows:
        lines.append(f"| *… {len(frame) - max_rows} lignes supplémentaires dans le CSV* |" + "  |" * (len(view.columns) - 1))
    return "\n".join(lines) + "\n"


def load_input(config: T4Config, workbook: Path | None) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Charge le frame d'entrée (CSV T1 par défaut, sinon classeur source)."""
    info: dict[str, Any] = {}
    if workbook is not None:
        from opencell_payment.io import read_revenue_workbook

        frames = read_revenue_workbook(workbook, ["Revenue_database"])
        frame = frames["Revenue_database"]
        info["input_mode"] = "workbook"
        info["input_path"] = str(workbook)
        info["input_sha256"] = sha256_file(workbook)
    else:
        path = config.t1_csv_path
        if not path.exists():
            raise FileNotFoundError(
                f"Copie T1 introuvable: {path}. Exécuter d'abord "
                "scripts/audit_revenue_workbook.py ou passer --workbook."
            )
        frame = pd.read_csv(path, dtype="string", low_memory=False)
        info["input_mode"] = "t1_csv"
        info["input_path"] = str(path)
        info["input_sha256"] = sha256_file(path)
    info["n_rows"] = int(len(frame))
    info["n_columns"] = int(frame.shape[1])
    return frame, info


def normalize_dates(frame: pd.DataFrame) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    reports: list[dict[str, Any]] = []
    out = frame.copy()
    for column in DATE_COLUMNS_TO_PARSE:
        if column not in out.columns:
            continue
        parsed, report = parse_dates(out[column], column=column)
        out[column] = parsed
        reports.append(report.to_row("input"))
    return out, reports


def _support_check(test_predictions: pd.DataFrame) -> dict[str, Any]:
    observed = pd.to_numeric(test_predictions["actual_delay"], errors="coerce").notna()
    clients = test_predictions.loc[observed, "client_id"].astype("string").nunique(dropna=True)
    n = int(observed.sum())
    return {
        "n_observed_test": n,
        "n_clients_observed_test": int(clients),
        "support_minimum_met": bool(n >= 50 and clients >= 10),
    }


def _validation_checks(
    targets_final: pd.DataFrame,
    train: pd.DataFrame,
    test_all: pd.DataFrame,
    train_end_date: pd.Timestamp,
    predictions: pd.DataFrame,
    scores: pd.DataFrame,
) -> pd.DataFrame:
    rows: list[dict[str, Any]] = []

    def add(name: str, passed: bool, detail: str, severity: str = "ERROR") -> None:
        rows.append(
            {
                "check": name,
                "status": "PASS" if passed else ("WARN" if severity == "WARNING" else "FAIL"),
                "severity": severity,
                "detail": detail,
            }
        )

    forecast_rows = int(targets_final["Source"].astype("string").str.casefold().eq("forecast").sum())
    add("BR-03_no_forecast_in_targets", forecast_rows == 0, f"{forecast_rows} ligne(s) Forecast")

    if train.empty or test_all.empty:
        add("temporal_split_non_empty", False, f"train={len(train)}, test={len(test_all)}")
    else:
        train_max = pd.to_datetime(train["invoice_date"], errors="coerce").max()
        test_min = pd.to_datetime(test_all["invoice_date"], errors="coerce").min()
        add(
            "temporal_split_strict",
            bool(train_max <= train_end_date < test_min),
            f"max train={train_max.date() if pd.notna(train_max) else None}, "
            f"train_end={train_end_date.date()}, "
            f"min test={test_min.date() if pd.notna(test_min) else None}",
        )

    train_observed = pd.to_numeric(train["event"], errors="coerce").eq(1)
    add(
        "train_uses_only_observed_payments",
        bool(train_observed.all()) and len(train) > 0,
        f"{int(train_observed.sum())}/{len(train)} paiements observés",
    )

    observed_test = int(pd.to_numeric(predictions["actual_delay"], errors="coerce").notna().sum())
    max_evaluated = int(scores["n_evaluated"].max()) if not scores.empty else 0
    add(
        "metrics_on_observed_test_only",
        max_evaluated <= observed_test,
        f"max n_evaluated={max_evaluated} <= n_observed_test={observed_test}",
    )

    median_columns = ["B1_delay", "B2_delay", "B3_delay"]
    negative_median = int(
        predictions[median_columns].apply(pd.to_numeric, errors="coerce").lt(0).any(axis=1).sum()
    )
    add(
        "median_delays_non_negative",
        negative_median == 0,
        f"{negative_median} délai(s) médian négatif(s)",
    )

    raw_name_columns = {"End customer", "Billable customer"}
    leaked = sorted(raw_name_columns & set(predictions.columns))
    add("no_raw_client_name_column", not leaked, f"colonnes présentes: {leaked}")

    client_series = predictions["client_id"].astype("string")
    client_ok = client_series.isna() | client_series.str.startswith("CL-").fillna(False)
    add(
        "client_pseudonymized",
        bool(client_ok.all()),
        f"{int((~client_ok).sum())} identifiant(s) client non pseudonymisé(s)",
    )

    support = _support_check(predictions)
    add(
        "preliminary_support",
        bool(support["support_minimum_met"]),
        f"n_observed={support['n_observed_test']}, "
        f"clients={support['n_clients_observed_test']} (seuils T4 indicatifs 50/10)",
        severity="WARNING",
    )
    return pd.DataFrame(rows)


def run_t4(
    config: T4Config,
    workbook: Path | None = None,
    write_outputs: bool = True,
) -> dict[str, Any]:
    """Exécute T4 et retourne la structure du rapport JSON."""
    started = time.perf_counter()
    journal: list[dict[str, Any]] = []
    outputs: list[dict[str, Any]] = []

    if write_outputs:
        setup_logging(config.reports_dir, config.log_level)

    cutoff_date = resolve_cutoff_date(config.cutoff)
    train_end_date = resolve_cutoff_date(config.train_end)
    LOGGER.info(
        "Début de T4 | entrée=%s | train_end=%s (%s) | cutoff=%s (%s)",
        workbook or config.t1_csv_path,
        config.train_end,
        train_end_date.date().isoformat(),
        config.cutoff,
        cutoff_date.date().isoformat(),
    )

    step = time.perf_counter()
    frame, input_info = load_input(config, workbook)
    _journal(journal, "chargement_entree", step, **{k: v for k, v in input_info.items()})

    step = time.perf_counter()
    frame, date_reports = normalize_dates(frame)
    _journal(journal, "normalisation_dates", step, n_columns=len(date_reports))

    step = time.perf_counter()
    descriptors = build_invoice_descriptors(
        frame,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
    )
    _journal(journal, "attributs_descriptifs", step, n_invoices=int(len(descriptors)))

    step = time.perf_counter()
    targets_final = build_targets_from_historical(
        frame,
        config.cutoff,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
    )
    targets_final = attach_invoice_descriptors(targets_final, descriptors)
    _journal(journal, "cibles_cloture_finale", step, n_targets=int(len(targets_final)), cutoff=config.cutoff)

    step = time.perf_counter()
    targets_train = build_targets_from_historical(
        frame,
        config.train_end,
        sources=config.historical_sources,
        transtype=config.historical_transtype,
    )
    targets_train = attach_invoice_descriptors(targets_train, descriptors)
    _journal(journal, "cibles_origine_train", step, n_targets=int(len(targets_train)), cutoff=config.train_end)

    # --- Populations ---------------------------------------------------------
    train = targets_train[
        targets_train["target_state"].astype("string").eq(TARGET_STATE_CANDIDATE)
    ].copy()
    test_all = targets_final[
        pd.to_datetime(targets_final["invoice_date"], errors="coerce") > train_end_date
    ].copy()
    test = test_all[
        test_all["target_state"].astype("string").isin(
            [TARGET_STATE_CANDIDATE, TARGET_STATE_CENSORED]
        )
    ].copy()
    test_out_of_scope_states = test_all[
        ~test_all["target_state"].astype("string").isin(
            [TARGET_STATE_CANDIDATE, TARGET_STATE_CENSORED]
        )
    ]

    # --- Baselines -----------------------------------------------------------
    step = time.perf_counter()
    model = fit_median_baselines(
        train,
        min_client_history=config.min_client_history,
        min_category_history=config.min_category_history,
        fitted_cutoff=train_end_date,
    )
    _journal(
        journal,
        "ajustement_baselines",
        step,
        n_train_observed=model.n_train_observed,
        n_clients_eligible=len(model.client_medians),
        n_categories_eligible=len(model.category_medians),
    )

    step = time.perf_counter()
    predictions = build_baseline_predictions(test, model)
    scores = baseline_scores(predictions, reference=BASELINE_B1)
    paired_all = paired_baseline_scores(predictions, BASELINE_METHODS)
    paired_all["population"] = "paired_with_B0"
    paired_medians = paired_baseline_scores(predictions, MEDIAN_BASELINES)
    paired_medians["population"] = "paired_median_methods"
    paired = pd.concat([paired_all, paired_medians], ignore_index=True)
    by_category = baseline_scores_by_segment(
        predictions,
        "revenue_category",
        methods=BASELINE_METHODS,
        min_observed=config.min_group_observed,
    )
    fallback = fallback_level_counts(predictions)
    _journal(journal, "scores_baselines", step, n_test=int(len(test)))

    step = time.perf_counter()
    threshold = client_threshold_sensitivity(
        train,
        test,
        config.client_history_thresholds,
        min_category_history=config.min_category_history,
        fitted_cutoff=train_end_date,
    )
    _journal(journal, "sensibilite_seuil_client", step, n_thresholds=int(len(threshold)))

    # --- EDA -----------------------------------------------------------------
    step = time.perf_counter()
    delay_summary = delay_overall_summary(targets_final)
    buckets = delay_bucket_table(targets_final, labels=config.delay_buckets)
    category_summary = group_delay_summary(
        targets_final, ["revenue_category"], min_observed=config.min_group_observed
    )
    terms_summary = group_delay_summary(
        targets_final, ["payment_terms"], min_observed=config.min_group_observed
    )
    temporal = temporal_delay_summary(targets_final, freq="Q")
    client_profiles = client_profile_table(
        targets_final, cutoff_date, min_observed=config.min_group_observed
    )
    exclusions = exclusion_rate_table(
        targets_final,
        dimensions=("Source", "revenue_category", "payment_terms"),
    )
    _journal(
        journal,
        "tables_eda",
        step,
        n_clients=int(len(client_profiles)),
        n_categories=int(len(category_summary)),
    )

    figures: dict[str, str] = {}
    if write_outputs:
        step = time.perf_counter()
        paths = figure_paths(config.figures_dir)
        figures["delay_histogram"] = str(plot_delay_histogram(targets_final, paths["delay_histogram"]))
        figures["delay_buckets"] = str(plot_delay_buckets(buckets, paths["delay_buckets"]))
        figures["delay_by_category"] = str(
            plot_delay_by_category(category_summary, paths["delay_by_category"])
        )
        figures["censoring_by_category"] = str(
            plot_censoring_by_category(category_summary, paths["censoring_by_category"])
        )
        figures["temporal_trend"] = str(plot_temporal_trend(temporal, paths["temporal_trend"]))
        figures["client_dispersion"] = str(
            plot_client_dispersion(client_profiles, paths["client_dispersion"])
        )
        _journal(journal, "figures", step, n_figures=len(figures))

    # --- Validation ----------------------------------------------------------
    step = time.perf_counter()
    validation = _validation_checks(
        targets_final, train, test_all, train_end_date, predictions, scores
    )
    failed = validation[validation["status"] == "FAIL"]
    warnings = validation[validation["status"] == "WARN"]
    _journal(
        journal,
        "validation",
        step,
        n_failed=int(len(failed)),
        n_warnings=int(len(warnings)),
    )
    for row in failed.itertuples(index=False):
        LOGGER.error("Violation T4: %s | %s", row.check, row.detail)
    for row in warnings.itertuples(index=False):
        LOGGER.warning("Avertissement T4: %s | %s", row.check, row.detail)

    # --- Intégrité de l'entrée ----------------------------------------------
    step = time.perf_counter()
    sha_check = input_info.get("input_sha256")
    if workbook is not None and sha_check:
        unchanged = sha256_file(workbook) == sha_check
    else:
        unchanged = True
    _journal(journal, "integrite_entree", step, unchanged=unchanged)
    if workbook is not None and not unchanged:
        raise RuntimeError("Le fichier d'entrée a changé pendant le traitement T4 !")

    predictions_out = predictions[
        [c for c in PREDICTION_OUTPUT_COLUMNS if c in predictions.columns]
    ].copy()

    tables: dict[str, pd.DataFrame] = {
        "delay_summary": delay_summary,
        "buckets": buckets,
        "category_summary": category_summary,
        "terms_summary": terms_summary,
        "temporal": temporal,
        "client_profiles": client_profiles,
        "exclusions": exclusions,
        "scores": scores,
        "paired": paired,
        "by_category": by_category,
        "fallback": fallback,
        "threshold": threshold,
        "validation": validation,
        "predictions": predictions_out,
        "date_reports": pd.DataFrame(date_reports),
    }

    if write_outputs:
        config.reports_dir.mkdir(parents=True, exist_ok=True)
        config.t4_dir.mkdir(parents=True, exist_ok=True)
        step = time.perf_counter()
        outputs.append(_to_csv(delay_summary, config.reports_dir / DELAY_SUMMARY_CSV))
        outputs.append(_to_csv(buckets, config.reports_dir / BUCKETS_CSV))
        outputs.append(_to_csv(category_summary, config.reports_dir / CATEGORY_CSV))
        outputs.append(_to_csv(terms_summary, config.reports_dir / TERMS_CSV))
        outputs.append(_to_csv(temporal, config.reports_dir / TEMPORAL_CSV))
        outputs.append(_to_csv(client_profiles, config.reports_dir / CLIENT_PROFILE_CSV))
        outputs.append(_to_csv(exclusions, config.reports_dir / EXCLUSION_CSV))
        outputs.append(_to_csv(scores, config.reports_dir / SCORES_CSV))
        outputs.append(_to_csv(paired, config.reports_dir / PAIRED_CSV))
        outputs.append(_to_csv(by_category, config.reports_dir / BY_CATEGORY_CSV))
        outputs.append(_to_csv(fallback, config.reports_dir / FALLBACK_CSV))
        outputs.append(_to_csv(threshold, config.reports_dir / THRESHOLD_CSV))
        outputs.append(_to_csv(validation, config.reports_dir / VALIDATION_CSV))
        outputs.append(_to_csv(predictions_out, config.t4_dir / PREDICTIONS_CSV))
        model_json = config.t4_dir / MODEL_JSON
        model_json.write_text(
            json.dumps(model.to_dict(), ensure_ascii=False, indent=2, default=str),
            encoding="utf-8",
        )
        outputs.append(
            {
                "file": str(model_json),
                "rows": 1,
                "bytes": model_json.stat().st_size,
            }
        )
        _journal(journal, "ecriture_csv", step, n_files=len(outputs))

    support = _support_check(predictions)
    report: dict[str, Any] = {
        "run_id": uuid.uuid4().hex[:12],
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "script_version": SCRIPT_VERSION,
        "package_version": package_version,
        "input": input_info,
        "input_unchanged": unchanged,
        "environment": {
            "python": platform.python_version(),
            "pandas": pd.__version__,
            "platform": platform.platform(),
        },
        "protocol": "T4_exploratory_holdout (non gelé ; T5 fera foi)",
        "cutoff": config.cutoff,
        "cutoff_date": cutoff_date.date().isoformat(),
        "train_end": config.train_end,
        "train_end_date": train_end_date.date().isoformat(),
        "min_client_history": config.min_client_history,
        "min_category_history": config.min_category_history,
        "client_history_thresholds": list(config.client_history_thresholds),
        "n_train_invoices": int(len(train)),
        "n_train_observed": int(model.n_train_observed),
        "n_test_all_after_train_end": int(len(test_all)),
        "n_test_scored": int(len(test)),
        "n_test_excluded_states": int(len(test_out_of_scope_states)),
        "n_test_observed": int(support["n_observed_test"]),
        "n_test_clients_observed": int(support["n_clients_observed_test"]),
        "support_minimum_met": bool(support["support_minimum_met"]),
        "baseline_model": model.to_dict(),
        "delay_summary": delay_summary.to_dict(orient="records"),
        "baseline_scores": scores.to_dict(orient="records"),
        "paired_scores": paired.to_dict(orient="records"),
        "fallback_levels": fallback.to_dict(orient="records"),
        "threshold_sensitivity": threshold.to_dict(orient="records"),
        "validation": validation.to_dict(orient="records"),
        "validation_failures": failed.to_dict(orient="records"),
        "validation_warnings": warnings.to_dict(orient="records"),
        "figures": figures,
        "modeling_performed": False,
        "data_ready": False,
        "open_questions": [
            "OPEN_DECISION (OD-02): Date payment expected est-elle une date théorique "
            "existante, une échéance calculée ou une date déjà prédite ? B0 reste un "
            "comparateur provisoire.",
            "OPEN_DECISION (OD-08): comment identifier avec certitude un avoir appliqué "
            "à une facture (lettrage) ?",
            "OPEN_DECISION (OD-09): les paiements historiques représentent-ils le "
            "règlement intégral ?",
            "OPEN_DECISION: le seuil d'historique client (5 par défaut) doit être gelé "
            "en validation interne, pas choisi sur le test final.",
        ],
        "limitations": [
            "Le holdout T4 est exploratoire (train_end="
            + config.train_end
            + ", cutoff="
            + config.cutoff
            + ") ; T5 doit geler le protocole temporel.",
            "Les médianes B1/B2/B3 ignorent la censure du train (les paiements non "
            "observés à l'origine sont exclus) : elles peuvent sous-estimer les délais. "
            "Kaplan-Meier sera évalué en T7.",
            "B0 dépend de Date payment expected, absente sur une large part de "
            "l'historique et de sémantique non confirmée (OD-02).",
            "Aucune métrique de cash mensuel n'est calculée ici : l'arbitrage du grain "
            "et des montants est reporté à T14.",
            "Aucun modèle de survie, aucun sélecteur et aucune prédiction Forecast ne "
            "sont produits en T4.",
            "Les attributs client/catégorie sont descriptifs et ne constituent pas la "
            "matrice de features de T6.",
        ],
        "commands": [
            "python -m pip install -r requirements.txt",
            "python scripts/run_baselines_eda.py --cutoff "
            + config.cutoff
            + " --train-end "
            + config.train_end,
            "python -m pytest -q",
        ],
        "journal": journal,
        "outputs": outputs,
        "seconds_total": round(time.perf_counter() - started, 3),
    }

    if write_outputs:
        md_path = config.reports_dir / REPORT_MD
        json_path = config.reports_dir / REPORT_JSON
        md_path.write_text(_render_markdown(report, tables), encoding="utf-8")
        json_path.write_text(
            json.dumps(report, ensure_ascii=False, indent=2, default=str),
            encoding="utf-8",
        )
        LOGGER.info("Rapports: %s | %s", md_path, json_path)

    LOGGER.info(
        "T4 terminé en %.3f s | test=%d | observés=%d | échecs=%d | rapports dans %s",
        report["seconds_total"],
        len(test),
        support["n_observed_test"],
        len(failed),
        config.reports_dir,
    )
    return report


def _render_markdown(report: dict[str, Any], tables: dict[str, pd.DataFrame]) -> str:
    lines: list[str] = []
    lines.append("# T4 — Rapport EDA et baselines\n")
    lines.append(f"- **Run** : `{report['run_id']}`")
    lines.append(f"- **Généré le** : {report['generated_at_utc']} (UTC)")
    lines.append(
        f"- **Script** : `scripts/run_baselines_eda.py` v{report['script_version']} "
        f"(package v{report['package_version']})"
    )
    lines.append(f"- **Entrée** : `{report['input']['input_path']}` ({report['input']['input_mode']})")
    lines.append(f"- **SHA-256 entrée** : `{report['input']['input_sha256']}`")
    lines.append(f"- **Entrée inchangée après traitement** : **{report['input_unchanged']}**")
    lines.append(f"- **Protocole** : {report['protocol']}")
    lines.append(f"- **Origine train** : `{report['train_end']}` -> **{report['train_end_date']}**")
    lines.append(f"- **Clôture finale** : `{report['cutoff']}` -> **{report['cutoff_date']}**")
    lines.append(f"- **Python** {report['environment']['python']} · pandas {report['environment']['pandas']}")
    lines.append(f"- **Durée totale** : {report['seconds_total']} s")
    lines.append(f"- **Modélisation exécutée** : **{report['modeling_performed']}**")
    lines.append(f"- **Données déclarées prêtes** : **{report['data_ready']}**")
    n_fail = len(report["validation_failures"])
    n_warn = len(report["validation_warnings"])
    lines.append(f"- **Contrôles en échec** : **{n_fail}** · avertissements : **{n_warn}**\n")

    lines.append("Commandes de reproduction :\n")
    lines.append("```bash")
    for command in report["commands"]:
        lines.append(command)
    lines.append("```\n")

    lines.append("## 1. Populations et support\n")
    lines.append(
        "Le train ne contient que les factures émises et réglées au plus tard à "
        "l'origine d'entraînement. Le test contient les factures émises strictement "
        "après cette origine ; seules les dates réellement observées servent aux "
        "métriques de délai.\n"
    )
    populations = pd.DataFrame(
        [
            {"population": "train (CANDIDATE observés)", "n": report["n_train_invoices"]},
            {"population": "test (CANDIDATE + CENSORED)", "n": report["n_test_scored"]},
            {"population": "test — dates observées", "n": report["n_test_observed"]},
            {
                "population": "test — clients distincts observés",
                "n": report["n_test_clients_observed"],
            },
            {
                "population": "test — états hors score (REVIEW/EXCLUDED/OUT_OF_SCOPE)",
                "n": report["n_test_excluded_states"],
            },
        ]
    )
    lines.append(_md_table(populations))
    lines.append(
        f"Support minimum indicatif (50 paiements / 10 clients) : "
        f"**{'atteint' if report['support_minimum_met'] else 'non atteint'}**.\n"
    )

    lines.append("## 2. Distribution des délais observés\n")
    lines.append(_md_table(tables["delay_summary"], max_rows=5))
    lines.append(_md_table(tables["buckets"], max_rows=10))
    lines.append(
        "Figures : `t4_delay_histogram.png`, `t4_delay_buckets.png` "
        "(histogramme tronqué à 365 j pour l'affichage, sans plafonnement des données).\n"
    )

    lines.append("## 3. Délais et censure par catégorie\n")
    lines.append(_md_table(tables["category_summary"], max_rows=20))
    lines.append(
        "Figures : `t4_delay_by_category.png`, `t4_censoring_by_category.png`. "
        "Les groupes sous le seuil d'observation sont marqués `reliable = False`.\n"
    )

    lines.append("## 4. Effet des conditions de paiement\n")
    lines.append(_md_table(tables["terms_summary"], max_rows=20))

    lines.append("## 5. Tendance temporelle\n")
    lines.append(_md_table(tables["temporal"], max_rows=40))
    lines.append("Figure : `t4_delay_temporal.png`. Les périodes récentes peuvent être censurées.\n")

    lines.append("## 6. Profils clients pseudonymisés\n")
    lines.append(
        "Aucun nom client n'est présent : les identifiants `CL-...` sont des hash "
        "tronqués. La dispersion intra-client est mesurée par l'IQR et la MAD.\n"
    )
    lines.append(_md_table(tables["client_profiles"], max_rows=20))

    lines.append("## 7. Taux d'exclusion et de revue\n")
    lines.append(_md_table(tables["exclusions"], max_rows=30))
    lines.append(
        "Les états suivent T3 : `CANDIDATE`, `CENSORED`, `REVIEW`, `EXCLUDED_LABEL`, "
        "`OUT_OF_SCOPE`. Aucune ligne n'est supprimée.\n"
    )

    lines.append("## 8. Scores des baselines\n")
    lines.append(
        "B0 = date théorique source (comparateur, OD-02 ouvert) ; B1 = médiane globale ; "
        "B2 = médiane catégorie avec repli global ; B3 = médiane client avec repli "
        "catégorie puis global. Les métriques de date excluent les censures.\n"
    )
    lines.append(_md_table(tables["scores"], max_rows=10))
    lines.append("### Comparaisons appariées\n")
    lines.append(_md_table(tables["paired"], max_rows=20))
    lines.append(
        "La comparaison avec B0 réduit fortement le support car la date théorique est "
        "souvent absente ; elle est rapportée séparément de la comparaison des "
        "médianes.\n"
    )
    lines.append("### Scores par catégorie\n")
    lines.append(_md_table(tables["by_category"], max_rows=40))

    lines.append("## 9. Niveaux de repli et sensibilité du seuil client\n")
    lines.append(_md_table(tables["fallback"], max_rows=10))
    lines.append(_md_table(tables["threshold"], max_rows=10))
    lines.append(
        "Le seuil par défaut est **provisoire** : la table de sensibilité sert à "
        "documenter le compromis volume/coverage, pas à sélectionner le meilleur score "
        "sur le test.\n"
    )

    lines.append("## 10. Contrôles d'acceptation T4\n")
    lines.append(_md_table(tables["validation"], max_rows=20))

    lines.append("## 11. Limites et questions ouvertes\n")
    for limitation in report["limitations"]:
        lines.append(f"- {limitation}")
    lines.append("")
    for question in report["open_questions"]:
        lines.append(f"- {question}")
    lines.append("")
    lines.append(
        "> **Rappel** : T4 ne sélectionne aucun modèle final, ne produit aucune "
        "prédiction Forecast et ne déclare pas les données prêtes. Le protocole "
        "temporel doit être gelé en T5."
    )
    lines.append("")
    return "\n".join(lines)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="T4 — EDA et baselines de délai de règlement")
    parser.add_argument(
        "--workbook",
        type=Path,
        default=None,
        help="Relecture du classeur source (sinon copie T1 CSV).",
    )
    parser.add_argument(
        "--input-csv",
        type=Path,
        default=None,
        help="Chemin vers la copie T1 CSV (défaut: config T4).",
    )
    parser.add_argument("--cutoff", type=str, default=None, help="Clôture finale YYYY-MM.")
    parser.add_argument("--train-end", type=str, default=None, help="Fin d'entraînement YYYY-MM.")
    parser.add_argument("--outdir", type=Path, default=None, help="Répertoire des rapports.")
    parser.add_argument("--t4-dir", type=Path, default=None, help="Répertoire des tables T4.")
    parser.add_argument("--figures-dir", type=Path, default=None, help="Répertoire des figures.")
    parser.add_argument("--min-client-history", type=int, default=None)
    parser.add_argument("--min-category-history", type=int, default=None)
    parser.add_argument("--min-group-observed", type=int, default=None)
    parser.add_argument(
        "--log-level",
        type=str,
        default=None,
        choices=["DEBUG", "INFO", "WARNING", "ERROR"],
        help="Niveau de journalisation.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    overrides: dict[str, Any] = {}
    if args.input_csv is not None:
        overrides["t1_csv_path"] = args.input_csv
    if args.cutoff is not None:
        overrides["cutoff"] = args.cutoff
    if args.train_end is not None:
        overrides["train_end"] = args.train_end
    if args.outdir is not None:
        overrides["reports_dir"] = args.outdir
    if args.t4_dir is not None:
        overrides["t4_dir"] = args.t4_dir
    if args.figures_dir is not None:
        overrides["figures_dir"] = args.figures_dir
    if args.min_client_history is not None:
        overrides["min_client_history"] = args.min_client_history
    if args.min_category_history is not None:
        overrides["min_category_history"] = args.min_category_history
    if args.min_group_observed is not None:
        overrides["min_group_observed"] = args.min_group_observed
    if args.log_level is not None:
        overrides["log_level"] = args.log_level
    try:
        config = T4Config(**overrides)
    except ConfigError as exc:
        print(f"Erreur de configuration: {exc}", file=sys.stderr)
        return 2

    report = run_t4(config, workbook=args.workbook, write_outputs=True)
    failures = report["validation_failures"]
    print("\n--- RÉSUMÉ T4 ---")
    print(f"Origine train : {report['train_end']} -> {report['train_end_date']}")
    print(f"Clôture finale : {report['cutoff']} -> {report['cutoff_date']}")
    print(f"Test scoré : {report['n_test_scored']} (observés : {report['n_test_observed']})")
    print(f"Support minimum indicatif atteint : {report['support_minimum_met']}")
    print(f"Contrôles en échec : {len(failures)}")
    for failure in failures:
        print(f"  ! {failure['check']} | {failure['detail']}")
    print(f"Fichiers générés : {len(report['outputs']) + 2}")
    for output in report["outputs"]:
        print(f"  - {output['file']}")
    print(f"  - {config.reports_dir / REPORT_MD}")
    print(f"  - {config.reports_dir / REPORT_JSON}")
    print("Aucun modèle de survie ni sélection finale. Les données ne sont PAS déclarées prêtes.")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
