"""T3 — Cibles de survie : durée, censure, revues et exclusions motivées.

Références :
- Spécification, §3.1 (construction de la cible historique, tableau des
  formules durée/événement), §6.1 (états de qualité), §6.2 (exclusions
  avoirs), étape T3 « Cibles de survie » ;
- BR-05 (contradiction statut/règlement), BR-06 (erreur de saisie),
  BR-07 (retards légitimes, pas de plafond 365 jours), BR-08 (censure),
  BR-09 (Date paid est une cible), BR-03 (aucun Forecast dans
  l'apprentissage).

Règles :
- une facture réglée au plus tard à la clôture : ``event = 1``,
  ``duration_days = (Date paid - Invoice date).days`` ;
- une facture ouverte à la clôture (ou payée après) : censure à droite,
  ``event = 0``, ``duration_days = (cutoff - Invoice date).days`` ;
- ``Invoice date`` postérieure à la clôture : aucune cible à cette origine ;
- aucune correction silencieuse des contradictions (BR-06) : statut
  ``REVIEW`` ou ``EXCLUDED_LABEL`` avec motif ;
- les délais longs ne sont jamais plafonnés (BR-07) ;
- aucune ligne Forecast n'entre dans les cibles (BR-03).
"""

from __future__ import annotations

import calendar
import hashlib
import logging
from datetime import datetime
from typing import Iterable

import pandas as pd

from .config import (
    TARGET_STATE_CANDIDATE,
    TARGET_STATE_CENSORED,
    TARGET_STATE_EXCLUDED_LABEL,
    TARGET_STATE_OUT_OF_SCOPE,
    TARGET_STATE_REVIEW,
)
from .grain import (
    QUALITY_MISSING_IDENTITY,
    QUALITY_OK,
    build_canonical_invoices,
)
from .normalize import normalize_payment_status

logger = logging.getLogger(__name__)

PAYMENT_STATUS_COLUMN = "Payment status"
TARGET_ID_COLUMN = "target_id"
CANONICAL_INVOICE_ID = "canonical_invoice_id"


def _require_columns(frame: pd.DataFrame, columns: Iterable[str], context: str) -> None:
    missing = [c for c in columns if c not in frame.columns]
    if missing:
        raise ValueError(f"{context}: colonnes absentes {sorted(missing)}")


def resolve_cutoff_date(cutoff: str) -> pd.Timestamp:
    """Convertit une clôture ``YYYY-MM`` en dernier jour du mois (inclus).

    Paramètre métier explicite (Spécification §2.3) : jamais déduit
    silencieusement d'une date de fichier.
    """
    text = str(cutoff).strip()
    try:
        year_s, month_s = text.split("-", 1)
        year, month = int(year_s), int(month_s)
    except ValueError as exc:
        raise ValueError(f"cutoff invalide (attendu YYYY-MM): {cutoff!r}") from exc
    if not 1 <= month <= 12:
        raise ValueError(f"mois de cutoff hors borne 01-12: {cutoff!r}")
    last_day = calendar.monthrange(year, month)[1]
    return pd.Timestamp(datetime(year, month, last_day))


def attach_invoice_payment_status(
    canonical: pd.DataFrame,
    raw_historical: pd.DataFrame,
    status_column: str = PAYMENT_STATUS_COLUMN,
) -> pd.DataFrame:
    """Ajoute le statut de paiement normalisé au niveau facture canonique.

    Le statut est constant au sein d'un groupe ``Source + Invoice ID``
    (contrôlé sur données réelles) ; la première valeur non manquante est
    retenue. Les valeurs inconnues restent ``<NA>`` (jamais ``False``).
    """
    _require_columns(
        canonical, [CANONICAL_INVOICE_ID, "Source", "Invoice ID"], "attach_invoice_payment_status"
    )
    _require_columns(
        raw_historical, ["Source", "Invoice ID", status_column], "attach_invoice_payment_status"
    )
    status_norm, status_quality = normalize_payment_status(raw_historical[status_column])
    working = raw_historical[["Source", "Invoice ID"]].copy()
    working["_status_norm"] = status_norm
    working["_status_quality"] = status_quality
    working["_status_raw"] = raw_historical[status_column].astype("string")

    grouped = working.groupby(["Source", "Invoice ID"], dropna=False, observed=True)
    invoice_status = grouped.agg(
        payment_status_norm=("_status_norm", "first"),
        payment_status_quality=("_status_quality", "first"),
        payment_status_raw=("_status_raw", "first"),
        n_status_distinct=("_status_norm", "nunique"),
    ).reset_index()

    merged = canonical.merge(invoice_status, on=["Source", "Invoice ID"], how="left", validate="1:1")
    if len(merged) != len(canonical):
        raise RuntimeError("attach_invoice_payment_status: fusion non 1:1")
    return merged


def build_survival_targets(
    invoices: pd.DataFrame,
    cutoff_date: pd.Timestamp,
    *,
    canonical_quality_column: str = "canonical_quality",
) -> pd.DataFrame:
    """Construit les cibles durée/événement à une clôture donnée.

    ``invoices`` doit contenir au minimum : ``Source``, ``Invoice ID``,
    ``canonical_quality``, ``canonical_Invoice date``, ``canonical_Date paid``,
    ``payment_status_norm``.

    Colonnes ajoutées : ``target_id``, ``cutoff_date``, ``invoice_date``,
    ``date_paid``, ``target_state``, ``event``, ``duration_days``,
    ``target_reason``.

    Priorité des règles (Spécification §3.1 et §6) :
    1. qualité canonique non ``OK`` -> ``REVIEW`` (BR-05/06) ;
    2. ``Invoice date`` absente -> ``REVIEW`` ;
    3. ``Invoice date`` > clôture -> ``OUT_OF_SCOPE`` (pas de cible à
       cette origine) ;
    4. statut de paiement inconnu -> ``REVIEW`` ;
    5. payé : date absente -> ``REVIEW`` ; date < facture ->
       ``EXCLUDED_LABEL`` (BR-06) ; date <= clôture -> ``CANDIDATE``
       (``event=1``) ; date > clôture -> ``CENSORED`` (BR-08, TST-04) ;
    6. non payé : date renseignée -> ``REVIEW`` ; sinon -> ``CENSORED``.
    """
    _require_columns(
        invoices,
        [
            CANONICAL_INVOICE_ID,
            "Source",
            "Invoice ID",
            canonical_quality_column,
            "canonical_Invoice date",
            "canonical_Date paid",
            "payment_status_norm",
        ],
        "build_survival_targets",
    )
    cutoff = pd.Timestamp(cutoff_date)
    if cutoff.tz is not None:
        cutoff = cutoff.tz_localize(None)

    work = invoices.copy()
    invoice_date = pd.to_datetime(work["canonical_Invoice date"], errors="coerce")
    date_paid = pd.to_datetime(work["canonical_Date paid"], errors="coerce")
    quality = work[canonical_quality_column].astype("string")
    is_paid = work["payment_status_norm"]

    rows: list[dict[str, object]] = []
    for position, (_, record) in enumerate(work.iterrows()):
        inv_date = invoice_date.iloc[position]
        paid_date = date_paid.iloc[position]
        paid_flag = is_paid.iloc[position]
        qual = quality.iloc[position]

        state: str
        event: float | None
        duration: float | None
        reason: str

        if qual != QUALITY_OK:
            state = TARGET_STATE_REVIEW
            event = None
            duration = None
            reason = f"CANONICAL_QUALITY:{qual if pd.notna(qual) else QUALITY_MISSING_IDENTITY}"
        elif pd.isna(inv_date):
            state = TARGET_STATE_REVIEW
            event = None
            duration = None
            reason = "INVOICE_DATE_MISSING"
        elif inv_date > cutoff:
            state = TARGET_STATE_OUT_OF_SCOPE
            event = None
            duration = None
            reason = "INVOICE_DATE_AFTER_CUTOFF"
        elif pd.isna(paid_flag):
            state = TARGET_STATE_REVIEW
            event = None
            duration = None
            reason = "PAYMENT_STATUS_UNKNOWN"
        elif bool(paid_flag):
            if pd.isna(paid_date):
                state = TARGET_STATE_REVIEW
                event = None
                duration = None
                reason = "PAID_WITHOUT_DATE"
            elif paid_date < inv_date:
                state = TARGET_STATE_EXCLUDED_LABEL
                event = None
                duration = None
                reason = "PAYMENT_BEFORE_INVOICE_DATE"
            elif paid_date <= cutoff:
                state = TARGET_STATE_CANDIDATE
                event = 1
                duration = int((paid_date - inv_date).days)
                reason = "PAID_ON_OR_BEFORE_CUTOFF"
            else:
                state = TARGET_STATE_CENSORED
                event = 0
                duration = int((cutoff - inv_date).days)
                reason = "PAID_AFTER_CUTOFF_RECENSORED"
        else:
            # Non payé (False).
            if pd.notna(paid_date):
                state = TARGET_STATE_REVIEW
                event = None
                duration = None
                reason = "UNPAID_WITH_DATE_PAID"
            else:
                state = TARGET_STATE_CENSORED
                event = 0
                duration = int((cutoff - inv_date).days)
                reason = "OPEN_AT_CUTOFF"

        canonical_id = str(record[CANONICAL_INVOICE_ID])
        rows.append(
            {
                TARGET_ID_COLUMN: hashlib.sha256(
                    f"{canonical_id}|{cutoff.date().isoformat()}".encode("utf-8")
                ).hexdigest()[:16],
                CANONICAL_INVOICE_ID: canonical_id,
                "Source": record["Source"],
                "Invoice ID": record["Invoice ID"],
                "cutoff_date": cutoff,
                "invoice_date": inv_date,
                "date_paid": paid_date,
                "payment_status_norm": paid_flag,
                "canonical_quality": qual,
                "target_state": state,
                "event": None if event is None else float(event),
                "duration_days": None if duration is None else float(duration),
                "target_reason": reason,
            }
        )

    targets = pd.DataFrame(rows)
    logger.info(
        "Cibles à clôture %s: %d lignes (candidate=%d, censored=%d, review=%d, "
        "excluded=%d, out_of_scope=%d)",
        cutoff.date().isoformat(),
        len(targets),
        int((targets["target_state"] == TARGET_STATE_CANDIDATE).sum()) if not targets.empty else 0,
        int((targets["target_state"] == TARGET_STATE_CENSORED).sum()) if not targets.empty else 0,
        int((targets["target_state"] == TARGET_STATE_REVIEW).sum()) if not targets.empty else 0,
        int((targets["target_state"] == TARGET_STATE_EXCLUDED_LABEL).sum())
        if not targets.empty
        else 0,
        int((targets["target_state"] == TARGET_STATE_OUT_OF_SCOPE).sum())
        if not targets.empty
        else 0,
    )
    return targets


def build_targets_from_historical(
    frame: pd.DataFrame,
    cutoff: str,
    *,
    sources: Iterable[str] = ("Legacy", "Pennylane"),
    transtype: str = "Invoice",
) -> pd.DataFrame:
    """Pipeline T3 complet depuis le frame source T1 : canonique + cibles.

    Reconstruit la table canonique (grain T2) puis attache le statut et
    construit les cibles à la clôture. Aucune ligne source n'est modifiée.
    """
    cutoff_date = resolve_cutoff_date(cutoff)
    canonical = build_canonical_invoices(frame, sources=sources, transtype=transtype)
    with_status = attach_invoice_payment_status(canonical, frame)
    return build_survival_targets(with_status, cutoff_date)


def survival_target_summary(targets: pd.DataFrame, cutoff: str) -> pd.DataFrame:
    """Synthèse des cibles pour le rapport T3."""
    rows: list[dict[str, object]] = [
        {"metric": "cutoff", "value": str(cutoff)},
        {"metric": "n_target_rows", "value": int(len(targets))},
    ]
    if targets.empty:
        return pd.DataFrame(rows)

    for state in sorted(targets["target_state"].astype(str).unique()):
        rows.append({"metric": f"n_state_{state}", "value": int((targets["target_state"] == state).sum())})

    candidates = targets[targets["target_state"] == TARGET_STATE_CANDIDATE]
    censored = targets[targets["target_state"] == TARGET_STATE_CENSORED]
    rows.extend(
        [
            {
                "metric": "n_event_observed",
                "value": int((candidates["event"] == 1).sum()) if not candidates.empty else 0,
            },
            {
                "metric": "n_event_censored",
                "value": int((censored["event"] == 0).sum()) if not censored.empty else 0,
            },
        ]
    )
    if not candidates.empty and candidates["duration_days"].notna().any():
        durations = candidates["duration_days"].dropna()
        rows.extend(
            [
                {"metric": "candidate_duration_min_days", "value": float(durations.min())},
                {"metric": "candidate_duration_median_days", "value": float(durations.median())},
                {"metric": "candidate_duration_max_days", "value": float(durations.max())},
            ]
        )
    if not censored.empty and censored["duration_days"].notna().any():
        follow = censored["duration_days"].dropna()
        rows.extend(
            [
                {"metric": "censored_followup_min_days", "value": float(follow.min())},
                {"metric": "censored_followup_median_days", "value": float(follow.median())},
                {"metric": "censored_followup_max_days", "value": float(follow.max())},
            ]
        )
    if "target_reason" in targets.columns:
        for reason, count in targets["target_reason"].value_counts().items():
            rows.append({"metric": f"reason_{reason}", "value": int(count)})
    return pd.DataFrame(rows)


def exclusion_breakdown(targets: pd.DataFrame) -> pd.DataFrame:
    """Nombre et proportion par motif d'exclusion / de revue (BR, §6.2.5)."""
    if targets.empty:
        return pd.DataFrame(columns=["target_state", "target_reason", "n", "proportion"])
    total = float(len(targets))
    breakdown = (
        targets.groupby(["target_state", "target_reason"], dropna=False, observed=True)
        .size()
        .reset_index(name="n")
        .sort_values(["target_state", "n"], ascending=[True, False], kind="mergesort")
        .reset_index(drop=True)
    )
    breakdown["proportion"] = breakdown["n"] / total
    return breakdown


def censoring_sensitivity(
    frame: pd.DataFrame,
    cutoffs: Iterable[str],
    *,
    sources: Iterable[str] = ("Legacy", "Pennylane"),
    transtype: str = "Invoice",
) -> pd.DataFrame:
    """Contrôle de sensibilité des règles de censure sur plusieurs clôtures.

    Recalcule les cibles à chaque clôture et rapporte les effectifs par état.
    Sert de preuve que les règles de censure sont testées (critère T3).
    """
    rows: list[dict[str, object]] = []
    for cutoff in cutoffs:
        targets = build_targets_from_historical(
            frame, cutoff, sources=sources, transtype=transtype
        )
        row: dict[str, object] = {"cutoff": str(cutoff), "n_target_rows": int(len(targets))}
        for state in (
            TARGET_STATE_CANDIDATE,
            TARGET_STATE_CENSORED,
            TARGET_STATE_REVIEW,
            TARGET_STATE_EXCLUDED_LABEL,
            TARGET_STATE_OUT_OF_SCOPE,
        ):
            row[f"n_{state}"] = int((targets["target_state"] == state).sum())
        rows.append(row)
    return pd.DataFrame(rows)


def validate_survival_targets(targets: pd.DataFrame, cutoff_date: pd.Timestamp) -> list[str]:
    """Contrôles d'acceptation T3 (critères du livrable et TST-04).

    Retourne la liste des violations (vide si les cibles sont valides).
    """
    errors: list[str] = []
    if targets.empty:
        return ["aucune cible construite"]

    cutoff = pd.Timestamp(cutoff_date)
    if "Source" in targets.columns:
        forecast_rows = targets["Source"].astype(str).str.casefold().eq("forecast")
        if bool(forecast_rows.any()):
            errors.append(f"BR-03: {int(forecast_rows.sum())} lignes Forecast dans les cibles")

    candidates = targets[targets["target_state"] == TARGET_STATE_CANDIDATE]
    censored = targets[targets["target_state"] == TARGET_STATE_CENSORED]

    if not candidates.empty:
        bad_event = candidates["event"].fillna(-1).ne(1)
        if bool(bad_event.any()):
            errors.append(f"CANDIDATE sans event=1: {int(bad_event.sum())}")
        neg_duration = candidates["duration_days"].dropna().lt(0)
        if bool(neg_duration.any()):
            errors.append(f"BR-07/durée: CANDIDATE avec durée négative: {int(neg_duration.sum())}")
        if "date_paid" in candidates.columns:
            paid_after = candidates["date_paid"].dropna().gt(cutoff)
            if bool(paid_after.any()):
                errors.append(
                    f"TST-04: paiement post-clôture dans les labels CANDIDATE: "
                    f"{int(paid_after.sum())}"
                )

    if not censored.empty:
        bad_event = censored["event"].fillna(-1).ne(0)
        if bool(bad_event.any()):
            errors.append(f"CENSORED sans event=0: {int(bad_event.sum())}")
        neg = censored["duration_days"].dropna().lt(0)
        if bool(neg.any()):
            errors.append(f"CENSORED avec durée de suivi négative: {int(neg.sum())}")

    if "invoice_date" in targets.columns:
        after = targets["invoice_date"].dropna().gt(cutoff)
        labelled_after = targets.loc[after, "target_state"].isin(
            [TARGET_STATE_CANDIDATE, TARGET_STATE_CENSORED]
        )
        if bool(labelled_after.any()):
            errors.append(
                f"cible construite sur facture postérieure à la clôture: "
                f"{int(labelled_after.sum())}"
            )
    return errors
