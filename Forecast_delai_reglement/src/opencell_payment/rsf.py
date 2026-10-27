"""T9 - Random Survival Forest challenger, implementation locale contrainte.

References :
- Specification etape T9 : challenger RSF a complexite bornee, hors production
  par defaut, sans balayage du test final ;
- guide J3 : le modele complexe n'est ajoute que comme challenger et ne doit pas
  remplacer les methodes simples sans gain demontre ;
- D-T5-04 : le test 2026 reste gele.

Principes :
- aucune dependance a scikit-survival : la foret est implementee localement pour
  rester executable dans l'environnement du projet ;
- les hyperparametres sont fixes a priori et transmis explicitement ;
- les censures sont conservees dans la construction des feuilles (Nelson-Aalen) ;
- un quantile n'est produit que si la survie moyenne de l'ensemble l'atteint dans
  le support observe du train ; aucune extrapolation ;
- la graine est explicite et le resultat est reproductible.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Iterable, Mapping

import numpy as np
import pandas as pd

from .config import (
    T9_CATEGORICAL_FEATURES,
    T9_MAX_DEPTH,
    T9_MAX_FEATURES,
    T9_MIN_CATEGORY_COUNT,
    T9_MIN_LEAF,
    T9_MIN_NODE_EVENTS,
    T9_N_SPLIT_POINTS,
    T9_N_TREES,
    T9_NUMERIC_FEATURES,
    T9_RANDOM_SEED,
)
from .survival_models import QUANTILE_ESTIMATED, QUANTILE_NOT_REACHED, quantile_label

RSF_METHOD = "RSF_ENSEMBLE"
RSF_SOURCE = "RSF"
RSF_MISSING_LEVEL = "MISSING"
RSF_OTHER_LEVEL = "OTHER"
RSF_NO_TREES = "NO_TREES"
RSF_NOT_REQUESTED = "NOT_REQUESTED"

RSF_PREDICTION_COLUMNS: tuple[str, ...] = (
    "rsf_P10",
    "rsf_P50",
    "rsf_P90",
    "rsf_P10_date",
    "rsf_P50_date",
    "rsf_P90_date",
    "rsf_P10_status",
    "rsf_P50_status",
    "rsf_P90_status",
    "rsf_P10_reason",
    "rsf_P50_reason",
    "rsf_P90_reason",
    "rsf_P50_source",
    "rsf_P50_method",
    "rsf_n_trees",
    "rsf_n_features",
    "rsf_n_groups",
    "rsf_max_support_days",
)


def _clean_quantiles(quantiles: Iterable[float]) -> tuple[float, ...]:
    cleaned = tuple(float(value) for value in quantiles)
    if not cleaned:
        raise ValueError("quantiles est vide")
    if len(set(cleaned)) != len(cleaned):
        raise ValueError("quantiles en double")
    if any(not 0 < value < 1 for value in cleaned):
        raise ValueError("chaque quantile doit etre strictement entre 0 et 1")
    return tuple(sorted(cleaned))


def _normalized_text(series: pd.Series) -> pd.Series:
    text = series.astype("string").str.strip()
    return text.mask(text.eq(""))


def _category_value(value: object, missing_level: str) -> str:
    if value is None or pd.isna(value):
        return missing_level
    text = str(value).strip()
    return text if text else missing_level


@dataclass(frozen=True)
class RSFFeatureSpec:
    """Definition explicite des variables entrees dans la foret."""

    numeric_columns: tuple[str, ...] = T9_NUMERIC_FEATURES
    categorical_columns: tuple[str, ...] = T9_CATEGORICAL_FEATURES
    min_category_count: int = T9_MIN_CATEGORY_COUNT
    missing_level: str = RSF_MISSING_LEVEL
    other_level: str = RSF_OTHER_LEVEL
    forbidden_columns: frozenset[str] = field(default_factory=frozenset)

    def __post_init__(self) -> None:
        if not self.numeric_columns and not self.categorical_columns:
            raise ValueError("RSFFeatureSpec: aucune feature configuree")
        if self.min_category_count < 1:
            raise ValueError("RSFFeatureSpec: min_category_count doit etre >= 1")
        overlap = set(self.numeric_columns) & set(self.categorical_columns)
        if overlap:
            raise ValueError(
                f"RSFFeatureSpec: colonnes a la fois numeriques et categorielles {sorted(overlap)}"
            )
        forbidden = sorted(
            (set(self.numeric_columns) | set(self.categorical_columns))
            & self.forbidden_columns
        )
        if forbidden:
            raise ValueError(f"RSFFeatureSpec: features interdites {forbidden}")

    @property
    def required_columns(self) -> tuple[str, ...]:
        return tuple(self.numeric_columns) + tuple(self.categorical_columns)


@dataclass
class RSFDesign:
    """Matrice de conception : imputation, modalites et grille de coupures."""

    feature_spec: RSFFeatureSpec
    numeric_columns: tuple[str, ...]
    numeric_medians: Mapping[str, float]
    numeric_thresholds: Mapping[str, tuple[float, ...]]
    categorical_levels: Mapping[str, tuple[str, ...]]
    feature_names: tuple[str, ...]
    group_columns: Mapping[str, tuple[int, ...]]
    group_kinds: Mapping[str, str]

    @classmethod
    def from_frame(
        cls,
        frame: pd.DataFrame,
        spec: RSFFeatureSpec,
        *,
        n_split_points: int,
    ) -> "RSFDesign":
        if n_split_points < 1:
            raise ValueError("RSFDesign: n_split_points doit etre >= 1")
        missing = sorted(set(spec.required_columns) - set(frame.columns))
        if missing:
            raise ValueError(f"RSFDesign: colonnes absentes {missing}")
        if frame.empty:
            raise ValueError("RSFDesign: train vide")

        numeric_medians: dict[str, float] = {}
        numeric_thresholds: dict[str, tuple[float, ...]] = {}
        kept_numeric: list[str] = []
        for column in spec.numeric_columns:
            values = pd.to_numeric(frame[column], errors="coerce").astype("float64")
            median = float(values.median()) if values.notna().any() else 0.0
            if not math.isfinite(median):
                median = 0.0
            filled = values.fillna(median)
            if float(filled.std(ddof=0)) <= 1e-12:
                continue
            numeric_medians[column] = median
            probabilities = np.linspace(0.1, 0.9, n_split_points)
            thresholds = np.unique(
                np.quantile(filled.to_numpy(dtype="float64"), probabilities)
            )
            numeric_thresholds[column] = tuple(float(value) for value in thresholds)
            kept_numeric.append(column)

        categorical_levels: dict[str, tuple[str, ...]] = {}
        for column in spec.categorical_columns:
            values = _normalized_text(frame[column]).fillna(spec.missing_level)
            counts = values.value_counts(dropna=False)
            if counts.empty:
                categorical_levels[column] = (spec.missing_level,)
                continue
            kept = {
                str(value)
                for value, count in counts.items()
                if int(count) >= spec.min_category_count
            }
            if spec.missing_level in set(values):
                kept.add(spec.missing_level)
            known = {str(value) for value in counts.index}
            rare = known - kept
            if rare and spec.other_level not in kept:
                kept.add(spec.other_level)
            categorical_levels[column] = tuple(sorted(kept))

        feature_names: list[str] = []
        group_columns: dict[str, tuple[int, ...]] = {}
        group_kinds: dict[str, str] = {}
        for column in kept_numeric:
            group_columns[column] = (len(feature_names),)
            group_kinds[column] = "numeric"
            feature_names.append(column)
        for column in spec.categorical_columns:
            positions: list[int] = []
            for level in categorical_levels[column]:
                positions.append(len(feature_names))
                feature_names.append(f"{column}={level}")
            group_columns[column] = tuple(positions)
            group_kinds[column] = "categorical"

        return cls(
            feature_spec=spec,
            numeric_columns=tuple(kept_numeric),
            numeric_medians=numeric_medians,
            numeric_thresholds=numeric_thresholds,
            categorical_levels=categorical_levels,
            feature_names=tuple(feature_names),
            group_columns=group_columns,
            group_kinds=group_kinds,
        )

    @property
    def group_names(self) -> tuple[str, ...]:
        return tuple(self.group_columns)

    def transform(self, frame: pd.DataFrame) -> np.ndarray:
        missing = sorted(set(self.feature_spec.required_columns) - set(frame.columns))
        if missing:
            raise ValueError(f"RSFDesign.transform: colonnes absentes {missing}")
        n_rows = len(frame)
        columns: list[np.ndarray] = []
        for column in self.numeric_columns:
            values = pd.to_numeric(frame[column], errors="coerce").astype("float64")
            filled = values.fillna(self.numeric_medians[column])
            columns.append(filled.to_numpy(dtype="float64"))
        for column in self.feature_spec.categorical_columns:
            values = _normalized_text(frame[column]).fillna(
                self.feature_spec.missing_level
            )
            levels = set(self.categorical_levels[column])
            unknown_fallback = (
                self.feature_spec.other_level
                if self.feature_spec.other_level in levels
                else (
                    self.feature_spec.missing_level
                    if self.feature_spec.missing_level in levels
                    else next(iter(levels))
                )
            )
            mapped = values.map(
                lambda value: str(value) if str(value) in levels else unknown_fallback
            )
            for level in self.categorical_levels[column]:
                columns.append(mapped.eq(level).to_numpy(dtype="float64"))
        if not columns:
            return np.empty((n_rows, 0), dtype="float64")
        return np.column_stack(columns).astype("float64", copy=False)

    def to_dict(self) -> dict[str, object]:
        return {
            "numeric_columns": list(self.numeric_columns),
            "numeric_medians": dict(self.numeric_medians),
            "numeric_thresholds": {
                key: list(value) for key, value in self.numeric_thresholds.items()
            },
            "categorical_columns": list(self.feature_spec.categorical_columns),
            "categorical_levels": {
                key: list(value) for key, value in self.categorical_levels.items()
            },
            "n_features": len(self.feature_names),
            "feature_names": list(self.feature_names),
            "n_groups": len(self.group_columns),
            "group_names": list(self.group_names),
            "min_category_count": self.feature_spec.min_category_count,
        }


@dataclass(frozen=True)
class RSFLeaf:
    """Feuille terminale : distribution de Nelson-Aalen du delai."""

    n_samples: int
    n_events: int
    times: tuple[float, ...]
    cumulative_hazard: tuple[float, ...]


@dataclass
class _RSFNode:
    node_id: int
    depth: int
    n_samples: int
    n_events: int
    leaf: RSFLeaf | None = None
    group_name: str = ""
    feature_column: int = -1
    feature_name: str = ""
    threshold: float = math.nan
    left: "_RSFNode | None" = None
    right: "_RSFNode | None" = None


@dataclass(frozen=True)
class RSFTree:
    """Arbre individuel fige."""

    tree_index: int
    root: _RSFNode
    n_samples: int
    n_bootstrap_events: int
    max_depth_reached: int
    n_nodes: int
    n_leaves: int
    min_leaf_samples: int
    max_leaf_samples: int


def _fit_leaf(duration: np.ndarray, event: np.ndarray, indices: np.ndarray) -> RSFLeaf:
    durations = duration[indices]
    events = event[indices]
    n_events = int(events.sum())
    if n_events == 0:
        return RSFLeaf(
            n_samples=int(len(indices)),
            n_events=0,
            times=(),
            cumulative_hazard=(),
        )
    event_times = np.unique(durations[events == 1])
    at_risk = np.array(
        [int(np.sum(durations >= time_value)) for time_value in event_times],
        dtype="float64",
    )
    deaths = np.array(
        [
            int(np.sum((durations == time_value) & (events == 1)))
            for time_value in event_times
        ],
        dtype="float64",
    )
    with np.errstate(divide="ignore", invalid="ignore"):
        increments = np.where(at_risk > 0, deaths / at_risk, 0.0)
    cumulative = np.cumsum(increments)
    return RSFLeaf(
        n_samples=int(len(indices)),
        n_events=n_events,
        times=tuple(float(value) for value in event_times),
        cumulative_hazard=tuple(float(value) for value in cumulative),
    )


def _logrank_score(
    mask: np.ndarray,
    duration: np.ndarray,
    event: np.ndarray,
    event_times: np.ndarray,
    total_at_risk: np.ndarray,
    total_deaths: np.ndarray,
) -> float:
    n_left = int(mask.sum())
    if n_left == 0 or n_left == len(mask):
        return 0.0
    left_durations = duration[mask]
    left_sorted = np.sort(left_durations)
    left_at_risk = n_left - np.searchsorted(left_sorted, event_times, side="left")
    left_event_rows = mask & (event == 1)
    if not left_event_rows.any():
        return 0.0
    left_deaths = np.bincount(
        np.searchsorted(event_times, duration[left_event_rows]),
        minlength=len(event_times),
    ).astype("float64")
    valid = total_at_risk > 1
    if not valid.any():
        return 0.0
    n_total = total_at_risk[valid].astype("float64")
    n_one = left_at_risk[valid].astype("float64")
    deaths = total_deaths[valid].astype("float64")
    deaths_one = left_deaths[valid]
    expected = deaths * n_one / n_total
    variance = (
        deaths
        * (n_one / n_total)
        * (1.0 - n_one / n_total)
        * (n_total - deaths)
        / (n_total - 1.0)
    )
    denominator = float(variance.sum())
    if not math.isfinite(denominator) or denominator <= 1e-12:
        return 0.0
    observed_minus_expected = float((deaths_one - expected).sum())
    return observed_minus_expected**2 / denominator


def _build_tree(
    x_matrix: np.ndarray,
    duration: np.ndarray,
    event: np.ndarray,
    indices: np.ndarray,
    design: RSFDesign,
    rng: np.random.Generator,
    *,
    max_depth: int,
    min_leaf: int,
    min_node_events: int,
    max_features: int,
    tree_index: int,
) -> RSFTree:
    n_nodes = 0
    n_leaves = 0
    max_depth_reached = 0
    leaf_sizes: list[int] = []
    group_names = design.group_names
    n_groups = len(group_names)

    def new_node(depth: int, node_indices: np.ndarray) -> _RSFNode:
        nonlocal n_nodes
        n_nodes += 1
        return _RSFNode(
            node_id=n_nodes,
            depth=depth,
            n_samples=int(len(node_indices)),
            n_events=int(event[node_indices].sum()),
        )

    def build(depth: int, node_indices: np.ndarray) -> _RSFNode:
        nonlocal n_leaves, max_depth_reached
        node = new_node(depth, node_indices)
        max_depth_reached = max(max_depth_reached, depth)
        node_events = int(event[node_indices].sum())
        n_node = len(node_indices)
        if (
            depth >= max_depth
            or n_node < 2 * min_leaf
            or node_events < min_node_events
            or len(np.unique(duration[node_indices])) < 2
        ):
            node.leaf = _fit_leaf(duration, event, node_indices)
            n_leaves += 1
            leaf_sizes.append(int(len(node_indices)))
            return node

        node_duration = duration[node_indices]
        node_event = event[node_indices]
        event_times = np.unique(node_duration[node_event == 1])
        if event_times.size == 0:
            node.leaf = _fit_leaf(duration, event, node_indices)
            n_leaves += 1
            leaf_sizes.append(int(len(node_indices)))
            return node
        sorted_duration = np.sort(node_duration)
        total_at_risk = n_node - np.searchsorted(
            sorted_duration, event_times, side="left"
        )
        total_deaths = np.bincount(
            np.searchsorted(event_times, node_duration[node_event == 1]),
            minlength=len(event_times),
        ).astype("float64")

        selected_groups = rng.choice(
            n_groups,
            size=min(max_features, n_groups),
            replace=False,
        )
        best_score = 0.0
        best_column = -1
        best_threshold = math.nan
        best_mask: np.ndarray | None = None
        best_group = ""

        for group_position in np.atleast_1d(selected_groups):
            group_name = group_names[int(group_position)]
            kind = design.group_kinds[group_name]
            for column in design.group_columns[group_name]:
                values = x_matrix[node_indices, column]
                if kind == "categorical":
                    thresholds = (0.5,)
                else:
                    thresholds = design.numeric_thresholds.get(group_name, ())
                for threshold in thresholds:
                    mask = values <= threshold
                    n_left = int(mask.sum())
                    if n_left < min_leaf or n_node - n_left < min_leaf:
                        continue
                    score = _logrank_score(
                        mask,
                        node_duration,
                        node_event,
                        event_times,
                        total_at_risk,
                        total_deaths,
                    )
                    if score > best_score + 1e-12:
                        best_score = score
                        best_column = int(column)
                        best_threshold = float(threshold)
                        best_mask = mask
                        best_group = group_name

        if best_mask is None:
            node.leaf = _fit_leaf(duration, event, node_indices)
            n_leaves += 1
            leaf_sizes.append(int(len(node_indices)))
            return node

        left_indices = node_indices[best_mask]
        right_indices = node_indices[~best_mask]
        node.group_name = best_group
        node.feature_column = best_column
        node.feature_name = design.feature_names[best_column]
        node.threshold = best_threshold
        node.left = build(depth + 1, left_indices)
        node.right = build(depth + 1, right_indices)
        return node

    root = build(0, indices)
    return RSFTree(
        tree_index=tree_index,
        root=root,
        n_samples=int(len(indices)),
        n_bootstrap_events=int(event[indices].sum()),
        max_depth_reached=max_depth_reached,
        n_nodes=n_nodes,
        n_leaves=n_leaves,
        min_leaf_samples=min(leaf_sizes) if leaf_sizes else 0,
        max_leaf_samples=max(leaf_sizes) if leaf_sizes else 0,
    )


def _bootstrap_indices(
    n_rows: int,
    event: np.ndarray,
    rng: np.random.Generator,
    *,
    min_events: int,
) -> np.ndarray:
    for _ in range(10):
        indices = rng.integers(0, n_rows, size=n_rows, dtype=np.int64)
        if int(event[indices].sum()) >= min_events:
            return indices
    return np.arange(n_rows, dtype=np.int64)


def _leaf_chf_on_grid(leaf: RSFLeaf, grid: np.ndarray) -> np.ndarray:
    if not leaf.times:
        return np.zeros(len(grid), dtype="float64")
    times = np.asarray(leaf.times, dtype="float64")
    cumulative = np.asarray(leaf.cumulative_hazard, dtype="float64")
    positions = np.searchsorted(times, grid, side="right") - 1
    values = np.where(positions >= 0, cumulative[np.clip(positions, 0, len(times) - 1)], 0.0)
    return values.astype("float64", copy=False)


def _leaf_for_row(root: _RSFNode, row: np.ndarray) -> RSFLeaf:
    node = root
    while node.leaf is None:
        if node.left is None or node.right is None:
            raise RuntimeError("RSF: noeud interne sans enfant")
        node = node.left if row[node.feature_column] <= node.threshold else node.right
    return node.leaf


def _walk_nodes(root: _RSFNode) -> Iterable[_RSFNode]:
    stack = [root]
    while stack:
        node = stack.pop()
        yield node
        if node.left is not None:
            stack.append(node.left)
        if node.right is not None:
            stack.append(node.right)


@dataclass
class RSFFit:
    """Foret de survie fige a une origine d'entrainement."""

    design: RSFDesign
    trees: tuple[RSFTree, ...]
    event_grid: np.ndarray
    n_observations: int
    n_events: int
    n_censored: int
    n_trees_requested: int
    max_depth: int
    min_leaf: int
    min_node_events: int
    max_features: int
    n_split_points: int
    random_seed: int
    fit_seconds: float
    fit_partition_id: str = ""
    fit_cutoff: pd.Timestamp | None = None

    @property
    def n_trees(self) -> int:
        return len(self.trees)

    @property
    def max_support_days(self) -> float | None:
        if self.event_grid.size == 0:
            return None
        return float(self.event_grid[-1])

    def summary(self) -> dict[str, object]:
        return {
            "fit_partition_id": self.fit_partition_id,
            "fit_cutoff": (
                None if self.fit_cutoff is None else self.fit_cutoff.date().isoformat()
            ),
            "method": RSF_METHOD,
            "n_observations": self.n_observations,
            "n_events": self.n_events,
            "n_censored": self.n_censored,
            "n_trees_requested": self.n_trees_requested,
            "n_trees_built": self.n_trees,
            "max_depth": self.max_depth,
            "min_leaf": self.min_leaf,
            "min_node_events": self.min_node_events,
            "max_features": self.max_features,
            "n_split_points": self.n_split_points,
            "random_seed": self.random_seed,
            "n_features": len(self.design.feature_names),
            "n_groups": len(self.design.group_columns),
            "n_event_times": int(self.event_grid.size),
            "max_support_days": self.max_support_days,
            "mean_tree_depth": (
                float(np.mean([tree.max_depth_reached for tree in self.trees]))
                if self.trees
                else None
            ),
            "mean_tree_leaves": (
                float(np.mean([tree.n_leaves for tree in self.trees]))
                if self.trees
                else None
            ),
            "fit_seconds": self.fit_seconds,
        }

    def tree_frame(self) -> pd.DataFrame:
        rows = [
            {
                "tree_index": tree.tree_index,
                "n_samples": tree.n_samples,
                "n_bootstrap_events": tree.n_bootstrap_events,
                "max_depth_reached": tree.max_depth_reached,
                "n_nodes": tree.n_nodes,
                "n_leaves": tree.n_leaves,
                "min_leaf_samples": tree.min_leaf_samples,
                "max_leaf_samples": tree.max_leaf_samples,
            }
            for tree in self.trees
        ]
        return pd.DataFrame(rows)

    def importance_frame(self) -> pd.DataFrame:
        counts: dict[str, int] = {name: 0 for name in self.design.group_names}
        for tree in self.trees:
            for node in _walk_nodes(tree.root):
                if node.leaf is None and node.group_name:
                    counts[node.group_name] = counts.get(node.group_name, 0) + 1
        total = sum(counts.values())
        rows = [
            {
                "feature_group": group,
                "kind": self.design.group_kinds[group],
                "n_splits": int(count),
                "split_share": (float(count) / total if total else 0.0),
            }
            for group, count in counts.items()
        ]
        return pd.DataFrame(rows).sort_values(
            ["n_splits", "feature_group"], ascending=[False, True], kind="mergesort"
        )

    def predict_survival(self, frame: pd.DataFrame) -> np.ndarray:
        x_matrix = self.design.transform(frame)
        if self.event_grid.size == 0:
            return np.ones((len(frame), 0), dtype="float64")
        chf_sum = np.zeros((len(frame), self.event_grid.size), dtype="float64")
        for tree in self.trees:
            for row_position in range(len(frame)):
                leaf = _leaf_for_row(tree.root, x_matrix[row_position])
                chf_sum[row_position] += _leaf_chf_on_grid(leaf, self.event_grid)
        average_chf = chf_sum / max(len(self.trees), 1)
        return np.exp(-average_chf)

    def predict_quantiles(
        self,
        frame: pd.DataFrame,
        *,
        quantiles: Iterable[float] = (0.10, 0.50, 0.90),
        invoice_date_column: str = "invoice_date",
    ) -> pd.DataFrame:
        levels = _clean_quantiles(quantiles)
        if invoice_date_column not in frame.columns:
            raise ValueError(
                f"predict_rsf_quantiles: colonne absente {invoice_date_column!r}"
            )
        work = frame.copy()
        invoice_dates = pd.to_datetime(work[invoice_date_column], errors="coerce")
        if not self.trees or self.event_grid.size == 0:
            survival = np.empty((len(work), 0), dtype="float64")
        else:
            survival = self.predict_survival(work)
        record: dict[str, object] = {}
        for level in levels:
            label = quantile_label(level)
            if survival.shape[1] == 0:
                values = np.full(len(work), np.nan)
                status = np.full(len(work), RSF_NO_TREES, dtype=object)
                reason = status
            else:
                reached = survival <= (1.0 - level) + 1e-12
                has_value = reached.any(axis=1)
                first_index = reached.argmax(axis=1)
                values = np.where(has_value, self.event_grid[first_index], np.nan)
                status = np.where(has_value, QUANTILE_ESTIMATED, QUANTILE_NOT_REACHED)
                reason = status
            record[f"rsf_{label}"] = values
            record[f"rsf_{label}_date"] = [
                (
                    pd.NaT
                    if pd.isna(value) or pd.isna(invoice_date)
                    else invoice_date + pd.Timedelta(days=int(round(float(value))))
                )
                for value, invoice_date in zip(values, invoice_dates)
            ]
            record[f"rsf_{label}_status"] = status
            record[f"rsf_{label}_reason"] = reason
        for standard_level in (0.10, 0.50, 0.90):
            label = quantile_label(standard_level)
            if f"rsf_{label}" in record:
                continue
            record[f"rsf_{label}"] = np.full(len(work), np.nan)
            record[f"rsf_{label}_date"] = [pd.NaT] * len(work)
            record[f"rsf_{label}_status"] = np.full(
                len(work), RSF_NOT_REQUESTED, dtype=object
            )
            record[f"rsf_{label}_reason"] = np.full(
                len(work), RSF_NOT_REQUESTED, dtype=object
            )
        record["rsf_P50_source"] = np.where(
            pd.notna(record["rsf_P50"]), RSF_SOURCE, "UNAVAILABLE"
        )
        record["rsf_P50_method"] = np.where(
            pd.notna(record["rsf_P50"]), RSF_METHOD, "UNAVAILABLE"
        )
        record["rsf_n_trees"] = len(self.trees)
        record["rsf_n_features"] = len(self.design.feature_names)
        record["rsf_n_groups"] = len(self.design.group_columns)
        record["rsf_max_support_days"] = self.max_support_days
        predictions = pd.DataFrame(record, index=work.index)
        predictions = predictions.loc[:, list(RSF_PREDICTION_COLUMNS)]
        return pd.concat([work, predictions], axis=1)


def fit_rsf(
    train: pd.DataFrame,
    *,
    feature_spec: RSFFeatureSpec | None = None,
    n_trees: int = T9_N_TREES,
    max_depth: int = T9_MAX_DEPTH,
    min_leaf: int = T9_MIN_LEAF,
    min_node_events: int = T9_MIN_NODE_EVENTS,
    max_features: int = T9_MAX_FEATURES,
    n_split_points: int = T9_N_SPLIT_POINTS,
    random_seed: int = T9_RANDOM_SEED,
    fit_partition_id: str = "",
    fit_cutoff: pd.Timestamp | None = None,
) -> RSFFit:
    """Ajuste une foret de survie contrainte sur un train de developpement."""
    if n_trees < 1:
        raise ValueError("fit_rsf: n_trees doit etre >= 1")
    if max_depth < 1:
        raise ValueError("fit_rsf: max_depth doit etre >= 1")
    if min_leaf < 2:
        raise ValueError("fit_rsf: min_leaf doit etre >= 2")
    if min_node_events < 1 or min_node_events > min_leaf:
        raise ValueError("fit_rsf: min_node_events doit etre entre 1 et min_leaf")
    if max_features < 1:
        raise ValueError("fit_rsf: max_features doit etre >= 1")
    if n_split_points < 1:
        raise ValueError("fit_rsf: n_split_points doit etre >= 1")
    if random_seed < 0:
        raise ValueError("fit_rsf: random_seed doit etre >= 0")

    spec = feature_spec if feature_spec is not None else RSFFeatureSpec()
    design = RSFDesign.from_frame(train, spec, n_split_points=n_split_points)
    x_matrix = design.transform(train)
    if x_matrix.shape[1] == 0:
        raise ValueError("fit_rsf: aucune variable de conception")
    duration = pd.to_numeric(train["duration_days"], errors="coerce")
    event = pd.to_numeric(train["event"], errors="coerce")
    if duration.isna().any() or event.isna().any():
        raise ValueError("fit_rsf: duree ou evenement manquant")
    if not event.isin([0, 1]).all():
        raise ValueError("fit_rsf: event doit valoir 0 ou 1")
    if duration.lt(0).any():
        raise ValueError("fit_rsf: duree negative")
    duration_values = duration.to_numpy(dtype="float64")
    event_values = event.to_numpy(dtype="int64")
    n_events = int(event_values.sum())
    if n_events == 0:
        raise ValueError("fit_rsf: aucun evenement observe dans le train")

    started = time.perf_counter()
    rng = np.random.default_rng(random_seed)
    event_grid = np.unique(duration_values[event_values == 1])
    trees: list[RSFTree] = []
    for tree_index in range(n_trees):
        indices = _bootstrap_indices(
            len(train),
            event_values,
            rng,
            min_events=min_node_events,
        )
        trees.append(
            _build_tree(
                x_matrix,
                duration_values,
                event_values,
                indices,
                design,
                rng,
                max_depth=max_depth,
                min_leaf=min_leaf,
                min_node_events=min_node_events,
                max_features=max_features,
                tree_index=tree_index,
            )
        )
    elapsed = time.perf_counter() - started
    return RSFFit(
        design=design,
        trees=tuple(trees),
        event_grid=event_grid,
        n_observations=int(len(train)),
        n_events=n_events,
        n_censored=int(len(train) - n_events),
        n_trees_requested=n_trees,
        max_depth=max_depth,
        min_leaf=min_leaf,
        min_node_events=min_node_events,
        max_features=max_features,
        n_split_points=n_split_points,
        random_seed=random_seed,
        fit_seconds=elapsed,
        fit_partition_id=fit_partition_id,
        fit_cutoff=fit_cutoff,
    )
