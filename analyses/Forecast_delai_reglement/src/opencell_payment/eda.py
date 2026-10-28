"""T4 — EDA des délais, profils clients et taux d'exclusion.

Références :
- Spécification étape T4 (« distributions, profils clients, taux d'exclusion ») ;
- guide OpenCode §D6 (délais, groupes, censure, dispersion intra-client) ;
- guide §D7 (figures et tableaux reproductibles, anonymisation).

Toutes les figures sont anonymisées : les clients sont désignés par un
identifiant pseudonymisé ``CL-...`` et aucun nom n'est utilisé comme étiquette.
Les taux de censure sont rapportés avec l'effectif, sans conclure sur un groupe
de petite taille.
"""

from __future__ import annotations

from pathlib import Path
from typing import Iterable, Sequence

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

DELAY_BUCKET_EDGES: tuple[float, ...] = (-1.0, 15.0, 30.0, 60.0, 90.0, 180.0, np.inf)
DELAY_BUCKET_LABELS: tuple[str, ...] = (
    "0-15",
    "16-30",
    "31-60",
    "61-90",
    "91-180",
    ">180",
)

CLIENT_COLUMN = "client_id"
CATEGORY_COLUMN = "revenue_category"
TERMS_COLUMN = "payment_terms"


def _require_columns(frame: pd.DataFrame, columns: Iterable[str], context: str) -> None:
    missing = [c for c in columns if c not in frame.columns]
    if missing:
        raise ValueError(f"{context}: colonnes absentes {sorted(missing)}")


def _labeled(frame: pd.DataFrame) -> pd.DataFrame:
    _require_columns(frame, {"target_state", "event", "duration_days"}, "eda")
    return frame[frame["target_state"].astype("string").isin(["CANDIDATE", "CENSORED"])].copy()


def _observed(frame: pd.DataFrame) -> pd.DataFrame:
    labeled = _labeled(frame)
    event = pd.to_numeric(labeled["event"], errors="coerce")
    duration = pd.to_numeric(labeled["duration_days"], errors="coerce")
    observed = labeled.loc[event.eq(1) & duration.notna()].copy()
    observed["duration_days"] = duration.loc[observed.index]
    negative = observed["duration_days"].lt(0)
    if bool(negative.any()):
        raise ValueError(f"eda: durée négative dans les paiements observés ({int(negative.sum())})")
    return observed


def _quantiles(series: pd.Series) -> dict[str, float]:
    clean = pd.to_numeric(series, errors="coerce").dropna()
    if clean.empty:
        return {
            "mean_days": np.nan,
            "median_days": np.nan,
            "std_days": np.nan,
            "p10_days": np.nan,
            "p25_days": np.nan,
            "p75_days": np.nan,
            "p90_days": np.nan,
            "min_days": np.nan,
            "max_days": np.nan,
        }
    return {
        "mean_days": float(clean.mean()),
        "median_days": float(clean.median()),
        "std_days": float(clean.std(ddof=1)) if len(clean) > 1 else np.nan,
        "p10_days": float(clean.quantile(0.10)),
        "p25_days": float(clean.quantile(0.25)),
        "p75_days": float(clean.quantile(0.75)),
        "p90_days": float(clean.quantile(0.90)),
        "min_days": float(clean.min()),
        "max_days": float(clean.max()),
    }


def delay_overall_summary(frame: pd.DataFrame) -> pd.DataFrame:
    """Synthèse globale des délais observés (CANDIDATE uniquement)."""
    labeled = _labeled(frame)
    observed = _observed(frame)
    row: dict[str, object] = {
        "n_labeled": int(len(labeled)),
        "n_observed": int(len(observed)),
        "n_censored": int(
            pd.to_numeric(labeled["event"], errors="coerce").eq(0).sum()
        ),
    }
    if len(labeled):
        row["censoring_rate"] = row["n_censored"] / row["n_labeled"]
    else:
        row["censoring_rate"] = np.nan
    row.update(_quantiles(observed["duration_days"]))
    return pd.DataFrame([row])


def delay_bucket_table(
    frame: pd.DataFrame,
    labels: Sequence[str] = DELAY_BUCKET_LABELS,
    edges: Sequence[float] = DELAY_BUCKET_EDGES,
) -> pd.DataFrame:
    """Répartition des délais observés par tranche, effectifs et parts."""
    observed = _observed(frame)
    if observed.empty:
        return pd.DataFrame(columns=["bucket", "n", "share"])
    buckets = pd.cut(
        observed["duration_days"],
        bins=list(edges),
        labels=list(labels),
        right=True,
        include_lowest=True,
    )
    counts = buckets.value_counts().reindex(list(labels), fill_value=0)
    total = int(counts.sum())
    return pd.DataFrame(
        {
            "bucket": list(labels),
            "n": [int(v) for v in counts.tolist()],
            "share": [float(v) / total for v in counts.tolist()],
        }
    )


def group_delay_summary(
    frame: pd.DataFrame,
    group_columns: Sequence[str],
    min_observed: int = 10,
) -> pd.DataFrame:
    """Délais et censure par groupe, avec effectifs et indicateur de fiabilité."""
    labeled = _labeled(frame)
    _require_columns(labeled, group_columns, "group_delay_summary")
    work = labeled.copy()
    for column in group_columns:
        work[column] = work[column].astype("string").fillna("MISSING")
    event = pd.to_numeric(work["event"], errors="coerce")
    duration = pd.to_numeric(work["duration_days"], errors="coerce")
    work["_observed"] = event.eq(1) & duration.notna()
    work["_censored"] = event.eq(0)
    work["_duration"] = duration

    rows: list[dict[str, object]] = []
    grouped = work.groupby(list(group_columns), dropna=False, observed=True)
    for keys, group in grouped:
        if not isinstance(keys, tuple):
            keys = (keys,)
        row: dict[str, object] = dict(zip(group_columns, keys))
        row["n_invoices"] = int(len(group))
        row["n_observed"] = int(group["_observed"].sum())
        row["n_censored"] = int(group["_censored"].sum())
        row["censoring_rate"] = (
            float(row["n_censored"]) / row["n_invoices"] if row["n_invoices"] else np.nan
        )
        observed_durations = group.loc[group["_observed"], "_duration"]
        row.update(_quantiles(observed_durations))
        row["reliable"] = bool(row["n_observed"] >= min_observed)
        rows.append(row)

    result = pd.DataFrame(rows)
    if not result.empty:
        result = result.sort_values(
            ["n_invoices", "n_observed"], ascending=[False, False], kind="mergesort"
        ).reset_index(drop=True)
    return result


def temporal_delay_summary(frame: pd.DataFrame, freq: str = "Q") -> pd.DataFrame:
    """Tendance temporelle des délais et de la censure par période d'émission."""
    labeled = _labeled(frame)
    _require_columns(labeled, {"invoice_date"}, "temporal_delay_summary")
    work = labeled.copy()
    work["invoice_date"] = pd.to_datetime(work["invoice_date"], errors="coerce")
    event = pd.to_numeric(work["event"], errors="coerce")
    work["_observed"] = event.eq(1) & pd.to_numeric(work["duration_days"], errors="coerce").notna()
    work["_censored"] = event.eq(0)
    work["_duration"] = pd.to_numeric(work["duration_days"], errors="coerce")
    work["_period"] = work["invoice_date"].dt.to_period(freq).astype("string")
    work = work[work["_period"].notna()]

    rows: list[dict[str, object]] = []
    for period, group in work.groupby("_period", observed=True, sort=True):
        row: dict[str, object] = {
            "period": str(period),
            "n_invoices": int(len(group)),
            "n_observed": int(group["_observed"].sum()),
            "n_censored": int(group["_censored"].sum()),
        }
        row["censoring_rate"] = (
            float(row["n_censored"]) / row["n_invoices"] if row["n_invoices"] else np.nan
        )
        row.update(_quantiles(group.loc[group["_observed"], "_duration"]))
        rows.append(row)
    return pd.DataFrame(rows)


def client_profile_table(
    frame: pd.DataFrame,
    cutoff_date: pd.Timestamp,
    min_observed: int = 10,
) -> pd.DataFrame:
    """Profil de délai et dispersion intra-client, sans nom client."""
    labeled = _labeled(frame)
    _require_columns(labeled, {CLIENT_COLUMN, "invoice_date"}, "client_profile_table")
    work = labeled.copy()
    work[CLIENT_COLUMN] = work[CLIENT_COLUMN].astype("string").fillna("CLIENT_MISSING")
    work["invoice_date"] = pd.to_datetime(work["invoice_date"], errors="coerce")
    event = pd.to_numeric(work["event"], errors="coerce")
    work["_observed"] = event.eq(1) & pd.to_numeric(work["duration_days"], errors="coerce").notna()
    work["_censored"] = event.eq(0)
    work["_duration"] = pd.to_numeric(work["duration_days"], errors="coerce")

    rows: list[dict[str, object]] = []
    for client_id, group in work.groupby(CLIENT_COLUMN, dropna=False, observed=True):
        observed = group.loc[group["_observed"], "_duration"].dropna()
        row: dict[str, object] = {
            "client_id": str(client_id),
            "n_invoices": int(len(group)),
            "n_observed": int(len(observed)),
            "n_censored": int(group["_censored"].sum()),
        }
        row["censoring_rate"] = (
            float(row["n_censored"]) / row["n_invoices"] if row["n_invoices"] else np.nan
        )
        metrics = _quantiles(observed)
        row.update(metrics)
        if not observed.empty:
            row["iqr_days"] = float(observed.quantile(0.75) - observed.quantile(0.25))
            row["mad_days"] = float((observed - observed.median()).abs().median())
            row["share_duration_within_15_days"] = float((observed.abs() <= 15).mean())
        else:
            row["iqr_days"] = np.nan
            row["mad_days"] = np.nan
            row["share_duration_within_15_days"] = np.nan
        row["first_invoice_date"] = (
            group["invoice_date"].min().date().isoformat()
            if group["invoice_date"].notna().any()
            else None
        )
        row["last_invoice_date"] = (
            group["invoice_date"].max().date().isoformat()
            if group["invoice_date"].notna().any()
            else None
        )
        row["recency_days"] = (
            int((pd.Timestamp(cutoff_date) - group["invoice_date"].max()).days)
            if group["invoice_date"].notna().any()
            else None
        )
        row["reliable"] = bool(len(observed) >= min_observed)
        rows.append(row)

    result = pd.DataFrame(rows)
    if not result.empty:
        result = result.sort_values(
            ["n_observed", "n_invoices"], ascending=[False, False], kind="mergesort"
        ).reset_index(drop=True)
    return result


def exclusion_rate_table(
    targets: pd.DataFrame,
    dimensions: Sequence[str] = ("Source", CATEGORY_COLUMN),
) -> pd.DataFrame:
    """Effectifs et parts par état de cible, globalement et par dimension."""
    _require_columns(targets, {"target_state"}, "exclusion_rate_table")
    rows: list[dict[str, object]] = []

    def _append(dimension: str, value: object, subset: pd.DataFrame) -> None:
        total = float(len(subset))
        if total == 0:
            return
        counts = subset["target_state"].astype("string").value_counts()
        for state, count in counts.items():
            rows.append(
                {
                    "dimension": dimension,
                    "value": str(value),
                    "target_state": str(state),
                    "n": int(count),
                    "share_within_value": float(count) / total,
                }
            )

    _append("ALL", "ALL", targets)
    for dimension in dimensions:
        if dimension not in targets.columns:
            continue
        values = targets[dimension].astype("string").fillna("MISSING")
        for value in sorted(values.unique()):
            _append(dimension, value, targets.loc[values.eq(value)])

    result = pd.DataFrame(rows)
    if not result.empty:
        result = result.sort_values(
            ["dimension", "value", "n"], ascending=[True, True, False], kind="mergesort"
        ).reset_index(drop=True)
    return result


def _save(fig: plt.Figure, path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150, bbox_inches="tight")
    plt.close(fig)
    return path


def plot_delay_histogram(
    frame: pd.DataFrame,
    path: Path,
    display_cap_days: int = 365,
) -> Path:
    """Histogramme des délais observés, troncature d'affichage explicitée."""
    observed = _observed(frame)
    fig, ax = plt.subplots(figsize=(9, 5))
    if observed.empty:
        ax.text(0.5, 0.5, "Aucun paiement observé", ha="center", va="center")
        ax.set_axis_off()
        return _save(fig, path)

    durations = pd.to_numeric(observed["duration_days"], errors="coerce").dropna()
    clipped = durations.clip(upper=display_cap_days)
    ax.hist(clipped, bins=np.linspace(0, display_cap_days, 40), color="#3b6ea5", edgecolor="white")
    median = float(durations.median())
    ax.axvline(median, color="#c44e52", linestyle="--", linewidth=1.5, label=f"Médiane = {median:.0f} j")
    ax.set_xlabel("Délai de règlement (jours)")
    ax.set_ylabel("Nombre de factures")
    ax.set_title("Distribution des délais observés")
    n_beyond = int((durations > display_cap_days).sum())
    note = f"n = {len(durations)} factures payées"
    if n_beyond:
        note += f" · {n_beyond} au-delà de {display_cap_days} j (tronquées à l'affichage)"
    ax.text(0.99, 0.97, note, transform=ax.transAxes, ha="right", va="top", fontsize=8)
    ax.legend(loc="upper right", bbox_to_anchor=(0.99, 0.88))
    return _save(fig, path)


def plot_delay_buckets(table: pd.DataFrame, path: Path) -> Path:
    fig, ax = plt.subplots(figsize=(9, 5))
    if table.empty:
        ax.text(0.5, 0.5, "Aucune donnée", ha="center", va="center")
        ax.set_axis_off()
        return _save(fig, path)
    ax.bar(table["bucket"].astype(str), table["n"], color="#4c72b0")
    for index, row in table.iterrows():
        ax.text(index, row["n"], f"{int(row['n'])}\n{row['share']:.0%}", ha="center", va="bottom", fontsize=8)
    ax.set_xlabel("Tranche de délai (jours)")
    ax.set_ylabel("Nombre de factures")
    ax.set_title("Répartition des délais observés par tranche")
    ax.margins(y=0.18)
    return _save(fig, path)


def plot_delay_by_category(summary: pd.DataFrame, path: Path) -> Path:
    fig, ax = plt.subplots(figsize=(10, 5))
    if summary.empty:
        ax.text(0.5, 0.5, "Aucune donnée", ha="center", va="center")
        ax.set_axis_off()
        return _save(fig, path)
    view = summary.sort_values("n_observed", ascending=False)
    x = np.arange(len(view))
    values = view["median_days"].to_numpy(dtype=float)
    lower = values - view["p25_days"].to_numpy(dtype=float)
    upper = view["p75_days"].to_numpy(dtype=float) - values
    lower = np.nan_to_num(lower, nan=0.0)
    upper = np.nan_to_num(upper, nan=0.0)
    ax.bar(x, values, color="#55a868", yerr=[lower, upper], capsize=4)
    labels = [
        f"{cat}\nn={int(n)}"
        for cat, n in zip(view["revenue_category"].astype(str), view["n_observed"])
    ]
    ax.set_xticks(x)
    ax.set_xticklabels(labels, rotation=20, ha="right")
    ax.set_ylabel("Délai médian observé (jours)")
    ax.set_title("Délai médian par catégorie (barres : P25-P75)")
    ax.margins(y=0.15)
    for index, row in enumerate(view.itertuples(index=False)):
        ax.text(
            index,
            (row.p75_days if not np.isnan(row.p75_days) else row.median_days) + 3,
            f"censure {row.censoring_rate:.0%}",
            ha="center",
            va="bottom",
            fontsize=7,
        )
    return _save(fig, path)


def plot_censoring_by_category(summary: pd.DataFrame, path: Path) -> Path:
    fig, ax = plt.subplots(figsize=(10, 5))
    if summary.empty:
        ax.text(0.5, 0.5, "Aucune donnée", ha="center", va="center")
        ax.set_axis_off()
        return _save(fig, path)
    view = summary.sort_values("n_invoices", ascending=False)
    x = np.arange(len(view))
    ax.bar(x, view["censoring_rate"].fillna(0.0), color="#c44e52")
    ax.set_xticks(x)
    ax.set_xticklabels(
        [f"{c}\nn={int(n)}" for c, n in zip(view["revenue_category"].astype(str), view["n_invoices"])],
        rotation=20,
        ha="right",
    )
    ax.set_ylabel("Taux de censure")
    ax.set_ylim(0, max(0.05, float(view["censoring_rate"].fillna(0).max()) * 1.25))
    ax.set_title("Taux de censure par catégorie à la clôture")
    return _save(fig, path)


def plot_temporal_trend(summary: pd.DataFrame, path: Path) -> Path:
    fig, (ax_top, ax_bottom) = plt.subplots(
        2, 1, figsize=(10, 6), sharex=True, gridspec_kw={"height_ratios": [2, 1]}
    )
    if summary.empty:
        ax_top.text(0.5, 0.5, "Aucune donnée", ha="center", va="center")
        ax_top.set_axis_off()
        ax_bottom.set_axis_off()
        return _save(fig, path)
    x = np.arange(len(summary))
    ax_top.plot(x, summary["median_days"], marker="o", color="#3b6ea5")
    ax_top.fill_between(
        x,
        summary["p25_days"],
        summary["p75_days"],
        color="#3b6ea5",
        alpha=0.2,
        label="P25-P75",
    )
    ax_top.set_ylabel("Délai médian (jours)")
    ax_top.set_title("Évolution trimestrielle des délais observés")
    ax_top.legend(loc="upper right")
    ax_bottom.bar(x, summary["n_observed"], color="#8c8c8c")
    ax_bottom.set_ylabel("Factures payées")
    ax_bottom.set_xticks(x)
    ax_bottom.set_xticklabels(summary["period"].astype(str), rotation=45, ha="right")
    return _save(fig, path)


def plot_client_dispersion(profiles: pd.DataFrame, path: Path) -> Path:
    fig, ax = plt.subplots(figsize=(8, 5))
    reliable = profiles[profiles["reliable"].fillna(False)] if not profiles.empty else profiles
    if reliable.empty:
        ax.text(0.5, 0.5, "Aucun client avec historique suffisant", ha="center", va="center")
        ax.set_axis_off()
        return _save(fig, path)
    ax.scatter(
        reliable["n_observed"],
        reliable["mad_days"],
        s=40,
        alpha=0.75,
        color="#4c72b0",
        edgecolor="white",
    )
    ax.set_xscale("log")
    ax.set_xlabel("Nombre de paiements observés (échelle log)")
    ax.set_ylabel("MAD du délai client (jours)")
    ax.set_title(f"Dispersion intra-client (clients fiables, n={len(reliable)})")
    note = "Chaque point = un client pseudonymisé"
    ax.text(0.99, 0.97, note, transform=ax.transAxes, ha="right", va="top", fontsize=8)
    return _save(fig, path)


def figure_paths(figures_dir: Path) -> dict[str, Path]:
    return {
        "delay_histogram": figures_dir / "t4_delay_histogram.png",
        "delay_buckets": figures_dir / "t4_delay_buckets.png",
        "delay_by_category": figures_dir / "t4_delay_by_category.png",
        "censoring_by_category": figures_dir / "t4_censoring_by_category.png",
        "temporal_trend": figures_dir / "t4_delay_temporal.png",
        "client_dispersion": figures_dir / "t4_client_dispersion.png",
    }
