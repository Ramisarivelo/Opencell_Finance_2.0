"""Contrôles de réouverture des exports AAE (tâche 10)."""
import unittest
from io import BytesIO
from datetime import datetime
from decimal import Decimal
from uuid import uuid4
from pathlib import Path
import openpyxl
from tests import test_cutoff_aae_journal as reference
from opencell.cutoff.aae_journal import build_aae_journal
from opencell.export.excel import export_aae, AaeExportError

class AaeExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        reference.AaeJournalTests.setUpClass()
        cls.rows = reference.AaeJournalTests.frame
        cls.journal = build_aae_journal(cls.rows, '31/08/2026', reference.AaeJournalTests.validation)

    def test_reference_values_types_styles_and_filter_ranges(self):
        w = openpyxl.load_workbook(BytesIO(export_aae(self.rows, self.journal)))
        self.addCleanup(w.close)
        self.assertEqual(w.sheetnames, ['AAE_Input', 'AAE_Ecriture'])
        a, b = w.worksheets
        self.assertEqual((a.max_row,b.max_row),(7,17))
        self.assertEqual([a.cell(7,c).value for c in (3,6,7)],[22167.94,3766.92,25934.86])
        self.assertEqual([b.cell(16,c).value for c in (6,7)],[25934.86,25934.86])
        self.assertEqual(b['F17'].value,'Oui')
        self.assertIsInstance(b['A2'].value,datetime)
        self.assertEqual(b['F2'].number_format,'#,##0.00')
        self.assertEqual(a['E2'].number_format,'0.00%')
        self.assertEqual(b.auto_filter.ref,'A1:I15')
        self.assertEqual(a.auto_filter.ref,f'A1:{openpyxl.utils.get_column_letter(a.max_column)}6')
        self.assertEqual(a.freeze_panes,'A2')
        self.assertEqual(a['A1'].fill.fgColor.rgb,'00F52401')
        self.assertEqual(b['A7'].fill.fgColor.rgb,'00E7E6E6')
        self.assertTrue(b['E2'].alignment.wrap_text)

    def test_variants_report_custom_and_injection(self):
        rows=self.rows.assign(Commentaire='=CMD()')
        rows.loc[0,'Client']='=CMD()'
        for mode, expected in [('input',['AAE_Input']),('ecriture',['AAE_Ecriture']),('both',['AAE_Input','AAE_Ecriture','AAE_Import_Rapport'])]:
            w=openpyxl.load_workbook(BytesIO(export_aae(rows,self.journal,sheets=mode,report={'Fichier':'=CMD()'},column_labels='excel')))
            self.addCleanup(w.close)
            self.assertEqual(w.sheetnames,expected)
            if 'AAE_Input' in w:
                self.assertEqual(w['AAE_Input']['A2'].data_type,'s')
                self.assertIn('Commentaire',[c.value for c in w['AAE_Input'][1]])
            if 'AAE_Ecriture' in w:
                self.assertEqual(w['AAE_Ecriture']['C1'].value,'Compte général')
                self.assertEqual(w['AAE_Ecriture']['F2'].number_format,'#,##0.00')
                self.assertNotIn('Commentaire',[c.value for c in w['AAE_Ecriture'][1]])
            for s in w:
                self.assertFalse(any(c.data_type=='f' for row in s for c in row))

    def test_blocking_unbalanced_and_missing_columns(self):
        blocked=self.journal.copy()
        blocked.attrs['has_blocking']=True
        for mode in ('input','ecriture','both'):
            with self.assertRaises(AaeExportError): export_aae(self.rows,blocked,sheets=mode)
        broken=self.journal.copy()
        broken.loc[0,'Débit']=Decimal('1')
        with self.assertRaises(AaeExportError): export_aae(self.rows,broken)
        with self.assertRaises(AaeExportError): export_aae(self.rows.drop(columns='Client'),self.journal)

    def test_empty_and_file_destination(self):
        rows=self.rows.iloc[:0].copy()
        journal=self.journal.iloc[:0].copy()
        content=export_aae(rows,journal)
        w=openpyxl.load_workbook(BytesIO(content)); self.addCleanup(w.close)
        self.assertEqual(w['AAE_Input'].max_row,2)
        self.assertEqual(w['AAE_Ecriture'].max_row,3)
        # Windows sandbox: mkdir's inherited ACLs keep the directory accessible.
        folder=Path(__file__).resolve().parents[1]/f'.aae-test-{uuid4().hex}'
        path=folder/'AAE.xlsx'
        try:
            self.assertEqual(export_aae(self.rows,self.journal,path),str(path.resolve()))
            self.assertTrue(path.exists())
        finally:
            if path.exists(): path.unlink()
            if folder.exists(): folder.rmdir()

    def test_filtered_export_keeps_matching_input_and_balanced_entries(self):
        from opencell.ui.pages.cut_off_aae import _preview_source, filter_aae_journal
        source = _preview_source(self.rows, reference.AaeJournalTests.validation)
        filtered = filter_aae_journal(source, self.journal, {'account': ['7069']})
        selected = self.rows.iloc[filtered.attrs['selected_source_positions']]
        w = openpyxl.load_workbook(BytesIO(export_aae(selected, filtered)))
        self.addCleanup(w.close)
        self.assertEqual(len(selected), 1)
        self.assertEqual(w['AAE_Input'].max_row, 3)
        s = w['AAE_Ecriture']
        self.assertEqual(s.cell(s.max_row, 6).value, 'Oui')
        self.assertEqual(s.cell(s.max_row, 7).value, 0)

    def test_real_workbook_roundtrip(self):
        from opencell.cutoff.aae_import import AAE_SPEC, to_aae_frame
        from opencell.cutoff.detection import detect
        from opencell.cutoff.aae import apply_aae
        from opencell.cutoff.aae_validation import validate_aae
        path = Path('C:/Users/User1/Downloads/20260831_Opencell_Cut-off.xlsx')
        if not path.exists(): self.skipTest('Classeur réel non disponible')
        detected = detect(path.read_bytes(), path.name, AAE_SPEC)
        rows = apply_aae(to_aae_frame(detected), reference.AaeJournalTests.ref)
        validation = validate_aae(rows, '31/08/2026', reference.AaeJournalTests.ref)
        journal = build_aae_journal(rows, '31/08/2026', validation)
        w = openpyxl.load_workbook(BytesIO(export_aae(rows, journal, report=detected)))
        self.addCleanup(w.close)
        self.assertEqual([w['AAE_Input'].cell(3,c).value for c in (3,6,7)], [5000,1000,6000])
        self.assertEqual(w['AAE_Ecriture']['F5'].value, 6000)
        self.assertEqual(w['AAE_Ecriture']['G5'].value, 6000)

    def test_ui_downloads_and_blocking_state(self):
        from streamlit.testing.v1 import AppTest
        script = '''
from datetime import date
import streamlit as st
from tests import test_cutoff_aae_journal as ref
from opencell.cutoff.aae_journal import build_aae_journal
from opencell.ui.pages.cut_off_aae import render_aae_exports
ref.AaeJournalTests.setUpClass()
rows = ref.AaeJournalTests.frame
journal = build_aae_journal(rows, '31/08/2026', ref.AaeJournalTests.validation)
render_aae_exports(rows, journal, journal, date(2026,8,31), st.session_state.get('allowed', True))
'''
        script_path = Path(__file__).resolve().parents[1] / f'.aae-ui-{uuid4().hex}.py'
        script_path.write_text(script, encoding='utf-8')
        self.addCleanup(script_path.unlink)
        app = AppTest.from_file(str(script_path)).run(timeout=30)
        self.assertFalse(app.exception)
        self.assertEqual(len(app.get('download_button')), 3)
        self.assertTrue(all(not x.proto.disabled for x in app.get('download_button')))
        app.session_state['allowed'] = False
        app.run(timeout=30)
        self.assertFalse(app.exception)
        self.assertTrue(all(x.proto.disabled for x in app.get('download_button')))

if __name__=='__main__': unittest.main()
