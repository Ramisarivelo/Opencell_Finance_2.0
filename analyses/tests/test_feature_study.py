import sys
from pathlib import Path
import pandas as pd
sys.path.insert(0, str(Path(__file__).parents[1] / "src"))
from prediction.feature_study import add_pit_features, TARGET_LEAK, _cols

def test_history_excludes_same_day_invoice_and_payment():
    d=pd.DataFrame({"Invoice_ID":["a","b","c"],"End_Customer":["x","x","x"],
      "Invoice_Date":pd.to_datetime(["2024-01-01","2024-01-01","2024-01-02"]),
      "Date_Paid":pd.to_datetime(["2024-01-01","2024-01-02","2024-01-03"]),
      "Amount":[1,2,3]})
    x=add_pit_features(d).set_index("Invoice_ID")
    assert x.loc["a","Hist_Invoice_Count"]==0
    assert x.loc["b","Hist_Invoice_Count"]==0
    assert x.loc["c","Hist_Invoice_Count"]==2
    assert x.loc["c","Hist_Paid_Count"]==1

def test_feature_sets_contain_no_target_leak():
    cols=set(sum((_cols(k) for k in ["minimal","business","enriched","client_history","full_authorized"]),[]))
    assert not cols.intersection(TARGET_LEAK)


def _run_all() -> int:
    tests=[(n,f) for n,f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    failed=0
    for name,fn in tests:
        try:
            fn(); print(f"[PASS] {name}")
        except Exception as exc:
            failed+=1; print(f"[FAIL] {name} : {type(exc).__name__}: {exc}")
    print(f"\n{len(tests)-failed} passed, {failed} failed / {len(tests)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())
