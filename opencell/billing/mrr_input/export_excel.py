"""Exports Excel/CSV du format MRR Input 3.0, sans modifier les sources."""
from __future__ import annotations

from datetime import datetime, timezone
from io import BytesIO
import csv
import io
from typing import Any

from .schema import CENT

INPUT_COLUMNS = ["Client", "Projet (code)", "Produit", "Fréquence", "Mois", "MRR (€)"]
CALCULATED_COLUMNS = ["MRR précédent", "Carry-over", "New", "Upsell", "Downsell", "Churn"]
CONTROL_COLUMNS = ["Écart pont", "Écart identité", "Doublon", "Statut"]
GRID_COLUMNS = INPUT_COLUMNS + CALCULATED_COLUMNS + CONTROL_COLUMNS + ["TVA (%)"]


def _excel_formula(row: int, last_row: int) -> dict[str, str]:
    end = max(last_row, 5)
    criteria = f"$A$5:$A${end},A{row},$B$5:$B${end},B{row},$C$5:$C${end},C{row}"
    previous = f"SUMIFS($F$5:$F${end},{criteria},$E$5:$E${end},EOMONTH(E{row},-1))"
    return {
        "G": f'=IF(COUNTIFS({criteria},$E$5:$E${end},EOMONTH(E{row},-1))=0,F{row},{previous})',
        "H": f'=IF(AND(G{row}>0,F{row}>0),MIN(F{row},G{row}),0)',
        "I": f'=IF(AND(G{row}=0,F{row}>0),F{row},0)',
        "J": f'=IF(AND(G{row}>0,F{row}>G{row}),F{row}-G{row},0)',
        "K": f'=IF(AND(G{row}>0,F{row}>0,F{row}<G{row}),F{row}-G{row},0)',
        "L": f'=IF(AND(G{row}>0,F{row}=0),-G{row},0)',
        "M": f'=ROUND(G{row}+I{row}+J{row}+K{row}+L{row}-F{row},2)',
        "N": f'=ROUND(H{row}+I{row}+J{row}-F{row},2)',
        "O": f'=IF(COUNTIFS($B$5:$B${end},B{row},$C$5:$C${end},C{row},$E$5:$E${end},E{row})>1,"Doublon","")',
        "P": f'=IF(AND(M{row}=0,N{row}=0,O{row}=""),"OK","ERREUR")',
    }


def export_workbook(grids: dict[str, Any], *, name: str = "MRR Input 3.0",
                    status: str = "BROUILLON", version_id: str | None = None,
                    source_hash: str | None = None, summary: Any | None = None,
                    ps_rows=None, ps_mapping=None, ps_version=None) -> bytes:
    """Produit un classeur complet avec formules extensibles jusqu'à la dernière ligne."""
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill
        from openpyxl.utils import get_column_letter
    except ImportError as exc:
        raise ImportError("openpyxl est requis pour exporter le MRR.") from exc
    workbook = Workbook()
    summary_sheet = workbook.active
    summary_sheet.title = "Summary"
    summary_sheet["A1"] = "MRR Input 3.0 — Summary"
    summary_sheet["A2"] = "Statut"
    summary_sheet["B2"] = status
    summary_sheet["A3"] = "Version"
    summary_sheet["B3"] = version_id or "Non persistée"
    summary_sheet["A4"] = "Exporté le (UTC)"
    summary_sheet["B4"] = datetime.now(timezone.utc).isoformat()
    summary_sheet["A5"] = "Source"
    summary_sheet["B5"] = source_hash or "Session locale"
    summary_sheet["A7"] = "Les totaux ci-dessous sont calculés par l'application ; aucune référence Excel invalide n'est copiée."
    if summary is not None and hasattr(summary, "scenario_totals"):
        def write_frame(frame, title, start_row):
            summary_sheet.cell(start_row, 1, title)
            header_row = start_row + 1
            for col, value in enumerate(frame.columns, 1):
                summary_sheet.cell(header_row, col, value)
            for row_index, row in enumerate(frame.itertuples(index=False), header_row + 1):
                for col, value in enumerate(row, 1):
                    summary_sheet.cell(row_index, col, value)
            return header_row + max(len(frame), 1) + 2
        next_row = write_frame(summary.scenario_totals, "Totaux par scénario", 9)
        next_row = write_frame(getattr(summary, "recap", summary.scenario_totals), "Récapitulatif par identité", next_row)
        next_row = write_frame(summary.monthly, "Stocks / flux mensuels", next_row)
        write_frame(summary.controls, "Contrôles", next_row)
    for scenario, title in (("BC", "Board - Forecast"), ("SF", "Sales - Funnel")):
        # MC est conservé comme alias de compatibilité pour les appels historiques.
        frame = grids.get(scenario)
        if frame is None and scenario == "SF":
            frame = grids.get("MC")
        sheet = workbook.create_sheet(title)
        sheet["A1"] = "MRR Input 3.0"
        sheet["A2"] = "Scénario"
        sheet["B2"] = title
        sheet["A3"] = "Statut"
        sheet["B3"] = status
        for column, label in enumerate(GRID_COLUMNS, 1):
            cell = sheet.cell(4, column, label)
            cell.font = Font(bold=True)
            cell.fill = PatternFill("solid", fgColor="D9EAF7")
        if frame is None:
            continue
        last_row = 4 + len(frame)
        for offset, (_, record) in enumerate(frame.iterrows(), 5):
            for column, label in enumerate(INPUT_COLUMNS, 1):
                value = record[label]
                if label == "MRR (€)" and value is not None:
                    value = float(value)
                sheet.cell(offset, column, value)
            from .schema import normalize_vat
            vat = normalize_vat(record.get("TVA (%)"))
            sheet.cell(offset, 17, None if vat is None else float(vat))
            formulas = _excel_formula(offset, last_row)
            for column_index, label in enumerate(CALCULATED_COLUMNS + CONTROL_COLUMNS, 7):
                sheet.cell(offset, column_index, formulas[get_column_letter(column_index)])
        sheet.freeze_panes = "A5"
        sheet.auto_filter.ref = f"A4:Q{max(last_row, 4)}"
        widths = [24, 18, 24, 16, 14, 14] + [16] * 11
        for index, width in enumerate(widths, 1):
            sheet.column_dimensions[get_column_letter(index)].width = width
    metadata = workbook.create_sheet("_metadata")
    metadata.sheet_state = "hidden"
    metadata.append(["format", "mrr-input-3"])
    metadata.append(["name", name])
    metadata.append(["status", status])
    # L'application utilise la convention de référence lorsque l'ouverture n'est pas
    # explicitement fournie ; la conserver dans les métadonnées rend le round-trip explicite.
    metadata.append(["opening_convention", "reference"])
    metadata.append(["version_id", version_id or ""])
    metadata.append(["source_hash", source_hash or ""])
    metadata.append(["exported_at_utc", datetime.now(timezone.utc).isoformat()])
    if ps_rows is not None:
        from .schema import MRRInputRow
        from .consolidation import consolidate, append_consolidation
        inputs = [MRRInputRow(code, r['Client'], r['Projet (code)'], r['Produit'],
                              r['Fréquence'], r['Mois'], r['MRR (€)'])
                  for code, frame in grids.items() if frame is not None for _, r in frame.iterrows()]
        append_consolidation(workbook, consolidate(inputs, ps_rows, ps_mapping), ps_version=ps_version)
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def export_csv(frame, *, include_calculated: bool = True) -> bytes:
    columns = GRID_COLUMNS if include_calculated else INPUT_COLUMNS + ["TVA (%)"]
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(columns)
    for _, row in frame.iterrows():
        writer.writerow([row.get(column) for column in columns])
    return output.getvalue().encode("utf-8-sig")


def export_controls(controls) -> bytes:
    output = io.StringIO(newline="")
    controls.to_csv(output, index=False)
    return output.getvalue().encode("utf-8-sig")
