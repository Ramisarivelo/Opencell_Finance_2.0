"""Tests du parcours d’import PCA et de sa zone de transit."""
import unittest
import os
from datetime import date
from decimal import Decimal
from pathlib import Path
import pandas as pd
from streamlit.testing.v1 import AppTest
from opencell.cutoff.detection import detect
from opencell.cutoff.pca_import import PCA_SPEC, to_pca_frame
from opencell.cutoff.pca import apply_pca, compute_totals
from opencell.cutoff.pca_validation import validate_pca
from opencell.ui.pages.cut_off_pca import merge_pca_frames, _mapping_from_choices

CONTENT = "Client;N° facture;Montant HT;Code analytique;Date début;Date fin;Compte\nClient A;FAE;100;ABC-FR-XXX;2026-01-01;2026-12-31;706\n".encode()
SCRIPT = """
from datetime import date
from opencell.ui.pages.cut_off_pca import render_pca
render_pca(date(2026,8,31))
"""

class UploadTests(unittest.TestCase):
    def test_merge_preserves_duplicates_and_custom_columns(self):
        raw = to_pca_frame(detect(CONTENT, 'pca.csv', PCA_SPEC))
        original = raw.assign(Commentaire='note')
        added = merge_pca_frames(original, raw, 'Ajouter')
        self.assertEqual(len(added), 2)
        self.assertEqual(added.iloc[0]['Commentaire'], 'note')
        self.assertTrue(validate_pca(added, date(2026,8,31)).has_blocking)
        self.assertEqual(len(merge_pca_frames(original, raw, 'Remplacer')), 1)
        self.assertEqual(len(original), 1)

    def test_manual_mapping_repairs_missing_end(self):
        content = CONTENT.replace(b'Date fin', b'Expiration')
        detection = detect(content, 'pca.csv', PCA_SPEC)
        choices = {key:item.column_name for key,item in detection.mapping.items()}
        choices['date_fin'] = 'Expiration'
        repaired = _mapping_from_choices(detection, choices)
        self.assertEqual(repaired.status, 'pret')
        self.assertEqual(to_pca_frame(repaired).iloc[0]['Date fin'], date(2026,12,31))
        self.assertEqual(detection.status, 'mapping_incomplet')

    def test_streamlit_transit_confirmation_and_no_rerun_loop(self):
        # Le dépôt contient parfois un brouillon PCA de démonstration. Le test
        # doit vérifier le transit importé dans un espace isolé, sans dépendre
        # de ce fichier utilisateur persistant.
        # Répertoire volontairement inexistant : aucun brouillon persistant ne
        # peut influencer l'état initial et Streamlit ne garde aucun verrou.
        os.environ["OPENCELL_CUTOFF_DRAFT_DIR"] = str(Path.cwd() / ".missing-test-pca-drafts")
        app = AppTest.from_file(str(Path(__file__).parent / "cutoff" / "pca_upload_app.py"), default_timeout=15).run()
        app.session_state['cutoff_pca_import_result'] = detect(CONTENT, 'pca.csv', PCA_SPEC)
        app.run()
        self.assertFalse(app.exception)
        self.assertEqual(len(app.session_state['cutoff_pca_rows']), 0)
        app.button(key='cutoff_pca_confirm_import').click().run()
        self.assertFalse(app.exception)
        self.assertEqual(len(app.session_state['cutoff_pca_rows']), 1)
        self.assertIsNone(app.session_state['cutoff_pca_import_result'])
        self.assertTrue(app.success)
        version = app.session_state['cutoff_pca_editor_version']
        app.run()
        self.assertFalse(app.exception)
        self.assertEqual(app.session_state['cutoff_pca_editor_version'], version)
        self.assertTrue(app.session_state['cutoff_pca_last_import'])

    def test_reference_transit_and_total(self):
        path = Path(r'C:\Users\User1\Downloads\20260831_Opencell_Cut-off.xlsx')
        if not path.exists(): self.skipTest('Classeur absent')
        result = detect(path.read_bytes(), path.name, PCA_SPEC)
        self.assertEqual((result.sheet_name,result.header_row,len(result.rows)), ('PCA',5,27))
        frame = apply_pca(to_pca_frame(result), date(2026,8,31))
        self.assertEqual(compute_totals(frame)['total_ht'], Decimal('2909659.00'))

if __name__ == '__main__': unittest.main()
