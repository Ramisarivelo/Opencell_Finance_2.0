"""T5 — Validation temporelle : protocole gelé, partitions et contrôles.

Références :
- Spécification étape T5 — « partitions et protocole gelés avec empreinte » ;
- Guide §L1 — séparation temporelle, données connues à chaque origine, test
  final intact ;
- TST-13 — une facture/événement ne se retrouve pas dans plusieurs partitions
  et aucune censure future n'est révélée au train.

Le module ne sélectionne aucun modèle et ne calcule aucune performance. Il
produit :
- les spécifications des plis (sélection, calibration, test final) ;
- une affectation temporelle par facture canonique ;
- les cibles recalculées à la clôture de chaque partition ;
- les contrôles de séparation, de censure et de support ;
- les empreintes du protocole et des partitions.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Any, Iterable

import pandas as pd

from opencell_payment.config import (
    DEFAULT_T5_CONFIG,
    HISTORICAL_SOURCES,
    TARGET_STATE_CANDIDATE,
    TARGET_STATE_CENSORED,
    T5Config,
    ConfigError,
)
from opencell_payment.targets import build_survival_targets

BLOCK_SELECTION = "selection"
BLOCK_CALIBRATION = "calibration"
BLOCK_TEST = "test"
BLOCK_OUT_OF_PROTOCOL = "out_of_protocol"

ROLE_TRAIN = "train"
ROLE_VALIDATION = "validation"
ROLE_CALIBRATION = "calibration"
ROLE_TEST = "test"

ELIGIBLE_STATES: frozenset[str] = frozenset(
    {TARGET_STATE_CANDIDATE, TARGET_STATE_CENSORED}
)

ASSIGNMENT_COLUMNS: tuple[str, ...] = (
    "partition_id",
    "block",
    "fold_id",
    "role",
    "start_date",
    "end_date",
    "cutoff_date",
    "target_id",
    "canonical_invoice_id",
    "Source",
    "Invoice ID",
    "invoice_date",
    "date_paid",
    "target_state",
    "event",
    "duration_days",
    "target_reason",
    "model_eligible",
    "client_id",
    "revenue_category",
    "payment_terms",
)

MEMBERSHIP_COLUMNS: tuple[str, ...] = (
    "block",
    "start_date",
    "end_date",
    "cutoff_date",
    "canonical_invoice_id",
    "Source",
    "Invoice ID",
    "invoice_date",
    "date_paid",
    "target_state",
    "event",
    "duration_days",
    "target_reason",
    "model_eligible",
    "client_id",
    "revenue_category",
    "payment_terms",
)

SUPPORT_COLUMNS: tuple[str, ...] = (
    "block",
    "fold_id",
    "role",
    "start_date",
    "end_date",
    "cutoff_date",
    "n_invoices",
    "n_candidate",
    "n_censored",
    "n_review",
    "n_excluded_label",
    "n_out_of_scope",
    "n_model_eligible",
    "n_clients",
    "n_clients_observed",
    "observed_ratio",
    "median_duration_days",
    "max_duration_days",
)

CHECK_COLUMNS: tuple[str, ...] = (
    "check_id",
    "status",
    "detail",
    "expected",
    "observed",
)

VALIDATION_COLUMNS: tuple[str, ...] = (
    "dimension",
    "value",
    "n",
    "proportion",
)


@dataclass(frozen=True)
class PartitionSpec:
    """Spécification d'une partition temporelle."""

    block: str
    fold_id: str
    role: str
    start: pd.Timestamp
    end: pd.Timestamp
    cutoff: pd.Timestamp
    pair_id: str

    @property
    def partition_id(self) -> str:
        return f"{self.block}|{self.fold_id}|{self.role}"


@dataclass(frozen=True)
class TemporalProtocol:
    """Protocole temporel gelé, indépendant des données."""

    protocol_id: str = DEFAULT_T5_CONFIG.protocol_id
    selection_start: str = DEFAULT_T5_CONFIG.selection_start
    selection_end: str = DEFAULT_T5_CONFIG.selection_end
    calibration_start: str = DEFAULT_T5_CONFIG.calibration_start
    calibration_end: str = DEFAULT_T5_CONFIG.calibration_end
    test_start: str = DEFAULT_T5_CONFIG.test_start
    test_end: str = DEFAULT_T5_CONFIG.test_end
    selection_folds: tuple[tuple[str, str, str, str], ...] = (
        DEFAULT_T5_CONFIG.selection_folds
    )
    min_train_observed: int = DEFAULT_T5_CONFIG.min_train_observed
    min_eval_observed: int = DEFAULT_T5_CONFIG.min_eval_observed
    min_eval_clients: int = DEFAULT_T5_CONFIG.min_eval_clients

    def __post_init__(self) -> None:
        parsed = {
            "selection_start": pd.Timestamp(self.selection_start),
            "selection_end": pd.Timestamp(self.selection_end),
            "calibration_start": pd.Timestamp(self.calibration_start),
            "calibration_end": pd.Timestamp(self.calibration_end),
            "test_start": pd.Timestamp(self.test_start),
            "test_end": pd.Timestamp(self.test_end),
        }
        if parsed["selection_start"] > parsed["selection_end"]:
            raise ConfigError("selection_start doit précéder selection_end")
        if parsed["selection_end"] >= parsed["calibration_start"]:
            raise ConfigError("les blocs sélection et calibration doivent être disjoints")
        if parsed["calibration_end"] >= parsed["test_start"]:
            raise ConfigError("les blocs calibration et test doivent être disjoints")
        if not self.selection_folds:
            raise ConfigError("selection_folds est vide")
        fold_ids = [fold[0] for fold in self.selection_folds]
        if len(set(fold_ids)) != len(fold_ids):
            raise ConfigError("fold_id en double")
        previous_train_end: pd.Timestamp | None = None
        for fold_id, train_end, validation_start, validation_end in self.selection_folds:
            train_end_ts = pd.Timestamp(train_end)
            validation_start_ts = pd.Timestamp(validation_start)
            validation_end_ts = pd.Timestamp(validation_end)
            if not (
                parsed["selection_start"]
                <= train_end_ts
                < validation_start_ts
                <= validation_end_ts
                <= parsed["selection_end"]
            ):
                raise ConfigError(f"bornes temporelles invalides pour le pli {fold_id}")
            if previous_train_end is not None and train_end_ts <= previous_train_end:
                raise ConfigError("les train_end des plis doivent être strictement croissants")
            previous_train_end = train_end_ts
        if self.min_train_observed < 1 or self.min_eval_observed < 1:
            raise ConfigError("seuils de support invalides")
        if self.min_eval_clients < 1:
            raise ConfigError("min_eval_clients invalide")

    def _ts(self, value: str) -> pd.Timestamp:
        return pd.Timestamp(value)

    def specs(self) -> tuple[PartitionSpec, ...]:
        selection_start = self._ts(self.selection_start)
        selection_end = self._ts(self.selection_end)
        calibration_start = self._ts(self.calibration_start)
        calibration_end = self._ts(self.calibration_end)
        test_start = self._ts(self.test_start)
        test_end = self._ts(self.test_end)

        specs: list[PartitionSpec] = []
        for fold_id, train_end, validation_start, validation_end in self.selection_folds:
            train_end_ts = self._ts(train_end)
            validation_start_ts = self._ts(validation_start)
            validation_end_ts = self._ts(validation_end)
            pair_id = f"{BLOCK_SELECTION}|{fold_id}"
            specs.append(
                PartitionSpec(
                    block=BLOCK_SELECTION,
                    fold_id=fold_id,
                    role=ROLE_TRAIN,
                    start=selection_start,
                    end=train_end_ts,
                    cutoff=train_end_ts,
                    pair_id=pair_id,
                )
            )
            specs.append(
                PartitionSpec(
                    block=BLOCK_SELECTION,
                    fold_id=fold_id,
                    role=ROLE_VALIDATION,
                    start=validation_start_ts,
                    end=validation_end_ts,
                    cutoff=validation_end_ts,
                    pair_id=pair_id,
                )
            )

        specs.append(
            PartitionSpec(
                block=BLOCK_CALIBRATION,
                fold_id="CAL",
                role=ROLE_TRAIN,
                start=selection_start,
                end=selection_end,
                cutoff=selection_end,
                pair_id=BLOCK_CALIBRATION,
            )
        )
        specs.append(
            PartitionSpec(
                block=BLOCK_CALIBRATION,
                fold_id="CAL",
                role=ROLE_CALIBRATION,
                start=calibration_start,
                end=calibration_end,
                cutoff=calibration_end,
                pair_id=BLOCK_CALIBRATION,
            )
        )

        specs.append(
            PartitionSpec(
                block=BLOCK_TEST,
                fold_id="TEST",
                role=ROLE_TRAIN,
                start=selection_start,
                end=calibration_end,
                cutoff=calibration_end,
                pair_id=BLOCK_TEST,
            )
        )
        specs.append(
            PartitionSpec(
                block=BLOCK_TEST,
                fold_id="TEST",
                role=ROLE_TEST,
                start=test_start,
                end=test_end,
                cutoff=test_end,
                pair_id=BLOCK_TEST,
            )
        )
        return tuple(specs)

    def main_blocks(self) -> tuple[tuple[str, pd.Timestamp, pd.Timestamp, pd.Timestamp], ...]:
        return (
            (
                BLOCK_SELECTION,
                self._ts(self.selection_start),
                self._ts(self.selection_end),
                self._ts(self.selection_end),
            ),
            (
                BLOCK_CALIBRATION,
                self._ts(self.calibration_start),
                self._ts(self.calibration_end),
                self._ts(self.calibration_end),
            ),
            (
                BLOCK_TEST,
                self._ts(self.test_start),
                self._ts(self.test_end),
                self._ts(self.test_end),
            ),
        )

    def payload(self) -> dict[str, Any]:
        return {
            "protocol_id": self.protocol_id,
            "assignment_column": "canonical_Invoice date",
            "label_policy": "recompute_targets_at_each_partition_cutoff",
            "test_policy": "final_test_block_never_used_for_selection_or_calibration",
            "reuse_policy": "no_invoice_reused_across_selection_calibration_test",
            "blocks": {
                "selection": {
                    "start": self.selection_start,
                    "end": self.selection_end,
                    "folds": [
                        {
                            "fold_id": fold_id,
                            "train_end": train_end,
                            "validation_start": validation_start,
                            "validation_end": validation_end,
                        }
                        for fold_id, train_end, validation_start, validation_end in self.selection_folds
                    ],
                },
                "calibration": {
                    "start": self.calibration_start,
                    "end": self.calibration_end,
                    "train_end": self.selection_end,
                },
                "test": {
                    "start": self.test_start,
                    "end": self.test_end,
                    "train_end": self.calibration_end,
                },
            },
            "min_support": {
                "train_observed": self.min_train_observed,
                "eval_observed": self.min_eval_observed,
                "eval_clients": self.min_eval_clients,
            },
        }

    def fingerprint(self) -> str:
        return _hash_json(self.payload())


def _hash_json(payload: dict[str, Any]) -> str:
    encoded = json.dumps(
        payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _hash_lines(lines: Iterable[str]) -> str:
    digest = hashlib.sha256()
    for line in sorted(lines):
        digest.update(line.encode("utf-8"))
        digest.update(b"\n")
    return digest.hexdigest()


def _require_columns(frame: pd.DataFrame, columns: Iterable[str], context: str) -> None:
    missing = [column for column in columns if column not in frame.columns]
    if missing:
        raise ValueError(f"{context}: colonnes absentes {sorted(missing)}")


def _prepare_canonical(canonical: pd.DataFrame, context: str) -> pd.DataFrame:
    _require_columns(
        canonical,
        [
            "canonical_invoice_id",
            "Source",
            "Invoice ID",
            "canonical_quality",
            "canonical_Invoice date",
            "canonical_Date paid",
            "payment_status_norm",
        ],
        context,
    )
    work = canonical.copy()
    work["canonical_invoice_id"] = work["canonical_invoice_id"].astype("string")
    work["invoice_date"] = pd.to_datetime(
        work["canonical_Invoice date"], errors="coerce"
    )
    work["date_paid"] = pd.to_datetime(work["canonical_Date paid"], errors="coerce")
    status = work["payment_status_norm"]
    if not pd.api.types.is_bool_dtype(status):
        mapping = {
            "true": True,
            "false": False,
            "paid": True,
            "unpaid": False,
        }
        status = (
            status.astype("string")
            .str.strip()
            .str.casefold()
            .map(mapping)
            .astype("boolean")
        )
    work["payment_status_norm"] = status
    return work


def _labels_at_cutoff(
    canonical: pd.DataFrame,
    cutoff: pd.Timestamp,
) -> pd.DataFrame:
    labels = build_survival_targets(canonical, cutoff)
    labels = labels.copy()
    labels["canonical_invoice_id"] = labels["canonical_invoice_id"].astype("string")
    return labels


def _attach_descriptors(
    frame: pd.DataFrame,
    descriptors: pd.DataFrame | None,
) -> pd.DataFrame:
    if descriptors is None or descriptors.empty:
        result = frame.copy()
        result["client_id"] = pd.NA
        result["revenue_category"] = pd.NA
        result["payment_terms"] = pd.NA
        return result
    wanted = [
        "Source",
        "Invoice ID",
        "client_id",
        "revenue_category",
        "payment_terms",
    ]
    available = [column for column in wanted if column in descriptors.columns]
    merged = frame.merge(
        descriptors[available],
        on=["Source", "Invoice ID"],
        how="left",
        validate="m:1",
        sort=False,
    )
    for column in ("client_id", "revenue_category", "payment_terms"):
        if column not in merged.columns:
            merged[column] = pd.NA
    return merged


def build_partition_assignments(
    canonical: pd.DataFrame,
    protocol: TemporalProtocol,
    descriptors: pd.DataFrame | None = None,
) -> pd.DataFrame:
    """Construit une ligne par facture et par partition, avec cible as-of."""
    work = _prepare_canonical(canonical, "build_partition_assignments")

    cutoffs = sorted({spec.cutoff for spec in protocol.specs()})
    labels_by_cutoff = {
        cutoff: _labels_at_cutoff(work, cutoff) for cutoff in cutoffs
    }

    records: list[pd.DataFrame] = []
    for spec in protocol.specs():
        labels = labels_by_cutoff[spec.cutoff]
        subset = labels.loc[
            labels["invoice_date"].ge(spec.start)
            & labels["invoice_date"].le(spec.end)
        ].copy()
        subset["partition_id"] = spec.partition_id
        subset["block"] = spec.block
        subset["fold_id"] = spec.fold_id
        subset["role"] = spec.role
        subset["start_date"] = spec.start
        subset["end_date"] = spec.end
        subset["model_eligible"] = subset["target_state"].isin(ELIGIBLE_STATES)
        subset["Source"] = subset["Source"].astype("string")
        subset["Invoice ID"] = subset["Invoice ID"].astype("string")
        records.append(subset)

    assignments = pd.concat(records, ignore_index=True)
    assignments = _attach_descriptors(assignments, descriptors)
    for column in ASSIGNMENT_COLUMNS:
        if column not in assignments.columns:
            assignments[column] = pd.NA
    assignments = assignments.loc[:, list(ASSIGNMENT_COLUMNS)]
    return assignments.sort_values(
        ["block", "fold_id", "role", "invoice_date", "canonical_invoice_id"],
        kind="mergesort",
    ).reset_index(drop=True)


def build_main_membership(
    canonical: pd.DataFrame,
    protocol: TemporalProtocol,
    descriptors: pd.DataFrame | None = None,
) -> pd.DataFrame:
    """Affecte chaque facture à un seul bloc principal, sans recouvrement."""
    work = _prepare_canonical(canonical, "build_main_membership")

    blocks = protocol.main_blocks()
    block_assignment = pd.Series(BLOCK_OUT_OF_PROTOCOL, index=work.index, dtype="object")
    cutoff_assignment = pd.Series(pd.NaT, index=work.index, dtype="datetime64[ns]")
    start_assignment = pd.Series(pd.NaT, index=work.index, dtype="datetime64[ns]")
    end_assignment = pd.Series(pd.NaT, index=work.index, dtype="datetime64[ns]")

    for block, start, end, cutoff in reversed(blocks):
        mask = work["invoice_date"].ge(start) & work["invoice_date"].le(end)
        block_assignment.loc[mask] = block
        cutoff_assignment.loc[mask] = cutoff
        start_assignment.loc[mask] = start
        end_assignment.loc[mask] = end

    work["block"] = block_assignment
    work["start_date"] = start_assignment
    work["end_date"] = end_assignment
    work["cutoff_date"] = cutoff_assignment

    labeled: list[pd.DataFrame] = []
    for cutoff in sorted({cutoff for _, _, _, cutoff in blocks}):
        labels = _labels_at_cutoff(work, cutoff)
        mask = work["cutoff_date"].eq(cutoff)
        subset = labels.loc[mask].copy()
        subset["block"] = work.loc[mask, "block"].to_numpy()
        subset["start_date"] = work.loc[mask, "start_date"].to_numpy()
        subset["end_date"] = work.loc[mask, "end_date"].to_numpy()
        subset["cutoff_date"] = cutoff
        subset["model_eligible"] = subset["target_state"].isin(ELIGIBLE_STATES)
        subset["Source"] = subset["Source"].astype("string")
        subset["Invoice ID"] = subset["Invoice ID"].astype("string")
        labeled.append(subset)

    membership = pd.concat(labeled, ignore_index=True)
    membership = _attach_descriptors(membership, descriptors)
    for column in MEMBERSHIP_COLUMNS:
        if column not in membership.columns:
            membership[column] = pd.NA
    membership = membership.loc[:, list(MEMBERSHIP_COLUMNS)]
    return membership.sort_values(
        ["block", "invoice_date", "canonical_invoice_id"],
        kind="mergesort",
    ).reset_index(drop=True)


def _support_row(group: pd.DataFrame, spec: PartitionSpec | None = None) -> dict[str, Any]:
    if group.empty:
        return {
            "block": spec.block if spec else BLOCK_OUT_OF_PROTOCOL,
            "fold_id": spec.fold_id if spec else "",
            "role": spec.role if spec else "",
            "start_date": spec.start if spec else pd.NaT,
            "end_date": spec.end if spec else pd.NaT,
            "cutoff_date": spec.cutoff if spec else pd.NaT,
            "n_invoices": 0,
            "n_candidate": 0,
            "n_censored": 0,
            "n_review": 0,
            "n_excluded_label": 0,
            "n_out_of_scope": 0,
            "n_model_eligible": 0,
            "n_clients": 0,
            "n_clients_observed": 0,
            "observed_ratio": 0.0,
            "median_duration_days": float("nan"),
            "max_duration_days": float("nan"),
        }
    eligible = group.loc[group["model_eligible"].fillna(False)]
    observed = eligible.loc[eligible["event"].eq(1)]
    durations = observed["duration_days"].dropna()
    clients = eligible["client_id"].dropna()
    observed_clients = observed["client_id"].dropna()
    n_eligible = int(len(eligible))
    n_observed = int(len(observed))
    if spec is not None:
        block = spec.block
        fold_id = spec.fold_id
        role = spec.role
        start_date = spec.start
        end_date = spec.end
        cutoff_date = spec.cutoff
    else:
        block = str(group["block"].iloc[0])
        fold_id = ""
        role = ""
        start_date = group["start_date"].iloc[0]
        end_date = group["end_date"].iloc[0]
        cutoff_date = group["cutoff_date"].iloc[0]
    return {
        "block": block,
        "fold_id": fold_id,
        "role": role,
        "start_date": start_date,
        "end_date": end_date,
        "cutoff_date": cutoff_date,
        "n_invoices": int(len(group)),
        "n_candidate": int(group["target_state"].eq(TARGET_STATE_CANDIDATE).sum()),
        "n_censored": int(group["target_state"].eq(TARGET_STATE_CENSORED).sum()),
        "n_review": int(group["target_state"].eq("REVIEW").sum()),
        "n_excluded_label": int(group["target_state"].eq("EXCLUDED_LABEL").sum()),
        "n_out_of_scope": int(group["target_state"].eq("OUT_OF_SCOPE").sum()),
        "n_model_eligible": n_eligible,
        "n_clients": int(clients.nunique()),
        "n_clients_observed": int(observed_clients.nunique()),
        "observed_ratio": (n_observed / n_eligible) if n_eligible else 0.0,
        "median_duration_days": float(durations.median()) if not durations.empty else float("nan"),
        "max_duration_days": float(durations.max()) if not durations.empty else float("nan"),
    }


def fold_support(
    assignments: pd.DataFrame,
    protocol: TemporalProtocol,
) -> pd.DataFrame:
    rows: list[dict[str, Any]] = []
    for spec in protocol.specs():
        group = assignments.loc[assignments["partition_id"].eq(spec.partition_id)]
        rows.append(_support_row(group, spec))
    return pd.DataFrame(rows, columns=list(SUPPORT_COLUMNS))


def main_support(membership: pd.DataFrame) -> pd.DataFrame:
    rows: list[dict[str, Any]] = []
    for block in (BLOCK_SELECTION, BLOCK_CALIBRATION, BLOCK_TEST):
        group = membership.loc[membership["block"].eq(block)]
        rows.append(_support_row(group))
    return pd.DataFrame(rows, columns=list(SUPPORT_COLUMNS))


def partition_fingerprints(
    membership: pd.DataFrame,
    assignments: pd.DataFrame,
    protocol: TemporalProtocol,
) -> dict[str, str]:
    membership_lines = (
        membership["block"].astype(str)
        + "|"
        + membership["canonical_invoice_id"].astype(str)
        + "|"
        + membership["invoice_date"].dt.strftime("%Y-%m-%d").astype(str)
        + "|"
        + membership["cutoff_date"].dt.strftime("%Y-%m-%d").astype(str)
        + "|"
        + membership["target_state"].astype(str)
        + "|"
        + membership["event"].fillna(-1).astype(float).astype(int).astype(str)
        + "|"
        + membership["duration_days"].fillna(-1).astype(float).astype(int).astype(str)
    )
    assignment_lines = (
        assignments["partition_id"].astype(str)
        + "|"
        + assignments["canonical_invoice_id"].astype(str)
        + "|"
        + assignments["invoice_date"].dt.strftime("%Y-%m-%d").astype(str)
        + "|"
        + assignments["cutoff_date"].dt.strftime("%Y-%m-%d").astype(str)
        + "|"
        + assignments["target_state"].astype(str)
        + "|"
        + assignments["event"].fillna(-1).astype(float).astype(int).astype(str)
        + "|"
        + assignments["duration_days"].fillna(-1).astype(float).astype(int).astype(str)
    )
    return {
        "protocol_fingerprint": protocol.fingerprint(),
        "main_partition_fingerprint": _hash_lines(membership_lines),
        "assignment_fingerprint": _hash_lines(assignment_lines),
    }


def validate_temporal_protocol(
    canonical: pd.DataFrame,
    assignments: pd.DataFrame,
    membership: pd.DataFrame,
    protocol: TemporalProtocol,
) -> pd.DataFrame:
    checks: list[dict[str, Any]] = []
    blocks = protocol.main_blocks()
    block_ids = {
        block: set(
            membership.loc[membership["block"].eq(block), "canonical_invoice_id"]
        )
        for block, _, _, _ in blocks
    }
    selection_ids = block_ids[BLOCK_SELECTION]
    calibration_ids = block_ids[BLOCK_CALIBRATION]
    test_ids = block_ids[BLOCK_TEST]

    overlaps = {
        "selection_calibration": len(selection_ids & calibration_ids),
        "selection_test": len(selection_ids & test_ids),
        "calibration_test": len(calibration_ids & test_ids),
    }
    checks.append(
        {
            "check_id": "T5-01",
            "status": "PASS" if not any(overlaps.values()) else "FAIL",
            "detail": "blocs principaux disjoints (aucune facture répétée)",
            "expected": 0,
            "observed": max(overlaps.values()) if overlaps else 0,
        }
    )

    ordered = True
    ordered &= protocol._ts(protocol.selection_end) < protocol._ts(protocol.calibration_start)
    ordered &= protocol._ts(protocol.calibration_end) < protocol._ts(protocol.test_start)
    checks.append(
        {
            "check_id": "T5-02",
            "status": "PASS" if ordered else "FAIL",
            "detail": "ordre strict sélection < calibration < test",
            "expected": "selection_end < calibration_start et calibration_end < test_start",
            "observed": (
                f"{protocol.selection_end} < {protocol.calibration_start}; "
                f"{protocol.calibration_end} < {protocol.test_start}"
            ),
        }
    )

    pair_overlaps: dict[str, int] = {}
    pair_future: dict[str, int] = {}
    for spec in protocol.specs():
        if spec.role == ROLE_TRAIN:
            continue
        train_spec = next(
            s
            for s in protocol.specs()
            if s.pair_id == spec.pair_id and s.role == ROLE_TRAIN
        )
        train_ids = set(
            assignments.loc[
                assignments["partition_id"].eq(train_spec.partition_id),
                "canonical_invoice_id",
            ]
        )
        eval_ids = set(
            assignments.loc[
                assignments["partition_id"].eq(spec.partition_id),
                "canonical_invoice_id",
            ]
        )
        pair_overlaps[spec.pair_id] = len(train_ids & eval_ids)
        pair_future[spec.pair_id] = int(
            assignments.loc[
                assignments["partition_id"].eq(spec.partition_id)
                & assignments["invoice_date"].le(train_spec.end),
                "canonical_invoice_id",
            ].nunique()
        )
    checks.append(
        {
            "check_id": "T5-03",
            "status": "PASS" if not any(pair_overlaps.values()) else "FAIL",
            "detail": "train et évaluation disjoints dans chaque pli/bloc",
            "expected": 0,
            "observed": max(pair_overlaps.values()) if pair_overlaps else 0,
        }
    )
    checks.append(
        {
            "check_id": "T5-04",
            "status": "PASS" if not any(pair_future.values()) else "FAIL",
            "detail": "aucune facture d'évaluation datée au plus tard à la fin du train",
            "expected": 0,
            "observed": max(pair_future.values()) if pair_future else 0,
        }
    )

    train_events = assignments.loc[assignments["role"].eq(ROLE_TRAIN)]
    leaked = train_events.loc[
        train_events["event"].eq(1)
        & train_events["date_paid"].notna()
        & train_events["date_paid"].gt(train_events["cutoff_date"])
    ]
    checks.append(
        {
            "check_id": "T5-05",
            "status": "PASS" if leaked.empty else "FAIL",
            "detail": "aucun paiement postérieur à la clôture du train dans event=1",
            "expected": 0,
            "observed": int(len(leaked)),
        }
    )

    durations = assignments.loc[assignments["duration_days"].notna()]
    max_allowed = (
        durations["cutoff_date"] - durations["invoice_date"]
    ).dt.days
    invalid_durations = durations.loc[durations["duration_days"].gt(max_allowed)]
    checks.append(
        {
            "check_id": "T5-06",
            "status": "PASS" if invalid_durations.empty else "FAIL",
            "detail": "durée de suivi jamais supérieure à la fenêtre de la partition",
            "expected": 0,
            "observed": int(len(invalid_durations)),
        }
    )

    sources = set(canonical["Source"].dropna().astype(str))
    unexpected = sorted(sources - set(HISTORICAL_SOURCES))
    checks.append(
        {
            "check_id": "T5-07",
            "status": "PASS" if not unexpected else "FAIL",
            "detail": "entrée limitée aux sources historiques Legacy/Pennylane",
            "expected": sorted(HISTORICAL_SOURCES),
            "observed": unexpected,
        }
    )

    support = fold_support(assignments, protocol)
    train_support = support.loc[support["role"].eq(ROLE_TRAIN)]
    eval_support = support.loc[support["role"].ne(ROLE_TRAIN)]
    low_train = train_support.loc[
        train_support["n_candidate"].lt(protocol.min_train_observed)
    ]
    low_eval = eval_support.loc[
        eval_support["n_candidate"].lt(protocol.min_eval_observed)
        | eval_support["n_clients_observed"].lt(protocol.min_eval_clients)
    ]
    checks.append(
        {
            "check_id": "T5-08",
            "status": "PASS" if low_train.empty else "FAIL",
            "detail": "support minimal des paiements observés dans chaque train",
            "expected": protocol.min_train_observed,
            "observed": int(train_support["n_candidate"].min()) if not train_support.empty else 0,
        }
    )
    checks.append(
        {
            "check_id": "T5-09",
            "status": "PASS" if low_eval.empty else "FAIL",
            "detail": "support minimal des paiements/clients observés dans chaque évaluation",
            "expected": (
                f">= {protocol.min_eval_observed} paiements et "
                f">= {protocol.min_eval_clients} clients"
            ),
            "observed": (
                f"min paiements={int(eval_support['n_candidate'].min())}, "
                f"min clients={int(eval_support['n_clients_observed'].min())}"
            )
            if not eval_support.empty
            else "aucune évaluation",
        }
    )

    expected_blocks = {BLOCK_SELECTION, BLOCK_CALIBRATION, BLOCK_TEST}
    actual_blocks = set(membership["block"].dropna().astype(str))
    checks.append(
        {
            "check_id": "T5-10",
            "status": "PASS" if expected_blocks.issubset(actual_blocks) else "FAIL",
            "detail": "les trois blocs principaux sont peuplés",
            "expected": sorted(expected_blocks),
            "observed": sorted(actual_blocks),
        }
    )

    return pd.DataFrame(checks, columns=list(CHECK_COLUMNS))


def build_temporal_protocol_outputs(
    canonical: pd.DataFrame,
    config: T5Config = DEFAULT_T5_CONFIG,
    descriptors: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """Construit toutes les tables T5 en mémoire, sans écrire de fichier."""
    protocol = TemporalProtocol(
        protocol_id=config.protocol_id,
        selection_start=config.selection_start,
        selection_end=config.selection_end,
        calibration_start=config.calibration_start,
        calibration_end=config.calibration_end,
        test_start=config.test_start,
        test_end=config.test_end,
        selection_folds=config.selection_folds,
        min_train_observed=config.min_train_observed,
        min_eval_observed=config.min_eval_observed,
        min_eval_clients=config.min_eval_clients,
    )
    assignments = build_partition_assignments(canonical, protocol, descriptors)
    membership = build_main_membership(canonical, protocol, descriptors)
    fingerprints = partition_fingerprints(membership, assignments, protocol)
    checks = validate_temporal_protocol(canonical, assignments, membership, protocol)
    return {
        "protocol": protocol,
        "protocol_payload": {
            **protocol.payload(),
            **fingerprints,
            "modeling_performed": False,
            "data_ready": False,
        },
        "assignments": assignments,
        "membership": membership,
        "fold_support": fold_support(assignments, protocol),
        "main_support": main_support(membership),
        "checks": checks,
        "fingerprints": fingerprints,
    }
