import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import unittest
from opencell.ui import fae_runtime


class FaeRuntimeTests(unittest.TestCase):
    def test_reload_old_imports_once_then_on_change(self):
        with tempfile.TemporaryDirectory() as folder:
            modules=[]
            for i,name in enumerate(fae_runtime.MODULES):
                path=Path(folder)/f'{i}.py'; path.write_text('version1')
                modules.append(SimpleNamespace(__file__=str(path),render_fae_ledger='old'))
            by_name=dict(zip(fae_runtime.MODULES,modules))
            def reload(module):
                module.render_fae_ledger='new'
                return module
            with patch.object(fae_runtime,'_loaded_signature',None), \
                 patch.object(fae_runtime.importlib,'import_module',side_effect=by_name.get), \
                 patch.object(fae_runtime.importlib,'reload',side_effect=reload) as reloader:
                self.assertEqual(fae_runtime.load_fae_renderer(),'new')
                first=modules[-1].RUNTIME_SIGNATURE
                self.assertEqual(reloader.call_count,len(modules))
                fae_runtime.load_fae_renderer()
                self.assertEqual(reloader.call_count,len(modules))
                Path(modules[0].__file__).write_text('version2')
                fae_runtime.load_fae_renderer()
                self.assertNotEqual(first,modules[-1].RUNTIME_SIGNATURE)
                self.assertEqual(reloader.call_count,2*len(modules))
