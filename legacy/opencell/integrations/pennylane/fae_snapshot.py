"""Snapshot paginé lecture seule des Ledger Entry Lines pour la FAE."""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping


@dataclass(frozen=True)
class FaeSnapshotIssue:
    severity: str
    code: str
    message: str
    page: int | None = None


@dataclass(frozen=True)
class LedgerEntryLinesSnapshot:
    endpoint: str
    endpoint_assumption: bool
    company_id: str
    period_start: str | None
    period_end: str | None
    page_count: int
    row_count: int
    duplicate_ids: tuple[str, ...]
    snapshot_hash: str
    extracted_at_utc: str
    raw_pages: tuple[Any, ...] = field(default_factory=tuple)
    issues: tuple[FaeSnapshotIssue, ...] = field(default_factory=tuple)

    @property
    def rows(self) -> list[Mapping[str, Any]]:
        result: list[Mapping[str, Any]] = []
        for page in self.raw_pages:
            if isinstance(page, list):
                result.extend(row for row in page if isinstance(row, Mapping))
            elif isinstance(page, Mapping):
                values = page.get("data", page.get("items", page.get("results", [])))
                if isinstance(values, list):
                    result.extend(row for row in values if isinstance(row, Mapping))
        return result


def _items(payload: Any) -> list[Mapping[str, Any]]:
    if isinstance(payload, list):
        return [row for row in payload if isinstance(row, Mapping)]
    if isinstance(payload, Mapping):
        values = payload.get("data", payload.get("items", payload.get("results", [])))
        return [row for row in values if isinstance(row, Mapping)] if isinstance(values, list) else []
    return []


def _next_cursor(payload: Any) -> str | None:
    if not isinstance(payload, Mapping):
        return None
    cursor = payload.get("next_cursor")
    nxt = payload.get("next")
    if isinstance(nxt, Mapping):
        cursor = cursor or nxt.get("cursor")
    elif isinstance(nxt, str):
        cursor = cursor or nxt
    return str(cursor) if cursor not in (None, "") else None


def _hash_pages(pages: list[Any]) -> str:
    raw = json.dumps(pages, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class LedgerEntryLinesSnapshotExtractor:
    """Extrait un endpoint configurable en GET uniquement.

    ``/ledger_entry_lines`` est la valeur proposée par le plan métier, pas un
    endpoint confirmé par l'API. Le rapport conserve cette hypothèse.
    """

    def __init__(self, client: Any, *, endpoint: str = "/ledger_entry_lines",
                 page_size: int = 100, max_pages: int = 100) -> None:
        if not endpoint.startswith("/"):
            raise ValueError("L'endpoint doit commencer par '/'.")
        if page_size <= 0 or max_pages <= 0:
            raise ValueError("page_size et max_pages doivent être positifs")
        self.client = client
        self.endpoint = endpoint
        self.page_size = page_size
        self.max_pages = max_pages

    def extract(self, *, company_id: str, period_start: str | None = None,
                period_end: str | None = None) -> LedgerEntryLinesSnapshot:
        params: dict[str, Any] = {"limit": self.page_size}
        if period_start:
            params["start_date"] = period_start
        if period_end:
            params["end_date"] = period_end
        pages: list[Any] = []
        issues: list[FaeSnapshotIssue] = []
        seen_cursors: set[str] = set()
        for page_number in range(1, self.max_pages + 1):
            try:
                payload = self.client.get(self.endpoint, params=params)
            except Exception as exc:
                issues.append(FaeSnapshotIssue("error", "API_REQUEST_FAILED", str(exc), page_number))
                break
            pages.append(payload)
            rows = _items(payload)
            cursor = _next_cursor(payload)
            if not cursor or not rows:
                break
            if cursor in seen_cursors:
                issues.append(FaeSnapshotIssue("error", "REPEATED_CURSOR", f"Curseur répété: {cursor}", page_number))
                break
            seen_cursors.add(cursor)
            params["cursor"] = cursor
        else:
            issues.append(FaeSnapshotIssue("error", "MAX_PAGES_REACHED", f"Limite de {self.max_pages} pages atteinte"))
        rows = [row for page in pages for row in _items(page)]
        identifiers = [str(row.get("id") or row.get("line_id") or row.get("uuid") or "").strip() for row in rows]
        seen: set[str] = set()
        duplicates: list[str] = []
        for identifier in identifiers:
            if identifier and identifier in seen and identifier not in duplicates:
                duplicates.append(identifier)
            if identifier:
                seen.add(identifier)
        return LedgerEntryLinesSnapshot(
            endpoint=self.endpoint, endpoint_assumption=self.endpoint == "/ledger_entry_lines",
            company_id=str(company_id), period_start=period_start, period_end=period_end,
            page_count=len(pages), row_count=len(rows), duplicate_ids=tuple(duplicates),
            snapshot_hash=_hash_pages(pages),
            extracted_at_utc=datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
            raw_pages=tuple(pages), issues=tuple(issues),
        )


def write_fae_snapshot(snapshot: LedgerEntryLinesSnapshot, path: str | Path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = asdict(snapshot)
    payload["raw_pages"] = list(snapshot.raw_pages)
    payload["issues"] = [asdict(issue) for issue in snapshot.issues]
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    return path


__all__ = ["FaeSnapshotIssue", "LedgerEntryLinesSnapshot", "LedgerEntryLinesSnapshotExtractor", "write_fae_snapshot"]
