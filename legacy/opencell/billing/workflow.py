"""Orchestration de l'application : lecture des fichiers, génération, exports.

Aucune dépendance à Streamlit ; réutilisable dans les tests ou une autre interface.
Les règles vivent dans ``forecast_engine``, l'export dans ``opencell.export.excel``.
"""
from contextlib import contextmanager
from pathlib import Path
import tempfile
from typing import Mapping
from uuid import uuid4

import pandas as pd

from . import scenarios as scenario_table
from .mrr_reader import load_mrr
from .forecast_generator import generate_forecast
from .referential import Referential, load_referential
from .resources import referential_path
from ..export.excel import export_forecast

PROJECT_ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def temporary_directory():
    path = Path(tempfile.gettempdir()) / ("opencell-" + uuid4().hex)
    path.mkdir()
    try:
        yield path
    finally:
        for child in path.iterdir():
            if child.is_file():
                child.unlink()
        path.rmdir()


def read_upload(content: bytes, name: str, closing=None) -> dict:
    if not name.lower().endswith(".xlsx"):
        raise ValueError("Un fichier MRR .xlsx est attendu.")
    if not content or len(content) > 30 * 1024 * 1024:
        raise ValueError("Le fichier est vide ou dépasse la limite de 30 Mo.")
    with temporary_directory() as path:
        uploaded = path / "mrr.xlsx"
        uploaded.write_bytes(content)
        # Le nom d'origine permet de lire la clôture (« 20260831_… ») malgré la copie temporaire.
        return load_mrr(uploaded, source_name=name, closing=closing)


def read_referential(content: bytes, name: str) -> Referential:
    """Référentiel Forecast importé dans l'interface (.xlsx, 30 Mo maximum)."""
    if not name.lower().endswith(".xlsx"):
        raise ValueError("Un référentiel .xlsx est attendu.")
    if not content or len(content) > 30 * 1024 * 1024:
        raise ValueError("Le référentiel est vide ou dépasse 30 Mo.")
    return load_referential(content, name)


def default_referential() -> Referential | None:
    """Référentiel présent à l'emplacement configuré (voir ``resources.referential_path``)."""
    path = referential_path()
    return load_referential(path) if path is not None else None


def payment_delay_days() -> dict:
    """Mean payment delay (days) per end customer from the live payment history.

    Always reads ``analyses/data/processed/payment_history.parquet`` (kept up to date by
    the data-science pipeline). Returns ``(lookup, global_days)`` where
    ``lookup`` maps a normalized customer name to a positive day count and
    ``global_days`` is the overall mean. When the file or usable history is
    missing both values are empty: no delay is invented.
    """
    path = PROJECT_ROOT / "analyses" / "data" / "processed" / "payment_history.parquet"
    if not path.is_file():
        return {}, None
    try:
        frame = pd.read_parquet(path, columns=["End_Customer", "Payment_Delay"])
    except Exception:
        return {}, None
    if frame is None or frame.empty or "Payment_Delay" not in frame.columns:
        return {}, None
    delays = frame.dropna(subset=["Payment_Delay"])
    delays = delays[delays["Payment_Delay"] > 0]
    if delays.empty:
        return {}, None
    lookup = {}
    for name, group in delays.groupby("End_Customer"):
        if pd.isna(name) or not str(name).strip():
            continue
        mean = float(group["Payment_Delay"].mean())
        if mean > 0:
            lookup[str(name).strip().casefold()] = int(round(mean))
    global_days = int(round(float(delays["Payment_Delay"].mean()))) if lookup else None
    return lookup, global_days


def generate(reader, referential=None, *, closing=None, delays=None, ht_mode=True):
    return generate_forecast(reader, referential, closing=closing, delays=delays, allow_incomplete=ht_mode)


def create_download(forecast):
    with temporary_directory() as path:
        result = export_forecast(forecast, path / "Forecast_Opencell.xlsx")
        if result["errors"]:
            return None, result["errors"]
        return Path(result["path"]).read_bytes(), []


def create_filtered_download(frames):
    """Filtered XLSX with the same 30-column structure and styles as the full export."""
    from ..export.excel import export_filtered
    with temporary_directory() as path:
        target = path / "Forecast_filtre.xlsx"
        export_filtered(frames, target)
        return target.read_bytes(), []


def create_scenario_download(forecast, scenario, workbook=None):
    """Return one scenario workbook while preserving the validated export style.

    ``workbook`` accepts the bytes of an already validated full export (from
    ``create_download``): the scenario sheet is then extracted without
    regenerating and re-verifying the scenarios.
    """
    from openpyxl import load_workbook
    scenario = str(scenario).upper()
    if scenario not in scenario_table.present(forecast):
        raise ValueError("Scénario inconnu")
    with temporary_directory() as path:
        source = path / "all.xlsx"
        if workbook is not None:
            source.write_bytes(workbook)
        else:
            result = export_forecast(forecast, source)
            if result["errors"]:
                return None, result["errors"]
        target = path / f"Forecast{scenario}.xlsx"
        book = load_workbook(source)
        try:
            for name in list(book.sheetnames):
                if name != f"Forecast{scenario}":
                    del book[name]
            book.save(target)
        finally:
            book.close()
        return target.read_bytes(), []


def create_recap_download(recap: Mapping, scenarios=None):
    """Recap workbook from the MRR Recap sheet, one sheet per scenario.

    With ``scenarios`` given, only those scenario sheets are written (recap seul
    for the filter); without it, all three scenarios are included.
    """
    from ..export.excel import export_recap, recap_frames
    if not isinstance(recap, Mapping) or not recap.get("available"):
        return None, ["Feuille Recap absente du fichier MRR."]
    frames = recap_frames({"recap": recap})
    allowed = {str(s).upper() for s in (scenarios or list(frames))}
    selected = {code: frame for code, frame in frames.items() if code in allowed}
    if not selected:
        return None, ["Aucun scénario Recap disponible."]
    with temporary_directory() as path:
        target = path / "Recap.xlsx"
        export_recap(selected, target)
        return target.read_bytes(), []


def issue_table(issues):
    records = []
    for issue in issues:
        refs = issue.get("source_refs", ())
        locations = []
        if refs:
            locations = [f"{r.get('sheet')}!{r.get('cell')}" for r in refs if r.get("cell")]
        else:
            sheet = issue.get("sheet") or ""
            cell = issue.get("cell")
            row = issue.get("row")
            if cell:
                locations.append(f"{sheet}!{cell}" if sheet else str(cell))
            elif row is not None:
                locations.append(f"{sheet}!ligne {row}" if sheet else f"ligne {row}")
            for location in issue.get("locations", ()):
                address = location.get("cell") or (f"ligne {location['row']}" if location.get("row") is not None else "")
                if address:
                    locations.append(f"{sheet}!{address}" if sheet else address)
            if not locations and sheet:
                locations.append(sheet)
        records.append({"Code": issue.get("code"), "Message": issue.get("message"),
                        "Scénario": issue.get("scenario", ""), "Nombre": issue.get("count", 1),
                        "Feuille": issue.get("sheet", ""),
                        "Source": ", ".join(locations)})
    return pd.DataFrame(records)


def decision_table(forecast):
    """Une ligne par décision (ligne MRR, service ou hors MRR x mois), avec cellule source et motifs."""
    records = []
    for row in forecast["decisions"].to_dict("records"):
        refs = [r for r in row.get("source_refs") or () if r.get("cell")]
        source = f"{refs[-1]['sheet']}!{refs[-1]['cell']}" if refs else ""
        records.append({"Scénario": row["scenario"], "Client": row["end_customer"], "Projet": row["project_code"],
                        "Mois": str(pd.Timestamp(row["period"]).date()), "Statut": row["status"], "Source": source,
                        "Motifs": " | ".join(i["message"] for i in row.get("issues") or ())})
    return pd.DataFrame(records, columns=["Scénario", "Client", "Projet", "Mois", "Statut", "Source", "Motifs"])


def safe_csv(frame):
    def clean_value(value):
        if not isinstance(value, str):
            return value
        value = value.replace("\t", " ").replace("\r", " ").replace("\n", " ")
        return "'" + value if value[:1] in {"=", "+", "-", "@"} else value
    return frame.map(clean_value).to_csv(index=False, sep=";").encode("utf-8-sig")
