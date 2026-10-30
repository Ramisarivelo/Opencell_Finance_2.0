"""Configuration centralisée du module de prédiction du délai de règlement.

Références : Guide OpenCode (sous-tâche A2) et Spécification (étape T1).

Règles :
- aucun chemin personnel codé en dur (racine dérivée de ``__file__``) ;
- aucun secret ;
- toute règle métier non confirmée porte le marqueur ``OPEN_DECISION``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import pandas as pd

REPO_ROOT = Path(__file__).resolve().parents[2]

SOURCE_WORKBOOK_FILENAME = "20260930_Revenue_f20261005_a20260930.xlsx"

SHEET_REVENUE = "Revenue_database"
SHEET_QUERY = "Query1"
REQUIRED_SHEETS: tuple[str, ...] = (SHEET_REVENUE, SHEET_QUERY)

# Colonnes critiques exigées par le guide (sous-tâche D1).
CRITICAL_COLUMNS: tuple[str, ...] = (
    "Source",
    "TransType",
    "Payment status",
    "Invoice ID",
    "Invoice date",
    "Date paid",
    "Date payment expected",
    "Due date",
    "Payment terms",
    "End customer",
    "Long code",
    "Revenue category",
    "Base Amount Ex VAT",
    "Amount Inc VAT",
    "Scenario",
    "Period",
)

# Colonnes dont les fréquences sont exigées par le guide (§22, point 2).
FREQUENCY_COLUMNS: tuple[str, ...] = (
    "Source",
    "Payment status",
    "Deal status",
    "Sales status",
    "Scenario",
    "TransType",
    "Revenue category",
)

# Mapping de statut confirmé par le guide (C1) et la spécification (§2.1).
STATUS_TRUE_VALUES: frozenset[str] = frozenset({"paid", "true"})
STATUS_FALSE_VALUES: frozenset[str] = frozenset({"unpaid", "false"})

# Marqueurs texte considérés comme « valeur manquante » et non comme valeur inconnue.
# Toute autre valeur non mappée reste UNKNOWN (jamais convertie en False).
MISSING_MARKERS: frozenset[str] = frozenset(
    {"", "n/a", "na", "n.a.", "null", "none", "nan", "#n/a"}
)

DATE_COLUMNS: tuple[str, ...] = (
    "Invoice date",
    "Date paid",
    "Date payment expected",
    "Due date",
    "Period start date",
    "Period end date",
    "Accrual date",
)

# Origine Excel (1900 date system) pour les dates stockées en nombre.
EXCEL_EPOCH = "1899-12-30"
EXCEL_SERIAL_MIN = 1.0
EXCEL_SERIAL_MAX = 2958465.0  # 9999-12-31

# Bornes de plausibilité d'une date de l'affaire (audit uniquement, aucune exclusion).
PLAUSIBLE_DATE_MIN = "1900-01-01"
PLAUSIBLE_DATE_MAX = "2100-12-31"

# Clés candidates à auditer pour l'unicité (aucune n'est déclarée unique en T1).
CANDIDATE_KEYS: tuple[tuple[str, ...], ...] = (
    ("Invoice ID",),
    ("Invoice ID", "Scenario"),
    ("Source", "Invoice ID", "Scenario"),
)

# --- T2 — Grain et événements (Spécification §5.1, BR-18 à BR-21) -------------

# Sources historiques autorisées pour l'apprentissage (BR-02).
HISTORICAL_SOURCES: tuple[str, ...] = ("Legacy", "Pennylane")

# Source du périmètre de prédiction (BR-01).
FORECAST_SOURCE = "Forecast"

# Date de facturation prévue côté Forecast (D-MET-04) : Invoice date, renseignée
# sur 100 % des lignes Forecast. Due date est vide et ne doit pas être utilisée.
FORECAST_PLANNED_INVOICE_DATE_COLUMN = "Invoice date"

# TransType de l'historique exploitable (BR-02).
HISTORICAL_TRANSTYPE = "Invoice"

# Clé candidate d'événement Forecast (Spécification §5.1) : le scénario, les
# montants et la période de reconnaissance en sont exclus. Cette clé est
# AUDITÉE en T2, pas déclarée définitive (OPEN_DECISION OD-07).
FORECAST_EVENT_KEY_COLUMNS: tuple[str, ...] = (
    "Billable customer",
    "End customer",
    "Short code",
    "Long code",
    "Project",
    "Revenue category",
    "Invoice date",
    "Period start date",
    "Period end date",
)

# Clé réduite de détection de quasi-collisions (near-miss) : deux lignes qui
# partagent ce sous-ensemble mais divergent sur un champ de la clé complète
# sont signalées pour revue, jamais fusionnées automatiquement (BR-19).
FORECAST_NEAR_MISS_KEY_COLUMNS: tuple[str, ...] = (
    "Billable customer",
    "Long code",
    "Invoice date",
)

# Colonnes contrôlées pour l'invariance inter-scénarios (BR-18) : doivent être
# identiques sur tous les scénarios d'un même événement canonique.
FORECAST_INVARIANCE_COLUMNS: tuple[str, ...] = (
    "Invoice date",
    "Date payment expected",
    "Period start date",
    "Period end date",
    "Short code",
    "Long code",
)

# Champs dont l'unicité est contrôlée à l'intérieur d'un groupe historique
# Source + Invoice ID. Un conflit ne jamais masqué par un max/min (Spécification §4.2).
HISTORICAL_IDENTITY_COLUMNS: tuple[str, ...] = (
    "Invoice date",
    "Date paid",
    "Period start date",
    "Period end date",
)

# Questions métier ouvertes remontées dans les rapports (guide §20).
OPEN_QUESTIONS: tuple[str, ...] = (
    "OPEN_DECISION OD-02: Date payment expected est-elle une date théorique existante, "
    "une échéance calculée ou une date déjà prédite ?",
    "OPEN_DECISION OD-04: la colonne Sales status existe-t-elle et quelle est sa "
    "sémantique ?",
    "OPEN_DECISION OD-06: quel scénario est la référence de la prévision consolidée ?",
    "OPEN_DECISION OD-07: la clé d'événement Forecast auditée en T2 est-elle la clé "
    "canonique définitive ?",
    "OPEN_DECISION OD-08: existe-t-il un lettrage permettant d'identifier les avoirs "
    "liés à une facture ?",
    "OPEN_DECISION OD-09: les paiements historiques représentent-ils le règlement "
    "intégral de la facture ?",
    "OPEN_DECISION OD-10: quelle date de snapshot permet de simuler une prédiction "
    "historique « telle qu'on l'aurait connue » ?",
)

# Décisions métier confirmées le 24/10/2026 (voir docs/decisions.md).
CONFIRMED_DECISIONS: tuple[str, ...] = (
    "D-MET-04: la date de facturation prévue Forecast est Invoice date ; Due date "
    "est vide et ne doit pas être utilisée.",
    "D-MET-02: tous les Deal status autorisent la prédiction ; aucun filtre "
    "Deal status ne doit être ajouté.",
    "D-MET-03: la date prédite (P50 et quantiles) est identique pour tous les "
    "scénarios d'un même événement canonique.",
)


class ConfigError(ValueError):
    """Erreur de validation de la configuration."""


def validate_config(
    sheets: tuple[str, ...],
    status_true: frozenset[str],
    status_false: frozenset[str],
    candidate_keys: tuple[tuple[str, ...], ...],
    critical_columns: tuple[str, ...],
    frequency_columns: tuple[str, ...],
) -> list[str]:
    """Retourne la liste des erreurs de configuration (vide si valide)."""
    errors: list[str] = []
    if not sheets:
        errors.append("aucune feuille configurée")
    if len(set(sheets)) != len(sheets):
        errors.append("noms de feuilles en double")
    if not status_true:
        errors.append("statuts truthy vides")
    if not status_false:
        errors.append("statuts falsy vides")
    overlap = set(status_true) & set(status_false)
    if overlap:
        errors.append(f"statut ambiguë à la fois True et False: {sorted(overlap)}")
    for key in candidate_keys:
        if not key:
            errors.append("clé candidate vide")
    if not critical_columns:
        errors.append("colonnes critiques vides")
    if not frequency_columns:
        errors.append("colonnes de fréquence vides")
    dup_freq = [c for c in set(frequency_columns) if frequency_columns.count(c) > 1]
    if dup_freq:
        errors.append(f"colonnes de fréquence en double: {sorted(dup_freq)}")
    return errors


@dataclass(frozen=True)
class AuditConfig:
    """Configuration de l'audit de chargement (T1)."""

    source_path: Path = REPO_ROOT / "data" / "raw" / SOURCE_WORKBOOK_FILENAME
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    t1_dir: Path = REPO_ROOT / "data" / "t1"
    sheet_names: tuple[str, ...] = REQUIRED_SHEETS
    frequency_columns: tuple[str, ...] = FREQUENCY_COLUMNS
    critical_columns: tuple[str, ...] = CRITICAL_COLUMNS
    date_columns: tuple[str, ...] = DATE_COLUMNS
    status_true: frozenset[str] = STATUS_TRUE_VALUES
    status_false: frozenset[str] = STATUS_FALSE_VALUES
    candidate_keys: tuple[tuple[str, ...], ...] = CANDIDATE_KEYS
    write_copies: bool = True
    log_level: str = "INFO"
    open_questions: tuple[str, ...] = OPEN_QUESTIONS
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        errors = validate_config(
            sheets=self.sheet_names,
            status_true=self.status_true,
            status_false=self.status_false,
            candidate_keys=self.candidate_keys,
            critical_columns=self.critical_columns,
            frequency_columns=self.frequency_columns,
        )
        if errors:
            raise ConfigError("; ".join(errors))
        if not self.log_level.isupper():
            raise ConfigError("log_level doit être en majuscules")

    @property
    def status_mapping(self) -> dict[str, bool]:
        mapping: dict[str, bool] = {}
        for value in sorted(self.status_true):
            mapping[value] = True
        for value in sorted(self.status_false):
            mapping[value] = False
        return mapping


DEFAULT_CONFIG = AuditConfig()


@dataclass(frozen=True)
class T2Config:
    """Configuration de l'étape T2 — Grain et événements.

    L'entrée par défaut est la copie tabulaire produite par T1 (``data/t1/``),
    dont l'empreinte SHA-256 du classeur source est déjà enregistrée dans le
    rapport T1. La relecture du classeur brut reste possible via le script.
    """

    t1_csv_path: Path = REPO_ROOT / "data" / "t1" / f"{SHEET_REVENUE}.csv"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    t2_dir: Path = REPO_ROOT / "data" / "t2"
    sheet_name: str = SHEET_REVENUE
    historical_sources: tuple[str, ...] = HISTORICAL_SOURCES
    forecast_source: str = FORECAST_SOURCE
    historical_transtype: str = HISTORICAL_TRANSTYPE
    event_key_columns: tuple[str, ...] = FORECAST_EVENT_KEY_COLUMNS
    near_miss_key_columns: tuple[str, ...] = FORECAST_NEAR_MISS_KEY_COLUMNS
    invariance_columns: tuple[str, ...] = FORECAST_INVARIANCE_COLUMNS
    historical_identity_columns: tuple[str, ...] = HISTORICAL_IDENTITY_COLUMNS
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit être en majuscules")
        missing = [c for c in self.near_miss_key_columns if c not in self.event_key_columns]
        if missing:
            # near_miss doit être un sous-ensemble de la clé complète.
            raise ConfigError(
                f"near_miss_key_columns hors clé d'événement: {sorted(missing)}"
            )


DEFAULT_T2_CONFIG = T2Config()


# --- T3 — Cibles de survie (Spécification §3, §6, BR-05 à BR-09) -------------

# États de cible (Spécification §6.1, tableau des états).
TARGET_STATE_CANDIDATE = "CANDIDATE"
TARGET_STATE_CENSORED = "CENSORED"
TARGET_STATE_REVIEW = "REVIEW"
TARGET_STATE_EXCLUDED_LABEL = "EXCLUDED_LABEL"
TARGET_STATE_OUT_OF_SCOPE = "OUT_OF_SCOPE"

TARGET_STATES: tuple[str, ...] = (
    TARGET_STATE_CANDIDATE,
    TARGET_STATE_CENSORED,
    TARGET_STATE_REVIEW,
    TARGET_STATE_EXCLUDED_LABEL,
    TARGET_STATE_OUT_OF_SCOPE,
)

# Clôture par défaut : dernier jour du mois de la date d'arrêté du classeur
# source (20260930). Paramètre YYYY-MM, jamais codé en dur dans les calculs.
DEFAULT_T3_CUTOFF = "2026-09"

# Coupes utilisées pour le contrôle de sensibilité des règles de censure
# (T3 acceptance : « règles de censure testées »). T5 utilisera un
# protocole rolling complet.
T3_CENSORING_SENSITIVITY_CUTOFFS: tuple[str, ...] = ("2025-09", "2026-03", "2026-09")


@dataclass(frozen=True)
class T3Config:
    """Configuration de l'étape T3 — Cibles de survie.

    L'entrée par défaut est la copie tabulaire T1. La table canonique T2 est
    reconstruite par ``grain.build_canonical_invoices`` (pipeline
    reproductible depuis les sources brutes).
    """

    t1_csv_path: Path = REPO_ROOT / "data" / "t1" / f"{SHEET_REVENUE}.csv"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    t3_dir: Path = REPO_ROOT / "data" / "t3"
    cutoff: str = DEFAULT_T3_CUTOFF
    sensitivity_cutoffs: tuple[str, ...] = T3_CENSORING_SENSITIVITY_CUTOFFS
    historical_sources: tuple[str, ...] = HISTORICAL_SOURCES
    historical_transtype: str = HISTORICAL_TRANSTYPE
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit être en majuscules")
        _validate_cutoff(self.cutoff)
        for extra in self.sensitivity_cutoffs:
            _validate_cutoff(extra)


def _validate_cutoff(cutoff: str) -> None:
    """Valide le format YYYY-MM d'une clôture."""
    import re

    if not re.fullmatch(r"\d{4}-\d{2}", str(cutoff)):
        raise ConfigError(f"cutoff invalide (attendu YYYY-MM): {cutoff!r}")
    month = int(str(cutoff)[5:7])
    if not 1 <= month <= 12:
        raise ConfigError(f"mois de cutoff hors borne 01-12: {cutoff!r}")


DEFAULT_T3_CONFIG = T3Config()


# --- T4 — EDA et baselines (Spécification étape T4, guide §I) ----------------

# Origine d'entraînement du holdout exploratoire T4. Ce n'est PAS le protocole
# temporel gelé de T5 : les scores T4 servent à caractériser les références et
# ne doivent pas être utilisés pour une sélection finale de modèle.
DEFAULT_T4_CUTOFF = DEFAULT_T3_CUTOFF
DEFAULT_T4_TRAIN_END = "2025-12"

# Seuils provisoires de support historique. Ils sont testés par sensibilité
# dans T4 ; aucun seuil n'est déclaré définitif sans validation T5/T12.
T4_MIN_CLIENT_HISTORY = 5
T4_MIN_CATEGORY_HISTORY = 10
T4_MIN_GROUP_OBSERVED = 10
T4_CLIENT_HISTORY_THRESHOLDS: tuple[int, ...] = (1, 3, 5, 10, 20)

T4_DELAY_BUCKETS: tuple[str, ...] = (
    "0-15",
    "16-30",
    "31-60",
    "61-90",
    "91-180",
    ">180",
)


@dataclass(frozen=True)
class T4Config:
    """Configuration de l'étape T4 — EDA et baselines.

    ``train_end`` définit un holdout chronologique exploratoire :
    l'entraînement des médianes ne voit que les factures émises au plus tard à
    ``train_end`` et réglées au plus tard à cette même date ; le test porte sur
    les factures émises strictement après ``train_end`` et présentes à
    ``cutoff``. T5 remplacera ce dispositif par le protocole temporel gelé.
    """

    t1_csv_path: Path = REPO_ROOT / "data" / "t1" / f"{SHEET_REVENUE}.csv"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    t4_dir: Path = REPO_ROOT / "data" / "t4"
    figures_dir: Path = REPO_ROOT / "data" / "reports" / "eda" / "t4_figures"
    cutoff: str = DEFAULT_T4_CUTOFF
    train_end: str = DEFAULT_T4_TRAIN_END
    min_client_history: int = T4_MIN_CLIENT_HISTORY
    min_category_history: int = T4_MIN_CATEGORY_HISTORY
    min_group_observed: int = T4_MIN_GROUP_OBSERVED
    client_history_thresholds: tuple[int, ...] = T4_CLIENT_HISTORY_THRESHOLDS
    delay_buckets: tuple[str, ...] = T4_DELAY_BUCKETS
    historical_sources: tuple[str, ...] = HISTORICAL_SOURCES
    historical_transtype: str = HISTORICAL_TRANSTYPE
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit être en majuscules")
        _validate_cutoff(self.cutoff)
        _validate_cutoff(self.train_end)
        if str(self.train_end) >= str(self.cutoff):
            raise ConfigError(
                f"train_end ({self.train_end}) doit être strictement antérieur "
                f"à cutoff ({self.cutoff})"
            )
        if self.min_client_history < 1:
            raise ConfigError("min_client_history doit être >= 1")
        if self.min_category_history < 1:
            raise ConfigError("min_category_history doit être >= 1")
        if self.min_group_observed < 1:
            raise ConfigError("min_group_observed doit être >= 1")
        if not self.client_history_thresholds:
            raise ConfigError("client_history_thresholds est vide")
        if any(t < 1 for t in self.client_history_thresholds):
            raise ConfigError("les seuils d'historique client doivent être >= 1")
        if len(set(self.client_history_thresholds)) != len(
            self.client_history_thresholds
        ):
            raise ConfigError("seuils d'historique client en double")
        if not self.delay_buckets:
            raise ConfigError("delay_buckets est vide")


DEFAULT_T4_CONFIG = T4Config()


# --- T5 — Validation temporelle (Spécification étape T5, guide §L1) ---------

# Protocole gelé T5 : trois blocs temporels disjoints. Le bloc de sélection
# contient deux plis internes (train extensif -> validation de l'année suivante) ;
# la calibration et le test final sont des blocs séparés, jamais utilisés pour
# sélectionner un modèle ou un seuil.
DEFAULT_T5_PROTOCOL_ID = "T5-TEMPORAL-V1"
DEFAULT_T5_SELECTION_START = "2015-01-01"
DEFAULT_T5_SELECTION_END = "2024-12-31"
DEFAULT_T5_CALIBRATION_START = "2025-01-01"
DEFAULT_T5_CALIBRATION_END = "2025-12-31"
DEFAULT_T5_TEST_START = "2026-01-01"
DEFAULT_T5_TEST_END = "2026-09-30"

# (fold_id, train_end, validation_start, validation_end). Le train commence à
# DEFAULT_T5_SELECTION_START et s'étend jusqu'à train_end inclus.
T5_SELECTION_FOLDS: tuple[tuple[str, str, str, str], ...] = (
    ("S1", "2022-12-31", "2023-01-01", "2023-12-31"),
    ("S2", "2023-12-31", "2024-01-01", "2024-12-31"),
)

T5_MIN_TRAIN_OBSERVED = 50
T5_MIN_EVAL_OBSERVED = 20
T5_MIN_EVAL_CLIENTS = 5


@dataclass(frozen=True)
class T5Config:
    """Configuration de l'étape T5 — Validation temporelle gelée.

    Les partitions sont assignées par date de facture canonique. Chaque
    partition reçoit ses cibles recalculées à sa propre date de clôture, de
    sorte qu'aucun paiement postérieur à l'origine d'entraînement ne soit
    révélé au train.
    """

    canonical_csv_path: Path = REPO_ROOT / "data" / "t3" / "canonical_with_status.csv"
    t1_csv_path: Path = REPO_ROOT / "data" / "t1" / f"{SHEET_REVENUE}.csv"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    t5_dir: Path = REPO_ROOT / "data" / "t5"
    source_audit_json: Path = REPO_ROOT / "data" / "reports" / "eda" / "audit_t1_report.json"
    protocol_id: str = DEFAULT_T5_PROTOCOL_ID
    selection_start: str = DEFAULT_T5_SELECTION_START
    selection_end: str = DEFAULT_T5_SELECTION_END
    calibration_start: str = DEFAULT_T5_CALIBRATION_START
    calibration_end: str = DEFAULT_T5_CALIBRATION_END
    test_start: str = DEFAULT_T5_TEST_START
    test_end: str = DEFAULT_T5_TEST_END
    selection_folds: tuple[tuple[str, str, str, str], ...] = T5_SELECTION_FOLDS
    min_train_observed: int = T5_MIN_TRAIN_OBSERVED
    min_eval_observed: int = T5_MIN_EVAL_OBSERVED
    min_eval_clients: int = T5_MIN_EVAL_CLIENTS
    historical_sources: tuple[str, ...] = HISTORICAL_SOURCES
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit être en majuscules")
        dates = {
            "selection_start": self.selection_start,
            "selection_end": self.selection_end,
            "calibration_start": self.calibration_start,
            "calibration_end": self.calibration_end,
            "test_start": self.test_start,
            "test_end": self.test_end,
        }
        parsed = {name: pd.Timestamp(value) for name, value in dates.items()}
        if parsed["selection_start"] > parsed["selection_end"]:
            raise ConfigError("selection_start doit précéder selection_end")
        if parsed["selection_end"] >= parsed["calibration_start"]:
            raise ConfigError("les blocs sélection et calibration doivent être disjoints")
        if parsed["calibration_end"] >= parsed["test_start"]:
            raise ConfigError("les blocs calibration et test doivent être disjoints")
        if parsed["selection_start"] < pd.Timestamp("1900-01-01"):
            raise ConfigError("selection_start hors bornes de plausibilité")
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
            raise ConfigError("les seuils de support observé doivent être >= 1")
        if self.min_eval_clients < 1:
            raise ConfigError("min_eval_clients doit être >= 1")


DEFAULT_T5_CONFIG = T5Config()

# --- T6 — Features as-of (Spécification étape T6, guide §H) ------------------

T6_FEATURE_VERSION = "T6-FEATURES-V1"
T6_RECENT_WINDOW_DAYS = 365
T6_LATE_THRESHOLD_DAYS = 30
T6_LEAKAGE_PIVOT_DATE = "2024-12-31"


@dataclass(frozen=True)
class T6Config:
    """Configuration de l'étape T6 — dictionnaire et jeux de features.

    Les features de comportement client sont calculées à la veille de la date
    de facture de chaque facture cible. Le pivot de contrôle anti-fuite sert à
    vérifier qu'une modification des paiements postérieurs ne change aucune
    feature antérieure.
    """

    t1_csv_path: Path = REPO_ROOT / "data" / "t1" / f"{SHEET_REVENUE}.csv"
    canonical_csv_path: Path = REPO_ROOT / "data" / "t3" / "canonical_with_status.csv"
    assignments_csv_path: Path = REPO_ROOT / "data" / "t5" / "t5_partition_assignments.csv"
    t6_dir: Path = REPO_ROOT / "data" / "t6"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    feature_version: str = T6_FEATURE_VERSION
    recent_window_days: int = T6_RECENT_WINDOW_DAYS
    late_threshold_days: int = T6_LATE_THRESHOLD_DAYS
    leakage_pivot_date: str = T6_LEAKAGE_PIVOT_DATE
    historical_sources: tuple[str, ...] = HISTORICAL_SOURCES
    historical_transtype: str = HISTORICAL_TRANSTYPE
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit être en majuscules")
        if not self.feature_version.strip():
            raise ConfigError("feature_version est vide")
        if self.recent_window_days < 1:
            raise ConfigError("recent_window_days doit être >= 1")
        if self.late_threshold_days < 0:
            raise ConfigError("late_threshold_days doit être >= 0")
        pd.Timestamp(self.leakage_pivot_date)


DEFAULT_T6_CONFIG = T6Config()


# --- T7 - Kaplan-Meier (Specification etape T7, guide J1) --------------------

T7_KM_VERSION = "T7-KAPLAN-MEIER-V1"
T7_QUANTILES: tuple[float, ...] = (0.10, 0.50, 0.90)
T7_MIN_GLOBAL_OBSERVATIONS = 20
T7_MIN_GLOBAL_EVENTS = 20
T7_MIN_CATEGORY_OBSERVATIONS = 20
T7_MIN_CATEGORY_EVENTS = 10
T7_MIN_CLIENT_OBSERVATIONS = 10
T7_MIN_CLIENT_EVENTS = 5
T7_CONFIDENCE_LEVEL = 0.95
T7_DEVELOPMENT_BLOCKS: tuple[str, ...] = ("selection", "calibration")


@dataclass(frozen=True)
class T7Config:
    """Configuration de l'etape T7 - estimateur Kaplan-Meier.

    Les seuils de support sont des garde-fous provisoires, fixes avant toute
    lecture du test final. Le test 2026 est exclu des partitions de developpement
    et ne doit pas servir a choisir une methode ou un seuil.
    """

    t6_dataset_csv_path: Path = REPO_ROOT / "data" / "t6" / "t6_features_by_partition.csv"
    t7_dir: Path = REPO_ROOT / "data" / "t7"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    figures_dir: Path = REPO_ROOT / "data" / "reports" / "eda" / "t7_figures"
    km_version: str = T7_KM_VERSION
    quantiles: tuple[float, ...] = T7_QUANTILES
    confidence_level: float = T7_CONFIDENCE_LEVEL
    development_blocks: tuple[str, ...] = T7_DEVELOPMENT_BLOCKS
    min_global_observations: int = T7_MIN_GLOBAL_OBSERVATIONS
    min_global_events: int = T7_MIN_GLOBAL_EVENTS
    min_category_observations: int = T7_MIN_CATEGORY_OBSERVATIONS
    min_category_events: int = T7_MIN_CATEGORY_EVENTS
    min_client_observations: int = T7_MIN_CLIENT_OBSERVATIONS
    min_client_events: int = T7_MIN_CLIENT_EVENTS
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit etre en majuscules")
        if not self.km_version.strip():
            raise ConfigError("km_version est vide")
        if not self.quantiles:
            raise ConfigError("quantiles est vide")
        if len(set(self.quantiles)) != len(self.quantiles):
            raise ConfigError("quantiles en double")
        if any(not 0 < q < 1 for q in self.quantiles):
            raise ConfigError("chaque quantile doit etre strictement entre 0 et 1")
        if set(self.quantiles) != {0.10, 0.50, 0.90}:
            raise ConfigError("T7 requiert exactement les quantiles P10, P50 et P90")
        if not 0 < self.confidence_level < 1:
            raise ConfigError("confidence_level doit etre strictement entre 0 et 1")
        if not self.development_blocks:
            raise ConfigError("development_blocks est vide")
        allowed = {"selection", "calibration"}
        unexpected = sorted(set(self.development_blocks) - allowed)
        if unexpected:
            raise ConfigError(
                f"blocs de developpement non autorises (test interdit): {unexpected}"
            )
        thresholds = {
            "min_global_observations": self.min_global_observations,
            "min_global_events": self.min_global_events,
            "min_category_observations": self.min_category_observations,
            "min_category_events": self.min_category_events,
            "min_client_observations": self.min_client_observations,
            "min_client_events": self.min_client_events,
        }
        for name, value in thresholds.items():
            if value < 1:
                raise ConfigError(f"{name} doit etre >= 1")


DEFAULT_T7_CONFIG = T7Config()


# --- T8 - Cox penalise (Specification etape T8, guide J2) --------------------

T8_COX_VERSION = "T8-COX-PH-V1"
T8_PENALTY = 1.0
T8_MAX_ITER = 100
T8_TOLERANCE = 1e-7
T8_MIN_CATEGORY_COUNT = 30
T8_MIN_TRAIN_EVENTS = 50
T8_PH_ALPHA = 0.05
T8_DEVELOPMENT_BLOCKS: tuple[str, ...] = T7_DEVELOPMENT_BLOCKS
T8_QUANTILES: tuple[float, ...] = T7_QUANTILES
T8_CONFIDENCE_LEVEL = T7_CONFIDENCE_LEVEL

# Variables numeriques de la matrice Cox : uniquement des champs as-of de T6.
T8_NUMERIC_FEATURES: tuple[str, ...] = (
    "history_available",
    "client_n_prior_invoices",
    "client_n_prior_observed",
    "client_n_prior_open",
    "client_prior_observed_ratio",
    "client_prior_median_delay",
    "client_prior_mean_delay",
    "client_prior_p90_delay",
    "client_prior_std_delay",
    "client_prior_share_late_30",
    "client_prior_last_delay",
    "client_prior_recent_median_delay",
    "client_prior_delay_trend",
    "client_prior_n_categories",
    "client_tenure_days",
    "category_n_prior_observed",
    "category_prior_median_delay",
    "invoice_month",
    "invoice_quarter",
    "invoice_weekday",
    "invoice_day_of_month",
    "invoice_month_index",
)

# Categorielle incluses dans le Cox primaire. `client_id` est exclu (deja
# resume par l'historique client, et Kaplan-Meier reste l'estimateur client),
# `revenue_sub_category` est exclu (tres incomplet : ~52 % de valeurs nulles),
# `code_prefix` est exclu car parfaitement colineaire avec `revenue_category`
# sur les trains de developpement (|r| = 1,0 constate avant le test 2026).
T8_CATEGORICAL_FEATURES: tuple[str, ...] = (
    "revenue_category",
    "project",
)

# Champs formellement interdits comme predicteurs de date (BR-09, tableau 9).
T8_FORBIDDEN_FEATURES: frozenset[str] = frozenset(
    {
        "date_paid",
        "duration_days",
        "event",
        "date_payment_expected",
        "Date paid",
        "Date payment expected",
        "Payment status",
        "Scenario",
        "Base Amount Ex VAT",
        "Amount Inc VAT",
        "amounts",
        "collections_vatar",
        "payment_terms",
    }
)


@dataclass(frozen=True)
class T8Config:
    """Configuration de l'etape T8 - Cox penalise.

    Le test final 2026 est exclu des partitions de developpement. Le modele
    Cox ne remplace aucune reference en T8 : il est evalue sur les memes
    lignes que Kaplan-Meier et les medianes (T11/T12 trancheront).
    """

    t6_dataset_csv_path: Path = REPO_ROOT / "data" / "t6" / "t6_features_by_partition.csv"
    t8_dir: Path = REPO_ROOT / "data" / "t8"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    figures_dir: Path = REPO_ROOT / "data" / "reports" / "eda" / "t8_figures"
    cox_version: str = T8_COX_VERSION
    penalty: float = T8_PENALTY
    max_iter: int = T8_MAX_ITER
    tolerance: float = T8_TOLERANCE
    min_category_count: int = T8_MIN_CATEGORY_COUNT
    min_train_events: int = T8_MIN_TRAIN_EVENTS
    ph_alpha: float = T8_PH_ALPHA
    quantiles: tuple[float, ...] = T8_QUANTILES
    confidence_level: float = T8_CONFIDENCE_LEVEL
    development_blocks: tuple[str, ...] = T8_DEVELOPMENT_BLOCKS
    numeric_features: tuple[str, ...] = T8_NUMERIC_FEATURES
    categorical_features: tuple[str, ...] = T8_CATEGORICAL_FEATURES
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit etre en majuscules")
        if not self.cox_version.strip():
            raise ConfigError("cox_version est vide")
        if self.penalty < 0:
            raise ConfigError("penalty doit etre >= 0")
        if self.max_iter < 1:
            raise ConfigError("max_iter doit etre >= 1")
        if self.tolerance <= 0:
            raise ConfigError("tolerance doit etre > 0")
        if self.min_category_count < 1:
            raise ConfigError("min_category_count doit etre >= 1")
        if self.min_train_events < 1:
            raise ConfigError("min_train_events doit etre >= 1")
        if not 0 < self.ph_alpha < 1:
            raise ConfigError("ph_alpha doit etre strictement entre 0 et 1")
        if not 0 < self.confidence_level < 1:
            raise ConfigError("confidence_level doit etre strictement entre 0 et 1")
        if not self.quantiles:
            raise ConfigError("quantiles est vide")
        if len(set(self.quantiles)) != len(self.quantiles):
            raise ConfigError("quantiles en double")
        if any(not 0 < q < 1 for q in self.quantiles):
            raise ConfigError("chaque quantile doit etre strictement entre 0 et 1")
        if not self.development_blocks:
            raise ConfigError("development_blocks est vide")
        unexpected = sorted(set(self.development_blocks) - {"selection", "calibration"})
        if unexpected:
            raise ConfigError(
                f"blocs de developpement non autorises (test interdit): {unexpected}"
            )
        features = set(self.numeric_features) | set(self.categorical_features)
        forbidden = sorted(features & T8_FORBIDDEN_FEATURES)
        if forbidden:
            raise ConfigError(f"features interdites dans le Cox: {forbidden}")
        if not features:
            raise ConfigError("aucune feature Cox configuree")
        if len(set(self.numeric_features)) != len(self.numeric_features):
            raise ConfigError("features numeriques en double")
        if len(set(self.categorical_features)) != len(self.categorical_features):
            raise ConfigError("features categorielles en double")
        overlap = set(self.numeric_features) & set(self.categorical_features)
        if overlap:
            raise ConfigError(f"features a la fois numeriques et categorielles: {sorted(overlap)}")


DEFAULT_T8_CONFIG = T8Config()


# --- T9 - Random Survival Forest challenger (Specification etape T9) ---------

T9_RSF_VERSION = "T9-RSF-V1"
T9_N_TREES = 50
T9_MAX_DEPTH = 9
T9_MIN_LEAF = 20
T9_MIN_NODE_EVENTS = 8
T9_MAX_FEATURES = 5
T9_N_SPLIT_POINTS = 6
T9_MIN_CATEGORY_COUNT = 30
T9_MIN_TRAIN_EVENTS = 50
T9_RANDOM_SEED = 20261024
T9_QUANTILES: tuple[float, ...] = T7_QUANTILES
T9_DEVELOPMENT_BLOCKS: tuple[str, ...] = T7_DEVELOPMENT_BLOCKS
T9_NUMERIC_FEATURES: tuple[str, ...] = T8_NUMERIC_FEATURES
T9_CATEGORICAL_FEATURES: tuple[str, ...] = T8_CATEGORICAL_FEATURES

# Memes exclusions que T8 : aucune cible, aucun montant, aucun statut ni
# variable posterieure a la cloture ne peut entrer dans la foret.
T9_FORBIDDEN_FEATURES: frozenset[str] = T8_FORBIDDEN_FEATURES


@dataclass(frozen=True)
class T9Config:
    """Configuration de l'etape T9 - Random Survival Forest challenger.

    Les hyperparametres sont fixes a priori, avant toute lecture du test 2026.
    Le RSF est un challenger : il ne remplace ni Kaplan-Meier ni les medianes
    en T9 et ne fait l'objet d'aucune recherche de grille sur les validations.
    """

    t6_dataset_csv_path: Path = REPO_ROOT / "data" / "t6" / "t6_features_by_partition.csv"
    t8_predictions_csv_path: Path = REPO_ROOT / "data" / "t8" / "t8_cox_predictions_dev.csv"
    t9_dir: Path = REPO_ROOT / "data" / "t9"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    figures_dir: Path = REPO_ROOT / "data" / "reports" / "eda" / "t9_figures"
    rsf_version: str = T9_RSF_VERSION
    n_trees: int = T9_N_TREES
    max_depth: int = T9_MAX_DEPTH
    min_leaf: int = T9_MIN_LEAF
    min_node_events: int = T9_MIN_NODE_EVENTS
    max_features: int = T9_MAX_FEATURES
    n_split_points: int = T9_N_SPLIT_POINTS
    min_category_count: int = T9_MIN_CATEGORY_COUNT
    min_train_events: int = T9_MIN_TRAIN_EVENTS
    random_seed: int = T9_RANDOM_SEED
    quantiles: tuple[float, ...] = T9_QUANTILES
    development_blocks: tuple[str, ...] = T9_DEVELOPMENT_BLOCKS
    numeric_features: tuple[str, ...] = T9_NUMERIC_FEATURES
    categorical_features: tuple[str, ...] = T9_CATEGORICAL_FEATURES
    log_level: str = "INFO"
    modeling_performed: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit etre en majuscules")
        if not self.rsf_version.strip():
            raise ConfigError("rsf_version est vide")
        if self.n_trees < 1:
            raise ConfigError("n_trees doit etre >= 1")
        if self.max_depth < 1:
            raise ConfigError("max_depth doit etre >= 1")
        if self.min_leaf < 2:
            raise ConfigError("min_leaf doit etre >= 2")
        if self.min_node_events < 1:
            raise ConfigError("min_node_events doit etre >= 1")
        if self.min_node_events > self.min_leaf:
            raise ConfigError("min_node_events ne peut pas depasser min_leaf")
        if self.max_features < 1:
            raise ConfigError("max_features doit etre >= 1")
        if self.n_split_points < 1:
            raise ConfigError("n_split_points doit etre >= 1")
        if self.min_category_count < 1:
            raise ConfigError("min_category_count doit etre >= 1")
        if self.min_train_events < 1:
            raise ConfigError("min_train_events doit etre >= 1")
        if self.random_seed < 0:
            raise ConfigError("random_seed doit etre >= 0")
        if not self.quantiles:
            raise ConfigError("quantiles est vide")
        if len(set(self.quantiles)) != len(self.quantiles):
            raise ConfigError("quantiles en double")
        if any(not 0 < q < 1 for q in self.quantiles):
            raise ConfigError("chaque quantile doit etre strictement entre 0 et 1")
        if not self.development_blocks:
            raise ConfigError("development_blocks est vide")
        unexpected = sorted(set(self.development_blocks) - {"selection", "calibration"})
        if unexpected:
            raise ConfigError(
                f"blocs de developpement non autorises (test interdit): {unexpected}"
            )
        features = set(self.numeric_features) | set(self.categorical_features)
        forbidden = sorted(features & T9_FORBIDDEN_FEATURES)
        if forbidden:
            raise ConfigError(f"features interdites dans le RSF: {forbidden}")
        if not features:
            raise ConfigError("aucune feature RSF configuree")
        if len(set(self.numeric_features)) != len(self.numeric_features):
            raise ConfigError("features numeriques en double")
        if len(set(self.categorical_features)) != len(self.categorical_features):
            raise ConfigError("features categorielles en double")
        overlap = set(self.numeric_features) & set(self.categorical_features)
        if overlap:
            raise ConfigError(
                f"features a la fois numeriques et categorielles: {sorted(overlap)}"
            )


DEFAULT_T9_CONFIG = T9Config()

# --- T10 - Intervalles et calibration P10-P90 (Specification etape T10) ------

T10_INTERVAL_VERSION = "T10-INTERVALS-V1"
T10_NOMINAL_COVERAGE = 0.80
T10_MIN_CALIBRATION_OBSERVATIONS = 100
T10_COVERAGE_LOWER_BOUND = 0.75
T10_COVERAGE_UPPER_BOUND = 0.85
T10_PROFILE_MIN_OBSERVATIONS = 20
T10_CALIBRATION_BLOCK = "selection"
T10_EVALUATION_BLOCK = "calibration"


@dataclass(frozen=True)
class T10Config:
    """Configuration de l'etape T10 - intervalles et calibration.

    La calibration est ajustee sur le bloc de selection et evaluee sur la
    calibration 2025. Le test final 2026 reste interdit.
    """

    t9_predictions_csv_path: Path = REPO_ROOT / "data" / "t9" / "t9_rsf_predictions_dev.csv"
    t8_predictions_csv_path: Path = REPO_ROOT / "data" / "t8" / "t8_cox_predictions_dev.csv"
    t9_fits_csv_path: Path = REPO_ROOT / "data" / "t9" / "t9_rsf_fits.csv"
    t10_dir: Path = REPO_ROOT / "data" / "t10"
    reports_dir: Path = REPO_ROOT / "data" / "reports" / "eda"
    figures_dir: Path = REPO_ROOT / "data" / "reports" / "eda" / "t10_figures"
    interval_version: str = T10_INTERVAL_VERSION
    nominal_coverage: float = T10_NOMINAL_COVERAGE
    min_calibration_observations: int = T10_MIN_CALIBRATION_OBSERVATIONS
    coverage_lower_bound: float = T10_COVERAGE_LOWER_BOUND
    coverage_upper_bound: float = T10_COVERAGE_UPPER_BOUND
    profile_min_observations: int = T10_PROFILE_MIN_OBSERVATIONS
    calibration_block: str = T10_CALIBRATION_BLOCK
    evaluation_block: str = T10_EVALUATION_BLOCK
    log_level: str = "INFO"

    def __post_init__(self) -> None:
        if not self.log_level.isupper():
            raise ConfigError("log_level doit etre en majuscules")
        if not self.interval_version.strip():
            raise ConfigError("interval_version est vide")
        if not 0 < self.nominal_coverage < 1:
            raise ConfigError("nominal_coverage doit etre strictement entre 0 et 1")
        if self.min_calibration_observations < 1:
            raise ConfigError("min_calibration_observations doit etre >= 1")
        if not 0 < self.coverage_lower_bound < self.coverage_upper_bound < 1:
            raise ConfigError("bornes de couverture invalides")
        if self.profile_min_observations < 1:
            raise ConfigError("profile_min_observations doit etre >= 1")
        if self.calibration_block != "selection":
            raise ConfigError("la calibration T10 doit utiliser le bloc selection")
        if self.evaluation_block != "calibration":
            raise ConfigError("l'evaluation T10 doit utiliser le bloc calibration")
        if self.calibration_block == "test" or self.evaluation_block == "test":
            raise ConfigError("le test final 2026 est interdit en T10")


DEFAULT_T10_CONFIG = T10Config()

