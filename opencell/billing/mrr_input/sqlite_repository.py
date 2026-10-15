"""Repository SQLite local pour les versions MRR Input 3.0.

Cette couche ne connaît ni Streamlit ni le moteur de facturation. Les montants
sont stockés en texte décimal afin de ne pas introduire d'erreur flottante.
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
import hashlib
import json
from dataclasses import asdict
import sqlite3
from typing import Iterable
from uuid import uuid4

from .schema import MRRInputRow, as_rows
from .repository import DuplicateValueError, ImmutableVersionError, RepositoryConflict

SCHEMA_VERSION = 4
ALLOWED_STATUS = {"DRAFT", "VALIDATED", "ARCHIVED"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex}"


class SQLiteMRRRepository:
    """Stockage transactionnel local, configurable par chemin utilisateur."""

    def __init__(self, path: str | Path):
        self.path = Path(path).expanduser()
        if self.path.exists() and self.path.is_dir():
            raise ValueError("Le chemin SQLite doit désigner un fichier.")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys = ON")
        self.connection.execute("PRAGMA busy_timeout = 15000")
        self.connection.execute("PRAGMA journal_mode = WAL")
        self._migrate()

    def close(self) -> None:
        self.connection.close()

    def __enter__(self) -> "SQLiteMRRRepository":
        return self

    def __exit__(self, *_args) -> None:
        self.close()

    @contextmanager
    def _transaction(self):
        self.connection.execute("BEGIN IMMEDIATE")
        try:
            yield
        except Exception:
            self.connection.rollback()
            raise
        else:
            self.connection.commit()

    def _migrate(self) -> None:
        # executescript gère lui-même son commit implicite ; il ne doit pas
        # être imbriqué dans _transaction().
        self.connection.executescript("""
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mrr (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                horizon_start TEXT,
                horizon_end TEXT,
                status TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK(status IN ('DRAFT','VALIDATED','ARCHIVED')),
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mrr_version (
                id TEXT PRIMARY KEY,
                mrr_id TEXT NOT NULL REFERENCES mrr(id),
                parent_version_id TEXT REFERENCES mrr_version(id),
                version_no INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK(status IN ('DRAFT','VALIDATED','ARCHIVED')),
                engine_version TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                validated_at TEXT,
                UNIQUE(mrr_id, version_no)
            );
            CREATE TABLE IF NOT EXISTS mrr_identity (
                id TEXT PRIMARY KEY,
                identity_hash TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mrr_identity_snapshot (
                version_id TEXT NOT NULL REFERENCES mrr_version(id) ON DELETE CASCADE,
                identity_id TEXT NOT NULL REFERENCES mrr_identity(id),
                client TEXT NOT NULL,
                project_code TEXT NOT NULL,
                product TEXT NOT NULL,
                frequency TEXT NOT NULL,
                PRIMARY KEY(version_id, identity_id)
            );
            CREATE TABLE IF NOT EXISTS mrr_value (
                version_id TEXT NOT NULL REFERENCES mrr_version(id) ON DELETE CASCADE,
                scenario TEXT NOT NULL,
                identity_id TEXT NOT NULL,
                period TEXT NOT NULL,
                mrr TEXT,
                opening_mrr TEXT,
                PRIMARY KEY(version_id, scenario, identity_id, period),
                FOREIGN KEY(version_id, identity_id)
                    REFERENCES mrr_identity_snapshot(version_id, identity_id)
            );
            CREATE TABLE IF NOT EXISTS ps_snapshot (
                version_id TEXT PRIMARY KEY REFERENCES mrr_version(id) ON DELETE CASCADE,
                rows_json TEXT NOT NULL,
                report_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mrr_import (
                id TEXT PRIMARY KEY,
                version_id TEXT NOT NULL REFERENCES mrr_version(id),
                file_name TEXT NOT NULL,
                file_hash TEXT NOT NULL,
                source_sheet TEXT,
                source_row INTEGER,
                created_at TEXT NOT NULL,
                UNIQUE(version_id, file_hash)
            );
            CREATE TABLE IF NOT EXISTS mrr_change (
                id TEXT PRIMARY KEY,
                version_id TEXT NOT NULL REFERENCES mrr_version(id),
                operation TEXT NOT NULL,
                entity_key TEXT NOT NULL,
                before_json TEXT,
                after_json TEXT,
                actor TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_mrr_version_mrr ON mrr_version(mrr_id, version_no);
            CREATE INDEX IF NOT EXISTS idx_mrr_value_period ON mrr_value(version_id, period);
            """)
        with self._transaction():
            columns = {row[1] for row in self.connection.execute("PRAGMA table_info(mrr_version)")}
            if "deleted_at" not in columns:
                self.connection.execute("ALTER TABLE mrr_version ADD COLUMN deleted_at TEXT")
            value_columns = {row[1] for row in self.connection.execute("PRAGMA table_info(mrr_value)")}
            if "vat_percent" not in value_columns:
                self.connection.execute("ALTER TABLE mrr_value ADD COLUMN vat_percent TEXT")
            existing = self.connection.execute("SELECT 1 FROM schema_version WHERE version=?", (SCHEMA_VERSION,)).fetchone()
            if existing is None:
                self.connection.execute("INSERT INTO schema_version(version, applied_at) VALUES (?, ?)", (SCHEMA_VERSION, _now()))

    def create_mrr(self, name: str, horizon_start: date | None = None,
                   horizon_end: date | None = None) -> str:
        if not str(name).strip():
            raise ValueError("Nom MRR obligatoire.")
        mrr_id = _id("mrr")
        with self._transaction():
            self.connection.execute("INSERT INTO mrr(id,name,horizon_start,horizon_end,created_at) VALUES(?,?,?,?,?)",
                                    (mrr_id, str(name).strip(), horizon_start.isoformat() if horizon_start else None,
                                     horizon_end.isoformat() if horizon_end else None, _now()))
        return mrr_id

    def create_version(self, mrr_id: str, *, parent_version_id: str | None = None,
                       engine_version: str = "mrr-input-3") -> str:
        with self._transaction():
            if self.connection.execute("SELECT 1 FROM mrr WHERE id=?", (mrr_id,)).fetchone() is None:
                raise KeyError(f"MRR introuvable : {mrr_id}")
            number = self.connection.execute("SELECT COALESCE(MAX(version_no),0)+1 FROM mrr_version WHERE mrr_id=?", (mrr_id,)).fetchone()[0]
            version_id = _id("ver")
            self.connection.execute("INSERT INTO mrr_version(id,mrr_id,parent_version_id,version_no,engine_version,created_at) VALUES(?,?,?,?,?,?)",
                                    (version_id, mrr_id, parent_version_id, number, engine_version, _now()))
            self.connection.execute("UPDATE mrr SET status='DRAFT' WHERE id=?", (mrr_id,))
        return version_id

    def list_mrrs(self) -> list[dict]:
        """Retourne les MRR locaux pour alimenter le sélecteur de brouillon."""
        rows = self.connection.execute(
            "SELECT * FROM mrr WHERE NOT EXISTS (SELECT 1 FROM mrr_version v WHERE v.mrr_id=mrr.id) "
            "OR EXISTS (SELECT 1 FROM mrr_version v WHERE v.mrr_id=mrr.id AND v.deleted_at IS NULL) "
            "ORDER BY created_at DESC, name"
        ).fetchall()
        return [dict(row) for row in rows]

    def get_version(self, version_id: str) -> dict:
        row = self.connection.execute("SELECT * FROM mrr_version WHERE id=?", (version_id,)).fetchone()
        if row is None:
            raise KeyError(f"Version introuvable : {version_id}")
        return dict(row)

    def list_versions(self, mrr_id: str) -> list[dict]:
        rows = self.connection.execute(
            "SELECT * FROM mrr_version WHERE mrr_id=? AND deleted_at IS NULL ORDER BY version_no", (mrr_id,)).fetchall()
        return [dict(row) for row in rows]

    def delete_draft(self, version_id: str, *, expected_revision: int) -> None:
        """Retire un brouillon des listes sans casser la filiation des versions."""
        with self._transaction():
            self._assert_editable(version_id, expected_revision)
            self.connection.execute(
                "UPDATE mrr_version SET deleted_at=?, revision=revision+1 WHERE id=?",
                (_now(), version_id))

    def list_changes(self, version_id: str | None = None) -> list[dict]:
        if version_id is None:
            rows = self.connection.execute("SELECT * FROM mrr_change ORDER BY created_at").fetchall()
        else:
            rows = self.connection.execute("SELECT * FROM mrr_change WHERE version_id=? ORDER BY created_at", (version_id,)).fetchall()
        return [dict(row) for row in rows]

    def compare_versions(self, left_version_id: str, right_version_id: str) -> list[dict]:
        def keyed(version_id):
            values = {}
            for row in self.read_rows(version_id):
                key = (row["scenario"], row["client"], row["project_code"], row["product"], row["frequency"], row["period"])
                values[key] = (row["mrr"], row.get("vat_percent"))
            return values
        left, right = keyed(left_version_id), keyed(right_version_id)
        changes = []
        for key in sorted(set(left) | set(right), key=str):
            if key not in left:
                status = "ADDED"
            elif key not in right:
                status = "REMOVED"
            elif left[key] != right[key]:
                status = "MODIFIED"
            else:
                status = "UNCHANGED"
            if status != "UNCHANGED":
                changes.append({"status": status, "scenario": key[0], "client": key[1],
                                "project_code": key[2], "product": key[3], "frequency": key[4],
                                "period": key[5], "left_mrr": left.get(key, (None, None))[0],
                                "right_mrr": right.get(key, (None, None))[0],
                                "left_vat_percent": left.get(key, (None, None))[1],
                                "right_vat_percent": right.get(key, (None, None))[1]})
        return changes

    def _assert_editable(self, version_id: str, expected_revision: int | None = None) -> sqlite3.Row:
        row = self.connection.execute("SELECT * FROM mrr_version WHERE id=?", (version_id,)).fetchone()
        if row is None:
            raise KeyError(f"Version introuvable : {version_id}")
        if row["deleted_at"] is not None:
            raise ImmutableVersionError("Ce brouillon a été supprimé de l'historique.")
        if row["status"] != "DRAFT":
            raise ImmutableVersionError(f"La version {version_id} est {row['status']} et est immuable.")
        if expected_revision is not None and int(row["revision"]) != int(expected_revision):
            raise RepositoryConflict(f"Révision attendue {expected_revision}, actuelle {row['revision']}.")
        return row

    def save_rows(self, version_id: str, values: Iterable[MRRInputRow | dict], *,
                  expected_revision: int | None = None, actor: str | None = None) -> int:
        rows = as_rows(values)
        with self._transaction():
            version = self._assert_editable(version_id, expected_revision)
            self.connection.execute("DELETE FROM mrr_value WHERE version_id=?", (version_id,))
            self.connection.execute("DELETE FROM mrr_identity_snapshot WHERE version_id=?", (version_id,))
            identities = {}
            for row in rows:
                identity_key = (row.client, row.project_code, row.product, row.frequency)
                identity_hash = hashlib.sha256("\x1f".join(identity_key).encode("utf-8")).hexdigest()
                identity = identities.get(identity_hash)
                if identity is None:
                    existing = self.connection.execute("SELECT id FROM mrr_identity WHERE identity_hash=?", (identity_hash,)).fetchone()
                    identity = existing["id"] if existing else _id("identity")
                    if existing is None:
                        self.connection.execute("INSERT INTO mrr_identity(id,identity_hash,created_at) VALUES(?,?,?)", (identity, identity_hash, _now()))
                    identities[identity_hash] = identity
                    self.connection.execute("INSERT INTO mrr_identity_snapshot(version_id,identity_id,client,project_code,product,frequency) VALUES(?,?,?,?,?,?)",
                                            (version_id, identity, *identity_key))
                try:
                    self.connection.execute("INSERT INTO mrr_value(version_id,scenario,identity_id,period,mrr,opening_mrr,vat_percent) VALUES(?,?,?,?,?,?,?)",
                                            (version_id, row.scenario, identity, row.period.isoformat(),
                                             None if row.mrr is None else str(row.mrr),
                                             None if row.opening_mrr is None else str(row.opening_mrr),
                                             None if row.vat_percent is None else str(row.vat_percent)))
                except sqlite3.IntegrityError as exc:
                    raise DuplicateValueError("Valeur mensuelle dupliquée pour la même version, série et période.") from exc
            new_revision = int(version["revision"]) + 1
            updated = self.connection.execute("UPDATE mrr_version SET revision=? WHERE id=? AND revision=?",
                                              (new_revision, version_id, version["revision"])).rowcount
            if updated != 1:
                raise RepositoryConflict("La version a été modifiée pendant l'enregistrement.")
            self.connection.execute("INSERT INTO mrr_change(id,version_id,operation,entity_key,after_json,actor,created_at) VALUES(?,?,?,?,?,?,?)",
                                    (_id("chg"), version_id, "REPLACE_VALUES", version_id,
                                     f"rows={len(rows)}", actor or "session locale/auteur non identifié", _now()))
        return new_revision

    def read_rows(self, version_id: str) -> list[dict]:
        query = """SELECT v.scenario, s.client, s.project_code, s.product, s.frequency,
                          v.period, v.mrr, v.opening_mrr, v.vat_percent
                   FROM mrr_value v JOIN mrr_identity_snapshot s
                     ON s.version_id=v.version_id AND s.identity_id=v.identity_id
                   WHERE v.version_id=? ORDER BY v.scenario,s.client,s.project_code,s.product,v.period"""
        return [dict(row) for row in self.connection.execute(query, (version_id,)).fetchall()]

    def save_professional_services(self, version_id, rows, *, report=None, expected_revision=None):
        """Snapshot PS séparé, atomique ; les valeurs MRR ne sont pas modifiées."""
        from .professional_services import ProfessionalServiceRow
        normalized = [(r if isinstance(r, ProfessionalServiceRow) else ProfessionalServiceRow(**r)).normalized()
                      for r in rows]
        if len({r.key for r in normalized}) != len(normalized):
            raise DuplicateValueError('Observations PS dupliquées.')
        if report is not None and report.get('valid') is not True:
            raise ValueError('Import PS non validé : corriger les anomalies avant sauvegarde.')
        payload = json.dumps([asdict(r) for r in normalized], default=str, ensure_ascii=False)
        audit = json.dumps(report or {}, default=str, ensure_ascii=False)
        with self._transaction():
            version = self._assert_editable(version_id, expected_revision)
            self.connection.execute('INSERT OR REPLACE INTO ps_snapshot VALUES(?,?,?)',
                                    (version_id, payload, audit))
            revision = int(version['revision']) + 1
            self.connection.execute('UPDATE mrr_version SET revision=? WHERE id=?', (revision, version_id))
        return revision

    def read_professional_services(self, version_id):
        self.get_version(version_id)
        row = self.connection.execute('SELECT rows_json,report_json FROM ps_snapshot WHERE version_id=?',
                                      (version_id,)).fetchone()
        return None if row is None else dict(rows=json.loads(row['rows_json']), report=json.loads(row['report_json']))

    def set_status(self, version_id: str, status: str, *, expected_revision: int | None = None) -> int:
        status = status.upper()
        if status not in ALLOWED_STATUS:
            raise ValueError(f"Statut invalide : {status}")
        with self._transaction():
            version = self.connection.execute("SELECT * FROM mrr_version WHERE id=?", (version_id,)).fetchone()
            if version is None:
                raise KeyError(f"Version introuvable : {version_id}")
            if version["status"] != "DRAFT":
                # L'archivage ne modifie pas le contenu ; il reste permis
                # après validation pour retirer une version de la liste active.
                if version["status"] == status:
                    return int(version["revision"])
                if not (version["status"] == "VALIDATED" and status == "ARCHIVED"):
                    raise ImmutableVersionError(f"La version {version_id} est {version['status']} et son contenu est immuable.")
            if expected_revision is not None and int(version["revision"]) != int(expected_revision):
                raise RepositoryConflict("Révision périmée.")
            new_revision = int(version["revision"]) + 1
            validated_at = _now() if status == "VALIDATED" else None
            self.connection.execute("UPDATE mrr_version SET status=?,revision=?,validated_at=? WHERE id=? AND revision=?",
                                    (status, new_revision, validated_at, version_id, version["revision"]))
            if status == "VALIDATED":
                self.connection.execute("UPDATE mrr SET status='VALIDATED' WHERE id=(SELECT mrr_id FROM mrr_version WHERE id=?)", (version_id,))
            return new_revision

    def restore_version(self, source_version_id: str, *, actor: str | None = None) -> str:
        source = self.get_version(source_version_id)
        new_id = self.create_version(source["mrr_id"], parent_version_id=source_version_id, engine_version=source["engine_version"])
        values = self.read_rows(source_version_id)
        self.save_rows(new_id, values, actor=actor)
        ps = self.read_professional_services(source_version_id)
        if ps is not None:
            self.save_professional_services(new_id, ps['rows'], report=ps['report'] or None)
        return new_id

    def record_import(self, version_id: str, file_name: str, content: bytes,
                      source_sheet: str | None = None, source_row: int | None = None) -> bool:
        digest = hashlib.sha256(content).hexdigest()
        with self._transaction():
            self._assert_editable(version_id)
            existing = self.connection.execute("SELECT 1 FROM mrr_import WHERE version_id=? AND file_hash=?", (version_id, digest)).fetchone()
            if existing:
                return False
            self.connection.execute("INSERT INTO mrr_import(id,version_id,file_name,file_hash,source_sheet,source_row,created_at) VALUES(?,?,?,?,?,?,?)",
                                    (_id("imp"), version_id, file_name, digest, source_sheet, source_row, _now()))
        return True

    def backup(self, destination: str | Path) -> Path:
        destination = Path(destination).expanduser()
        destination.parent.mkdir(parents=True, exist_ok=True)
        target = sqlite3.connect(destination)
        try:
            self.connection.backup(target)
        finally:
            target.close()
        return destination

    @staticmethod
    def restore_backup(source: str | Path, destination: str | Path) -> Path:
        """Restaure une copie cohérente vers un nouveau fichier SQLite."""
        source, destination = Path(source).expanduser(), Path(destination).expanduser()
        if not source.is_file():
            raise FileNotFoundError(source)
        destination.parent.mkdir(parents=True, exist_ok=True)
        source_connection = sqlite3.connect(source)
        destination_connection = sqlite3.connect(destination)
        try:
            source_connection.backup(destination_connection)
        finally:
            destination_connection.close()
            source_connection.close()
        return destination
