"""Référentiel TVA minimal et éditable du module Cut-off."""
from __future__ import annotations
import csv, os
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any
DEFAULT_VAT_PATH = Path(__file__).resolve().parents[2] / "data" / "raw" / "cutoff" / "clients_vat.csv"
DEFAULT_UNKNOWN_CLIENT_VAT = Decimal("0.20")
def normalize_client(name: Any) -> str:
    if name is None: return ""
    return " ".join(str(name).replace("\u00a0", " ").split()).upper()
def _rate(value: Any) -> Decimal:
    if value is None or str(value).strip() == "": raise ValueError("Le taux de TVA est obligatoire.")
    try:
        text = str(value).strip().replace("\u202f", "").replace(" ", "").replace(",", ".")
        rate = Decimal(text.rstrip("%")); rate = rate / 100 if text.endswith("%") or rate > 1 else rate
    except (InvalidOperation, ValueError) as exc: raise ValueError(f"Taux de TVA illisible : {value!r}.") from exc
    if not rate.is_finite() or not Decimal("0") <= rate <= Decimal("1"): raise ValueError(f"Taux hors de 0 à 100 % : {value!r}.")
    return rate
def _submitted(value: Any) -> bool: return value if isinstance(value, bool) else str(value or "").strip().casefold() in {"oui", "yes", "y", "true", "1", "soumis"}
def _record_rate(record: Mapping[str, Any]) -> Decimal:
    submitted = _submitted(record.get("soumis_tva")); raw = record.get("taux")
    rate = (Decimal("0.20") if submitted else Decimal("0.00")) if raw is None or str(raw).strip() == "" else _rate(raw)
    if submitted and rate == 0: raise ValueError("Un client soumis à TVA doit avoir un taux positif.")
    if not submitted and rate != 0: raise ValueError("Un client non soumis à TVA doit avoir un taux nul.")
    return rate
def load_vat_referential(source: str | Path | bytes | Mapping[str, Any] | None = None) -> dict[str, Decimal]:
    if isinstance(source, Mapping):
        result = {}
        for client, value in source.items(): result[normalize_client(client)] = _record_rate(value) if isinstance(value, Mapping) else _rate(value)
        return result
    if isinstance(source, bytes):
        import io; stream, close = io.StringIO(source.decode("utf-8-sig")), False
    else:
        path = Path(os.environ.get("OPENCELL_CUTOFF_VAT_REFERENTIAL", DEFAULT_VAT_PATH)) if source is None else Path(source)
        if not path.is_file(): raise FileNotFoundError(f"Référentiel TVA introuvable : {path}")
        stream, close = path.open("r", encoding="utf-8-sig", newline=""), True
    try:
        sample = stream.read(2048); stream.seek(0)
        try: dialect = csv.Sniffer().sniff(sample, delimiters=";,\t")
        except csv.Error: dialect = csv.excel
        reader = csv.DictReader(stream, dialect=dialect)
        headers = {str(h or "").strip().casefold() for h in (reader.fieldnames or [])}
        if not {"client", "soumis_tva", "taux"}.issubset(headers): raise ValueError("Colonnes attendues : client, soumis_tva, taux.")
        result = {}
        for number, raw in enumerate(reader, 2):
            rec = {str(k).strip().casefold(): v for k, v in raw.items() if k is not None}; client = normalize_client(rec.get("client"))
            if not client: continue
            if client in result: raise ValueError(f"Client TVA en double à la ligne {number} : {client}.")
            result[client] = _record_rate(rec)
        return result
    finally:
        if close: stream.close()
def vat_rate_for(client: Any, referential: Mapping[str, Decimal]) -> Decimal | None: return referential.get(normalize_client(client))
