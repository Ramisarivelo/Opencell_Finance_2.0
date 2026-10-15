import sys
from pathlib import Path
import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from opencell.export.excel import EXPORT_COLUMNS

path = Path(__file__).resolve().parents[1] / "MRR" / "Revenue.xlsx"
workbook = openpyxl.load_workbook(path, data_only=False)
try:
    for name in ("Forecast BC", "Forecast MC", "Forecast WC"):
        headers = tuple(cell.value for cell in workbook[name][1])
        print(name, len(headers), headers == EXPORT_COLUMNS)
        if headers != EXPORT_COLUMNS:
            print("REFERENCE:", headers)
            print("EXPORT:", EXPORT_COLUMNS)
            raise SystemExit(1)
finally:
    workbook.close()
