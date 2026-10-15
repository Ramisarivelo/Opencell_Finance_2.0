"""Contrôles de publication et d'intégrité des données d'entrée."""
import json
import sys
from pathlib import Path
import shutil
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from prediction import assurance


def test_snapshot_is_timestamped_and_reloadable():
    frame = pd.DataFrame({
        "Invoice_ID": ["i1"], "Invoice_Date": ["2026-01-01"],
        "Date_Paid": ["2026-01-10"], "End_Customer": ["c1"],
    })
    root = ROOT / "data" / "outputs" / "_test_assurance_snapshot"
    shutil.rmtree(root, ignore_errors=True)
    root.mkdir(parents=True)
    path = assurance.capture_snapshot(frame, root, "test")
    loaded, meta = assurance.history_asof(root, pd.Timestamp.now())
    assert loaded.astype(str).equals(frame.astype(str))
    assert meta["rows"] == 1
    assert path.exists()


def test_amount_requires_stable_line_identity():
    frame = pd.DataFrame({
        "Invoice ID": ["i1", "i1"], "Invoice Line ID": ["l1", "l2"],
        "Period": [1, 1], "Base Amount Ex VAT": [100, 50],
    })
    out = assurance.verified_amounts(frame)
    assert out.loc[0, "Amount_Verified"]
    assert out.loc[0, "Verified_Amount"] == 150


def test_amount_blocks_missing_line_identity():
    frame = pd.DataFrame({
        "Invoice ID": ["i1"], "Invoice Line ID": [None],
        "Period": [1], "Base Amount Ex VAT": [100],
    })
    out = assurance.verified_amounts(frame)
    assert not out.loc[0, "Amount_Verified"]
    assert "missing_stable_line_id" in out.loc[0, "Amount_Issues"]


def test_promotion_gate_blocks_missing_evidence():
    gate = assurance.promotion_gate({"gain_pct": 3, "fold_win_rate": .7})
    assert not gate["allowed"]
    assert "snapshot_availability" in gate["blocking_reasons"]


def test_promotion_gate_accepts_complete_evidence():
    gate = assurance.promotion_gate({
        "snapshot_availability": True, "amounts_reconciled": True,
        "independent_validation": True, "gain_pct": 3,
        "fold_win_rate": .7, "ci_upper": -.1,
        "survival_noninferior": True, "manifest_verified": True,
    })
    assert gate["allowed"]


def test_manifest_detects_modified_file():
    root = ROOT / "data" / "outputs" / "_test_assurance_manifest"
    root.mkdir(parents=True, exist_ok=True)
    f = root / "x.txt"
    f.write_text("a", encoding="utf-8")
    manifest = assurance.make_manifest(root, [f], {})
    f.write_text("b", encoding="utf-8")
    try:
        assurance.verify_manifest(root, manifest)
    except ValueError:
        return
    raise AssertionError("Un fichier modifie a ete accepte")


if __name__ == "__main__":
    tests = [v for k, v in globals().items() if k.startswith("test_")]
    for test in tests:
        test()
        print("[PASS]", test.__name__)
    print(f"\n{len(tests)} passed, 0 failed")
