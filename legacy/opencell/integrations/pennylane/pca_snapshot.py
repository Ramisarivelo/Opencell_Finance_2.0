"""Snapshot lecture seule des factures clients pour le module PCA.

Le module conserve chaque page brute et ne déduplique pas les lignes. La
déduplication et le parsing de période relèvent des tâches suivantes.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping


@dataclass(frozen=True)
class SnapshotIssue:
    severity: str
    code: str
    message: str
    page: int | None = None


@dataclass(frozen=True)
class CustomerInvoiceSnapshot:
    endpoint: str
    company_id: str
    period_start: str | None
    period_end: str | None
    page_count: int
    row_count: int
    duplicate_ids: tuple[str, ...]
    snapshot_hash: str
    extracted_at_utc: str
    raw_pages: tuple[Any, ...] = field(default_factory=tuple)
    issues: tuple[SnapshotIssue, ...] = field(default_factory=tuple)

    @property
    def rows(self) -> list[Mapping[str, Any]]:
        rows: list[Mapping[str, Any]] = []
        for page in self.raw_pages:
            if isinstance(page, list):
                rows.extend(row for row in page if isinstance(row, Mapping))
            elif isinstance(page, Mapping):
                items = page.get("data", page.get("items", page.get("results", [])))
                if isinstance(items, list):
                    rows.extend(row for row in items if isinstance(row, Mapping))
        return rows


def _items(payload: Any) -> list[Mapping[str, Any]]:
    if isinstance(payload, list):
        return [row for row in payload if isinstance(row, Mapping)]
    if isinstance(payload, Mapping):
        values = payload.get("data", payload.get("items", payload.get("results", [])))
        return [row for row in values if isinstance(row, Mapping)] if isinstance(values, list) else []
    return []


def _cursor(payload: Any) -> str | None:
    if not isinstance(payload, Mapping):
        return None
    value = payload.get("next_cursor")
    nxt = payload.get("next")
    if isinstance(nxt, Mapping):
        value = value or nxt.get("cursor")
    elif isinstance(nxt, str):
        value = value or nxt
    return str(value) if value not in (None, "") else None


def _stable_hash(value: Any) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class CustomerInvoiceSnapshotExtractor:
    """Extrait uniquement ``/customer_invoices`` en GET paginé."""

    endpoint = "/customer_invoices"

    def __init__(self, client: Any, *, page_size: int = 100, max_pages: int = 100) -> None:
        if page_size <= 0 or max_pages <= 0:
            raise ValueError("page_size et max_pages doivent être positifs")
        self.client = client
        self.page_size = page_size
        self.max_pages = max_pages

    def extract(self, *, company_id: str, period_start: str | None = None,
                period_end: str | None = None) -> CustomerInvoiceSnapshot:
        params: dict[str, Any] = {"limit": self.page_size}
        if period_start:
            params["start_date"] = period_start
        if period_end:
            params["end_date"] = period_end
        pages: list[Any] = []
        issues: list[SnapshotIssue] = []
        cursors: set[str] = set()
        for page_number in range(1, self.max_pages + 1):
            try:
                payload = self.client.get(self.endpoint, params=params)
            except Exception as exc:  # conserver l'erreur sans exposer de secret
                issues.append(SnapshotIssue("error", "API_REQUEST_FAILED", str(exc), page_number))
                break
            pages.append(payload)
            page_rows = _items(payload)
            next_cursor = _cursor(payload)
            if not next_cursor or not page_rows:
                break
            if next_cursor in cursors:
                issues.append(SnapshotIssue("error", "REPEATED_CURSOR", f"Curseur répété: {next_cursor}", page_number))
                break
            cursors.add(next_cursor)
            params["cursor"] = next_cursor
        else:
            issues.append(SnapshotIssue("error", "MAX_PAGES_REACHED", f"Limite de {self.max_pages} pages atteinte"))
        rows = []
        for page in pages:
            rows.extend(_items(page))
        identifiers = [str(row.get("id") or row.get("uuid") or row.get("invoice_id") or "").strip() for row in rows]
        seen: set[str] = set()
        duplicates: list[str] = []
        for identifier in identifiers:
            if identifier and identifier in seen and identifier not in duplicates:
                duplicates.append(identifier)
            if identifier:
                seen.add(identifier)
        return CustomerInvoiceSnapshot(
            endpoint=self.endpoint, company_id=str(company_id), period_start=period_start, period_end=period_end,
            page_count=len(pages), row_count=len(rows), duplicate_ids=tuple(duplicates),
            snapshot_hash=_stable_hash(pages), extracted_at_utc=datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
            raw_pages=tuple(pages), issues=tuple(issues),
        )


def write_snapshot(snapshot: CustomerInvoiceSnapshot, path: str | Path) -> Path:
    """Écrit le snapshot et ses métadonnées sans transformer les pages brutes."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = asdict(snapshot)
    payload["issues"] = [asdict(issue) for issue in snapshot.issues]
    payload["raw_pages"] = list(snapshot.raw_pages)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    return path


__all__ = ["CustomerInvoiceSnapshot", "CustomerInvoiceSnapshotExtractor", "SnapshotIssue", "write_snapshot"]
