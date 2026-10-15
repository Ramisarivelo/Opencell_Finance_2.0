"""API publique du domaine Cut-off, indépendante de Streamlit."""
from .closing import closing_date_from_month, format_closing, parse_closing_month
from .journal import JournalConfig, build_fae_journal, check_balance, journal_export_allowed
from .registry import ACTIONS, ActionCutoff, action, register_renderer
from .storage import DraftError, draft_path, load_draft, save_draft
from .importer import FaeImportError, load_fae_upload
from .fae import apply_computations, compute_row, compute_totals, eligibility, round_money, to_decimal
from .aae import apply_aae, compute_row as compute_aae_row, compute_totals as compute_aae_totals
from .money import MONEY_QUANTUM
from .parsing import (InvoiceDate, clean_text, format_invoice_date,
                      normalize_label, parse_amount, parse_date,
                      parse_invoice_date, parse_rate)
from .pca import apply_pca, compute_totals as compute_pca_totals, compute_row as compute_pca_row, elapsed_days, period_days
from .cca import apply_cca, compute_totals as compute_cca_totals, compute_row as compute_cca_row, remaining_days
from .cca_validation import CcaValidationConfig, validate_cca
from .cca_journal import CCA_JOURNAL_COLUMNS, CcaJournalConfig, build_cca_journal, check_balance as check_cca_balance, journal_export_allowed as cca_journal_export_allowed
from .cca_import import CCA_SPEC, CcaImportError, reconcile as reconcile_cca, to_cca_frame
from .pca_validation import PcaValidationConfig, validate_pca
from .pca_journal import PcaJournalConfig, build_pca_journal, check_balance as check_pca_balance, journal_export_allowed as pca_journal_export_allowed
from .detection import DetectionError, DetectionResult, FieldSpec, TableSpec, detect, read_workbook
from .pca_import import PCA_SPEC, PcaImportError, reconcile, to_pca_frame
from .referentiel import load_vat_referential, normalize_client, vat_rate_for
from .schema import (
    ACCOUNT_FAE_RECEIVABLE, ACCOUNT_FAE_VAT, ALLOWED_REVENUE_ACCOUNTS,
    CALCULATED_COLUMNS, FAE_COLUMNS, JOURNAL_CODE, PNL_CATEGORY,
    empty_fae_frame, normalize_custom_column_name, normalize_custom_columns,
    PCA_COLUMNS, PCA_CALCULATED_COLUMNS, PCA_TECHNICAL_COLUMNS, PCA_ALL_COLUMNS,
    AAE_COLUMNS, AAE_CALCULATED_COLUMNS, AAE_TECHNICAL_COLUMNS, AAE_ALL_COLUMNS,
    AAE_JOURNAL_CODE, AAE_PNL_CATEGORY, ACCOUNT_AAE_RECEIVABLE, ACCOUNT_AAE_VAT,
    ALLOWED_AAE_REVENUE_ACCOUNTS, AAE_PIECE_LABEL_TEMPLATE, AAE_CLIENT_PREFIX_LENGTH,
    AAE_LABEL_SEPARATOR, AAE_EXCEL_LABEL_SEPARATOR,
    ACCOUNT_PCA, ALLOWED_PCA_REVENUE_ACCOUNTS, PCA_PIECE_LABEL_TEMPLATE,
    empty_pca_frame, pca_piece_label, pca_line_label,
    CCA_COLUMNS, CCA_CALCULATED_COLUMNS, CCA_TECHNICAL_COLUMNS, CCA_ALL_COLUMNS,
    CCA_ACCOUNT, CCA_JOURNAL_CODE, CCA_PNL_CATEGORY, CCA_PIECE_LABEL_TEMPLATE,
    CCA_EXPENSE_ACCOUNT_PATTERN, CCA_LONG_PERIOD_DAYS, CCA_MIN_INVOICE_DATE,
    CCA_FORCE_ENABLED, CCA_REJECT_NEGATIVE_HT, empty_cca_frame,
)
from .validation import ValidationConfig, ValidationResult, validate_fae
from .aae_validation import AaeValidationConfig, validate_aae
from .aae_journal import AaeJournalConfig, build_aae_journal, check_balance as check_aae_balance, journal_export_allowed as aae_journal_export_allowed
from .aae_import import AAE_SPEC, AaeImportError, to_aae_frame, reconcile as reconcile_aae

__all__ = [
    "FAE_COLUMNS", "CALCULATED_COLUMNS", "ACCOUNT_FAE_RECEIVABLE", "ACCOUNT_FAE_VAT",
    "ALLOWED_REVENUE_ACCOUNTS", "JOURNAL_CODE", "PNL_CATEGORY", "empty_fae_frame",
    "normalize_custom_column_name", "normalize_custom_columns", "closing_date_from_month",
    "parse_closing_month", "format_closing", "normalize_client", "load_vat_referential",
    "vat_rate_for", "to_decimal", "round_money", "compute_row", "apply_computations",
    "MONEY_QUANTUM", "InvoiceDate", "clean_text", "parse_amount", "parse_date", "parse_invoice_date", "format_invoice_date", "parse_rate", "normalize_label",
    "AAE_COLUMNS", "AAE_CALCULATED_COLUMNS", "AAE_TECHNICAL_COLUMNS", "AAE_ALL_COLUMNS",
    "AAE_JOURNAL_CODE", "AAE_PNL_CATEGORY", "ACCOUNT_AAE_RECEIVABLE", "ACCOUNT_AAE_VAT",
    "ALLOWED_AAE_REVENUE_ACCOUNTS", "AAE_PIECE_LABEL_TEMPLATE", "AAE_CLIENT_PREFIX_LENGTH",
    "AAE_LABEL_SEPARATOR", "AAE_EXCEL_LABEL_SEPARATOR", "empty_aae_frame",
    "PCA_COLUMNS", "PCA_CALCULATED_COLUMNS", "PCA_TECHNICAL_COLUMNS", "PCA_ALL_COLUMNS",
    "ACCOUNT_PCA", "ALLOWED_PCA_REVENUE_ACCOUNTS", "PCA_PIECE_LABEL_TEMPLATE",
    "empty_pca_frame", "pca_piece_label", "pca_line_label",
    "period_days", "elapsed_days", "compute_pca_row", "apply_pca", "compute_pca_totals",
    "PcaValidationConfig", "validate_pca",
    "PcaJournalConfig", "build_pca_journal", "check_pca_balance", "pca_journal_export_allowed",
    "FieldSpec", "TableSpec", "DetectionResult", "DetectionError", "read_workbook", "detect",
    "PCA_SPEC", "PcaImportError", "to_pca_frame", "reconcile",
    "compute_totals", "eligibility", "ValidationConfig", "ValidationResult", "validate_fae", "AaeValidationConfig", "validate_aae", "AaeJournalConfig", "build_aae_journal", "check_aae_balance", "aae_journal_export_allowed", "AAE_SPEC", "AaeImportError", "to_aae_frame", "reconcile_aae", "JournalConfig", "build_fae_journal", "check_balance", "journal_export_allowed", "ACTIONS", "ActionCutoff", "action", "register_renderer", "DraftError", "draft_path", "load_draft", "save_draft", "FaeImportError", "load_fae_upload",
    "apply_aae", "compute_aae_row", "compute_aae_totals",
    "apply_cca", "compute_cca_row", "compute_cca_totals", "remaining_days",
    "CcaValidationConfig", "validate_cca",
    "CCA_JOURNAL_COLUMNS", "CcaJournalConfig", "build_cca_journal", "check_cca_balance", "cca_journal_export_allowed",
    "CCA_SPEC", "CcaImportError", "to_cca_frame", "reconcile_cca",
    "CCA_COLUMNS", "CCA_CALCULATED_COLUMNS", "CCA_TECHNICAL_COLUMNS", "CCA_ALL_COLUMNS",
    "CCA_ACCOUNT", "CCA_JOURNAL_CODE", "CCA_PNL_CATEGORY", "CCA_PIECE_LABEL_TEMPLATE",
    "CCA_EXPENSE_ACCOUNT_PATTERN", "CCA_LONG_PERIOD_DAYS", "CCA_MIN_INVOICE_DATE",
    "CCA_FORCE_ENABLED", "CCA_REJECT_NEGATIVE_HT", "empty_cca_frame",
]

