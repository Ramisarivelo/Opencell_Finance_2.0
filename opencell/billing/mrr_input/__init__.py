"""Domaine pur du format MRR Input 3.0, indépendant de l'UI et du stockage."""
from .calculations import calculate_mrr
from .import_excel import ImportIssue, ImportResult, import_workbook, save_as_draft
from .repository import DuplicateValueError, ImmutableVersionError, RepositoryConflict
from .schema import (CalculationIssue, CalculationResult, MRRCalculatedRow,
                     MRRInputRow, OpeningConvention, decimal_amount,
                     normalize_period)
from .sqlite_repository import SQLiteMRRRepository
from .billing_adapter import build_billing_reader, build_billing_reader_from_rows

__all__ = ["CalculationIssue", "CalculationResult", "MRRCalculatedRow",
           "MRRInputRow", "OpeningConvention", "calculate_mrr",
           "decimal_amount", "normalize_period", "SQLiteMRRRepository",
           "RepositoryConflict", "ImmutableVersionError", "DuplicateValueError",
           "ImportIssue", "ImportResult", "import_workbook", "save_as_draft"]
__all__ += ["build_billing_reader", "build_billing_reader_from_rows"]

from .impact import ImpactResult, annual_impact
__all__ += ["ImpactResult", "annual_impact"]

from .professional_services import ProfessionalServiceRow
from .import_professional_services import ProfessionalServicesImport, import_professional_services
__all__ += ["ProfessionalServiceRow", "ProfessionalServicesImport", "import_professional_services"]
