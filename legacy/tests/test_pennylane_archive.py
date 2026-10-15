import json
import os
import shutil
import unittest
from pathlib import Path

import pandas as pd

from opencell.integrations.pennylane.archive import ArchiveSecurityError, PennylaneArchiver


class PennylaneArchiveTests(unittest.TestCase):
    def setUp(self):
        self.root = Path.cwd() / f'.archive_test_{os.getpid()}'
        shutil.rmtree(self.root, ignore_errors=True)
        self.root.mkdir(parents=True)

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def archive(self, **kwargs):
        values = dict(
            company_id='259760', closing_period='2026-08', module='FAE',
            extraction_raw={'documents': [{'id': 'd1'}]},
            extraction_normalized=pd.DataFrame({'id': ['d1'], 'amount': [100]}),
            grid_before_edit=pd.DataFrame({'amount': [100]}),
            grid_after_edit=pd.DataFrame({'amount': [110]}),
            journal_generated=pd.DataFrame({'Débit': [110], 'Crédit': [110]}),
            sync_result={'counters': {'Créées': 1}},
            idempotency_registry={'key': 'hash'},
            audit_events=[{'event': 'published', 'source_id': 'd1'}],
        )
        values.update(kwargs)
        return PennylaneArchiver(self.root, code_version='commit-test', user='mickael', session_id='s1').archive(**values)

    def test_writes_expected_files_and_manifest_hashes(self):
        result = self.archive()
        expected = {
            'extraction_raw.json', 'extraction_normalized.parquet', 'grid_before_edit.parquet',
            'grid_after_edit.parquet', 'journal_generated.xlsx', 'sync_result.json',
            'idempotency_registry.json', 'audit_log.jsonl', 'archive_manifest.json',
        }
        self.assertEqual({path.name for path in result.directory.iterdir()}, expected)
        manifest = json.loads((result.directory / 'archive_manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['company_id'], '259760')
        self.assertEqual(manifest['module'], 'FAE')
        self.assertEqual(manifest['files']['grid_after_edit.parquet']['bytes'],
                         (result.directory / 'grid_after_edit.parquet').stat().st_size)
        self.assertEqual(pd.read_parquet(result.directory / 'grid_after_edit.parquet').iloc[0]['amount'], 110)
        self.assertEqual(pd.read_excel(result.directory / 'journal_generated.xlsx').iloc[0]['Débit'], 110)

    def test_audit_is_append_only_across_archives(self):
        first = self.archive()
        first_lines = (first.directory / 'audit_log.jsonl').read_text(encoding='utf-8').splitlines()
        second = self.archive(audit_events=[{'event': 'updated', 'source_id': 'd1'}])
        second_lines = (second.directory / 'audit_log.jsonl').read_text(encoding='utf-8').splitlines()
        self.assertEqual(len(first_lines), 1)
        self.assertEqual(len(second_lines), 2)
        self.assertEqual(json.loads(second_lines[0])['event'], 'published')
        self.assertEqual(json.loads(second_lines[1])['event'], 'updated')

    def test_sensitive_data_and_path_traversal_are_blocked(self):
        with self.assertRaises(ArchiveSecurityError):
            self.archive(extraction_raw={'api_token': 'secret'})
        with self.assertRaises(ArchiveSecurityError):
            PennylaneArchiver(self.root).archive(company_id='../other', closing_period='2026-08', module='FAE')

    def test_same_period_isolated_by_module(self):
        result = self.archive()
        pca = PennylaneArchiver(self.root).archive(company_id='259760', closing_period='2026-08', module='PCA')
        self.assertNotEqual(result.directory, pca.directory)
        self.assertTrue((result.directory / 'archive_manifest.json').exists())
        self.assertTrue((pca.directory / 'archive_manifest.json').exists())


if __name__ == '__main__':
    unittest.main()
