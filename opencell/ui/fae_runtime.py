"""Recharge les dépendances FAE modifiées même sans watcher Streamlit."""
import hashlib
import importlib
from pathlib import Path

MODULES = (
    'opencell.integrations.pennylane.fae_ledger_extraction',
    'opencell.integrations.pennylane.fae_closing',
    'opencell.integrations.pennylane.fae_draft',
    'opencell.integrations.pennylane.fae_draft_validation',
    'opencell.integrations.pennylane.fae_input',
    'opencell.ui.fae_draft_view',
    'opencell.ui.fae_entries_view',
    'opencell.ui.fae_shared_state',
    'opencell.ui.pages.cut_off_fae',
    'opencell.ui.fae_ledger_view',
)
_loaded_signature = None


def load_fae_renderer():
    global _loaded_signature
    modules = [importlib.import_module(name) for name in MODULES]
    signature = hashlib.sha256(b''.join(Path(m.__file__).read_bytes() for m in modules)).hexdigest()
    if signature != _loaded_signature:
        # Ordre des dépendances : les imports de classes/fonctions sont renouvelés ensemble.
        importlib.invalidate_caches()
        for module in modules:
            importlib.reload(module)
        _loaded_signature = signature
    view = modules[-1]
    view.RUNTIME_SIGNATURE = signature
    return view.render_fae_ledger
