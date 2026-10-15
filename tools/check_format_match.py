# -*- coding: utf-8 -*-
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import openpyxl
from opencell.export.excel import _format_for

ref = openpyxl.load_workbook(r"MRR\Revenue.xlsx")
src = ref["Forecast BC"]
cols = {
    "G": "Invoice ID",
    "H": "VAT rate",
    "I": "Invoice Line ID",
    "M": "Invoice date",
    "Y": "Base Amount Ex VAT",
    "Z": "Amount Inc VAT",
    "AA": "Amount VAT",
}
print("--- Revenue.xlsx (Forecast BC) ---")
ref_values = {}
for c, n in cols.items():
    cell = src[c + "2"]
    ref_values[c] = cell.number_format
    val = cell.value
    print(f"{c} {n}: fmt={cell.number_format!r} val={val!r} type={type(val).__name__}")

print("--- Export actuel (_format_for) ---")
export_values = {
    "G": _format_for("Invoice ID"),
    "H": _format_for("VAT rate"),
    "I": _format_for("Invoice Line ID"),
    "M": _format_for("Invoice date"),
    "Y": _format_for("Base Amount Ex VAT"),
    "Z": _format_for("Amount Inc VAT"),
    "AA": _format_for("Amount VAT"),
}
for c, n in cols.items():
    match = "OK" if export_values[c] == ref_values[c] else "DIFF"
    print(f"{c} {n}: fmt={export_values[c]!r} [{match}]")

ref.close()
ok = all(export_values[c] == ref_values[c] for c in cols)
print("ALL FORMATS MATCH:", ok)
sys.exit(0 if ok else 1)
