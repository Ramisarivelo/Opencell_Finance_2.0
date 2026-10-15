"""Contrôle local de livraison : syntaxe, fichiers privés et notebooks sans résultats.

Exécuter depuis la racine : python tools/check_release.py
Ce contrôle ne remplace pas la revue humaine ni un scanner de secrets spécialisé.
"""
from pathlib import Path
import ast
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
PRIVATE_DIRS = {"__pycache__", ".pytest_cache", ".ipynb_checkpoints", ".build-env",
                ".venv", ".venv-app", "Prediction_delai_reglement", "projet_delai_reglement"}
PRIVATE_EXT = {".parquet", ".pkl", ".joblib", ".db", ".sqlite", ".sqlite3",
               ".pem", ".key", ".pfx", ".zip", ".xlsx", ".xls", ".xlsm"}
TEMPLATE = Path("MRR/referentiel_forecast_modele.xlsx")


def check(root=ROOT):
    errors = []
    files = 0
    for path in root.rglob("*"):
        relative = path.relative_to(root)
        if ".git" in relative.parts:
            continue
        if path.is_dir():
            if path.name in PRIVATE_DIRS or path.name.startswith(".venv"):
                errors.append(f"Dossier local à exclure : {relative}")
            continue
        files += 1
        if path.name == ".env" or (path.name.startswith(".env.") and path.name != ".env.example") or path.name == "secrets.toml":
            errors.append(f"Configuration privée : {relative}")
            continue
        in_data = relative.parts[0] in {"data", "MRR"} or relative.parts[:2] in {("analyses", "data"), ("analyses", "models")}
        if relative != TEMPLATE and ((in_data and path.name != ".gitkeep") or path.suffix.lower() in PRIVATE_EXT):
            errors.append(f"Donnée ou artefact à exclure : {relative}")
        if path.suffix == ".py":
            try:
                ast.parse(path.read_text(encoding="utf-8-sig"), filename=str(relative))
            except (SyntaxError, UnicodeError) as exc:
                errors.append(f"Syntaxe {relative}: {exc}")
        if path.suffix == ".ipynb":
            notebook = json.loads(path.read_text(encoding="utf-8-sig"))
            if any(c.get("outputs") or c.get("execution_count") is not None or c.get("attachments") for c in notebook["cells"]):
                errors.append(f"Sorties ou pièces jointes : {relative}")
        if path.suffix in {".py", ".ipynb", ".md", ".txt", ".json", ".toml", ".ps1"}:
            text = path.read_text(encoding="utf-8-sig")
            patterns = [r"gh[pousr]_[A-Za-z0-9]{30,}", r"AKIA[0-9A-Z]{16}", r"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----"]
            if any(re.search(pattern, text) for pattern in patterns):
                errors.append(f"Secret potentiel : {relative}")
    for line in (root / ".env.example").read_text(encoding="utf-8-sig").splitlines():
        if "=" not in line or line.startswith("#"):
            continue
        key, value = line.split("=", 1)
        if any(part in key for part in ("SECRET", "TOKEN", "PASSWORD", "WORKSPACE_ID", "DATASET_ID", "TENANT_ID", "CLIENT_ID", "COMPANY_ID")) and value.strip():
            errors.append(f"Valeur privée renseignée dans .env.example : {key}")
    from openpyxl import load_workbook
    with (root / TEMPLATE).open("rb") as stream:
        workbook = load_workbook(stream, read_only=True, data_only=False)
        try:
            if any(sheet.max_row != 1 for sheet in workbook):
                errors.append("Le modèle de référentiel doit contenir uniquement ses en-têtes.")
        finally:
            workbook.close()
    return {"files_checked": files, "errors": errors}


if __name__ == "__main__":
    result = check()
    print(json.dumps(result, ensure_ascii=False, indent=2))
    sys.exit(bool(result["errors"]))
