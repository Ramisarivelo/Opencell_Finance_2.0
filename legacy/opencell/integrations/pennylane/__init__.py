"""Intégration Pennylane.

La tâche 1 fournit uniquement le socle de configuration sécurisé. Les appels
HTTP et les écritures comptables seront ajoutés dans les tâches suivantes.
"""

from .cutoff_config import CutoffPennylaneConfig, CUTOFF_MODULES, EXTORNE_MODES
from .auth import PennylaneSettings, load_settings
from .client import PennylaneClient
from .extractor import PennylaneExtractor
from .mapper import map_documents
from .processor import process_cutoff
from .generation import AccountingGenerationResult, generate_accounting_entry
from .idempotency import IdempotencyRegistry, idempotency_key
from .exporter import PennylaneExporter
from .updater import PennylaneUpdater
from .conflicts import ConflictRecord, make_conflict, resolve_conflict
from .cancellation import CancellationService
from .sync_report import SyncError, SyncReport
from .archive import ArchiveResult, ArchiveSecurityError, PennylaneArchiver
from .reconciliation import PublicationAudit, reconcile_publication
from .production import ProductionChecklist, assert_production_ready

__all__ = ["CutoffPennylaneConfig", "CUTOFF_MODULES", "EXTORNE_MODES", "PennylaneSettings", "PennylaneClient", "PennylaneExtractor", "PennylaneExporter", "PennylaneUpdater", "ConflictRecord", "make_conflict", "resolve_conflict", "CancellationService", "SyncError", "SyncReport", "ArchiveResult", "ArchiveSecurityError", "PennylaneArchiver", "load_settings", "map_documents", "process_cutoff", "AccountingGenerationResult", "generate_accounting_entry", "IdempotencyRegistry", "idempotency_key", "PublicationAudit", "reconcile_publication", "ProductionChecklist", "assert_production_ready"]


