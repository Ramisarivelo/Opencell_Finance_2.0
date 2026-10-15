import pytest

from opencell.billing.mrr_input import SQLiteMRRRepository
from opencell.billing.mrr_input.repository import ImmutableVersionError, RepositoryConflict


def test_delete_preserves_other_versions_and_persists(tmp_path):
    path = tmp_path / 'mrr.sqlite3'
    with SQLiteMRRRepository(path) as repo:
        mid = repo.create_mrr('Test')
        first = repo.create_version(mid)
        second = repo.create_version(mid, parent_version_id=first)
        with pytest.raises(RepositoryConflict):
            repo.delete_draft(first, expected_revision=99)
        assert len(repo.list_versions(mid)) == 2
        repo.delete_draft(first, expected_revision=0)
        assert [v['id'] for v in repo.list_versions(mid)] == [second]
        assert repo.get_version(second)['parent_version_id'] == first
        assert not repo.connection.execute('PRAGMA foreign_key_check').fetchall()
        with pytest.raises(ImmutableVersionError):
            repo.save_rows(first, [])
        repo.set_status(second, 'VALIDATED')
        with pytest.raises(ImmutableVersionError):
            repo.delete_draft(second, expected_revision=1)
    with SQLiteMRRRepository(path) as repo:
        assert [v['id'] for v in repo.list_versions(mid)] == [second]


def test_last_draft_hidden_and_ui_keeps_working_grid(tmp_path):
    from streamlit.testing.v1 import AppTest
    path = tmp_path / 'mrr.sqlite3'
    with SQLiteMRRRepository(path) as repo:
        mid = repo.create_mrr('Test')
        vid = repo.create_version(mid)
        repo.save_rows(vid, [{'scenario': 'BC', 'client': 'Test', 'project_code': 'P',
            'product': 'Licence', 'frequency': 'Monthly', 'period': '2026-01', 'mrr': 100}])
    script = f'''
from pathlib import Path
import streamlit as st
from opencell.ui import mrr_manager as manager
manager._database_path = lambda: Path({str(path)!r})
st.session_state.setdefault('mrr_input_version_id', {vid!r})
st.session_state.setdefault('working_marker', 'modifications conservées')
manager._render_persistent_history({{}}, embedded=True)
'''
    app = AppTest.from_string(script).run(timeout=20)
    assert not app.exception
    app.button(key=f'mrr_history_delete_{vid}').click().run(timeout=20)
    assert not app.exception
    assert app.session_state['working_marker'] == 'modifications conservées'
    assert any('supprimé' in item.value for item in app.success)
    with SQLiteMRRRepository(path) as repo:
        assert repo.list_mrrs() == []
        assert repo.list_versions(mid) == []


def test_migrates_existing_database(tmp_path):
    import sqlite3
    path = tmp_path / 'old.sqlite3'
    with SQLiteMRRRepository(path) as repo:
        mid = repo.create_mrr('Ancien')
        vid = repo.create_version(mid)
    with sqlite3.connect(path) as con:
        con.execute('ALTER TABLE mrr_version DROP COLUMN deleted_at')
        con.execute('DELETE FROM schema_version WHERE version=2')
    with SQLiteMRRRepository(path) as repo:
        repo.delete_draft(vid, expected_revision=0)
        assert repo.list_versions(mid) == []
