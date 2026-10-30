"""Contrôle en lecture seule des trois clôtures prospectives T15.

Le script ne complète aucune valeur et ne publie rien. Il valide uniquement des
registres réellement gelés puis signale les contrôles impossibles si les preuves
postérieures ne sont pas encore disponibles.
"""
from __future__ import annotations
import argparse, hashlib, json
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DIR = ROOT / "data" / "t15" / "prospective_closures"
REQUIRED = {
    "event_id", "scenario", "client_id", "invoice_id", "invoice_date",
    "prediction_cutoff_date", "predicted_payment_date", "prediction_method",
    "prediction_status", "source_snapshot", "source_sha256", "prediction_code_version",
}
EVAL_COLUMNS = {"observation_snapshot", "observation_sha256", "observed_paid_date", "match_status", "match_method"}

def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()

def check_file(path: Path) -> tuple[list[str], list[str], dict]:
    errors, warnings = [], []
    try:
        df = pd.read_csv(path)
    except Exception as exc:
        return [f"LECTURE: {exc}"], [], {"file": str(path)}
    missing = sorted(REQUIRED - set(df.columns))
    if missing:
        errors.append("colonnes obligatoires absentes: " + ", ".join(missing))
    if not missing:
        for col in ("invoice_date", "prediction_cutoff_date", "predicted_payment_date"):
            df[col] = pd.to_datetime(df[col], errors="coerce")
        if df["event_id"].isna().any() or (df["event_id"].astype(str).str.strip() == "").any():
            errors.append("event_id vide")
        if df.duplicated(["event_id", "scenario"]).any():
            errors.append("doublon event_id/scenario")
        if df["prediction_cutoff_date"].isna().any():
            errors.append("date d'arrêté invalide")
        else:
            bad_month_end = df["prediction_cutoff_date"].dt.is_month_end == False
            if bad_month_end.any(): errors.append("l'arrêté n'est pas une fin de mois")
        bad_order = df["predicted_payment_date"].notna() & (df["predicted_payment_date"] < df["prediction_cutoff_date"])
        if bad_order.any(): errors.append("date prédite antérieure à l'arrêté")
        bad_invoice = df["predicted_payment_date"].notna() & (df["predicted_payment_date"] < df["invoice_date"])
        if bad_invoice.any(): errors.append("date prédite antérieure à la facture")
        grouped = df.dropna(subset=["predicted_payment_date"]).groupby("event_id")["predicted_payment_date"].nunique()
        if (grouped > 1).any(): errors.append("dates différentes entre scénarios d'un même événement")
        if df["source_snapshot"].isna().any() or df["source_sha256"].isna().any(): errors.append("preuve du snapshot absente")
        if df["prediction_code_version"].isna().any(): errors.append("version de code absente")
        if not set(df["prediction_status"].dropna().astype(str)).issubset({"experimental_baseline", "candidate", "review"}):
            warnings.append("statut de prédiction non standard")
    info = {"file": str(path), "rows": int(len(df)), "sha256_file": sha256(path), "errors": errors, "warnings": warnings}
    return errors, warnings, info

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--directory", type=Path, default=DEFAULT_DIR)
    parser.add_argument("--output", type=Path, default=ROOT / "data" / "t15" / "prospective_protocol_report.json")
    args = parser.parse_args()
    files = sorted(args.directory.glob("*.csv"))
    reports, errors, warnings = [], [], []
    if len(files) != 3:
        errors.append(f"trois registres attendus, {len(files)} trouvé(s)")
    for path in files:
        e, w, info = check_file(path); reports.append(info); errors.extend([f"{path.name}: {x}" for x in e]); warnings.extend([f"{path.name}: {x}" for x in w])
    cutoffs = []
    for item in reports:
        if item.get("errors"): continue
        try:
            cutoffs.append(pd.read_csv(item["file"])["prediction_cutoff_date"].iloc[0])
        except Exception: pass
    unique = sorted(set(map(str, cutoffs)))
    if len(unique) != 3: errors.append("les trois arrêtés ne sont pas distincts")
    result = {
        "task": "T15",
        "protocol": "three_prospective_closures",
        "read_only": True,
        "publication_authorized": False,
        "status": "BLOCKED" if errors else "PENDING_OBSERVATION",
        "blocking_errors": errors,
        "warnings": warnings,
        "registers": reports,
        "required_next_step": "ajouter une extraction postérieure et renseigner les paiements observés sans modifier les prédictions gelées",
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if errors else 0

if __name__ == "__main__":
    raise SystemExit(main())
