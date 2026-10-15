"""Tests d'independence vis-a-vis du repertoire courant (chemins analyses/).

Verifie que la resolution centrale ``utils.paths`` :

- donne la meme racine depuis la racine du depot, ``analyses/``,
  ``analyses/notebooks/`` et un dossier temporaire ;
- ne rapporte jamais un chemin relatif au cwd ;
- produit un manifeste de jeu de donnees regenerable et coherent ;
- est bien celle utilisee par le moteur (historique, bundle) ;
- et qu'aucun chemin absolu propre a un poste ne subsiste dans le code.

Style pytest (fonctions ``test_*`` + ``assert``), executable sans pytest :

    python -X utf8 tests\\test_paths.py

depuis ``analyses/`` ou depuis la racine du depot :
``python -X utf8 analyses\\tests\\test_paths.py``.
"""
from __future__ import annotations

import json
import os
import re
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from utils import paths  # noqa: E402

# Cibles imposees : resolution independante du cwd.
CWDS = [
    ROOT.parent,                                   # racine du depot
    ROOT,                                          # analyses/
    ROOT / "notebooks",
]


@contextmanager
def dans_repertoire(path: Path):
    """Change de repertoire courant en garantissant la restauration."""
    precedent = os.getcwd()
    os.chdir(str(path))
    try:
        yield
    finally:
        os.chdir(precedent)


def test_racine_independante_du_cwd():
    attendue = ROOT.resolve()
    for cible in CWDS + [Path(tempfile.gettempdir())]:
        with dans_repertoire(cible):
            obtenue = paths.analyses_root()
            assert obtenue == attendue, (cible, obtenue, attendue)
            assert obtenue.is_absolute()
            assert (obtenue / paths.MARQUEUR).is_file(), obtenue


def test_decouverte_depuis_chaque_cible():
    attendue = ROOT.resolve()
    for cible in CWDS + [Path(tempfile.gettempdir())]:
        with dans_repertoire(cible):
            assert paths.find_analyses_root() == attendue, cible
            assert paths.find_analyses_root(cible) == attendue, cible


def test_dossiers_du_sous_projet():
    attendus = {
        paths.src_dir: ROOT / "src",
        paths.data_dir: ROOT / "data",
        paths.raw_dir: ROOT / "data" / "raw",
        paths.processed_dir: ROOT / "data" / "processed",
        paths.outputs_dir: ROOT / "data" / "outputs",
        paths.models_dir: ROOT / "models",
        paths.docs_dir: ROOT / "docs",
        paths.notebooks_dir: ROOT / "notebooks",
        paths.tests_dir: ROOT / "tests",
        paths.tools_dir: ROOT / "tools",
        paths.bundle_dir: ROOT / "models" / "final_engine",
        paths.audit_final_dir: ROOT / "data" / "outputs" / "audit_final",
        paths.predictions_dir: ROOT / "data" / "outputs" / "predictions",
    }
    for fonction, attendu in attendus.items():
        obtenu = fonction()
        assert obtenu.is_absolute(), fonction
        assert obtenu == attendu.resolve(), (obtenu, attendu)
    assert paths.dataset_path().is_file(), "dataset historique absent"
    assert paths.manifest_path() == (ROOT / "data" / "outputs" / "dataset_manifest.json").resolve()


def test_chemin_relatif_rapporte_a_la_racine_et_non_au_cwd():
    attendu = paths.dataset_path()
    for cible in CWDS + [Path(tempfile.gettempdir())]:
        with dans_repertoire(cible):
            assert paths.resolve_path("data/processed/survival_dataset.parquet") == attendu
            assert paths.resolve_path(None) is None
    # un chemin absolu est conserve tel quel
    brut = (ROOT / "data" / "processed" / "survival_dataset.parquet")
    assert paths.resolve_path(str(brut)) == attendu
    # relatif : jamais rapporte au cwd
    with dans_repertoire(Path(tempfile.gettempdir())):
        assert paths.resolve_path("data") == (ROOT / "data").resolve()


def test_chemin_relatif_portable():
    for valeur in (
        paths.relative_path(paths.dataset_path()),
        paths.relative_path("data/outputs/dataset_manifest.json"),
    ):
        assert not re.match(r"^[A-Za-z]:", valeur), valeur
        assert "\\" not in valeur, valeur
        assert valeur == valeur.replace("\\", "/"), valeur


def test_manifeste_regenerable_et_coherent():
    try:
        import pandas as pd
    except ImportError:  # pragma: no cover
        return
    dataset = paths.dataset_path()
    if not dataset.is_file():
        raise AssertionError("dataset historique absent")

    manifeste = paths.build_dataset_manifest()
    cles_requises = [
        "chemin", "sha256", "lignes", "factures", "clients",
        "paiements", "date_max", "date_generation", "filtres", "comptes",
    ]
    for cle in cles_requises:
        assert cle in manifeste, cle

    df = pd.read_parquet(dataset)
    assert manifeste["chemin"] == "data/processed/survival_dataset.parquet"
    assert not re.match(r"^[A-Za-z]:", manifeste["chemin"])
    assert manifeste["lignes"] == len(df)
    assert manifeste["factures"] == df["Invoice_ID"].nunique()
    assert manifeste["clients"] == df["End_Customer"].nunique()
    assert manifeste["paiements"] == int(df["Date_Paid"].notna().sum())
    assert manifeste["doublons_invoice_id"] == int(df["Invoice_ID"].duplicated().sum())
    attendu_max = max(
        pd.to_datetime(df[c], errors="coerce").max().date()
        for c in ("Invoice_Date", "Date_Paid", "Data_Cutoff_Date")
        if c in df.columns
    )
    assert manifeste["date_max"] == str(attendu_max)
    assert manifeste["comptes"]["lignes"] == manifeste["lignes"]

    # regenerable : on reecrit, on relit, aucune anomalie
    ecrit = paths.write_dataset_manifest()
    relu = paths.load_dataset_manifest()
    anomalies = list(paths.verify_dataset_manifest(relu))
    assert not anomalies, anomalies
    assert ecrit["sha256"] == relu["sha256"]
    assert ecrit["date_generation"] == relu["date_generation"]


def test_moteur_utilise_le_resolveur():
    """Le moteur lit l'historique et ecrit le bundle via utils.paths."""
    from prediction import final_pipeline as fp

    for cible in CWDS:
        with dans_repertoire(cible):
            assert fp._paths().dataset_path() == paths.dataset_path()
            assert fp._paths().bundle_dir() == paths.bundle_dir()
    assert fp.save_bundle.__defaults__ == (None,), fp.save_bundle.__defaults__


def test_prediction_lit_historique_depuis_la_racine():
    """``predict_payment_delay`` sans ``historical_path`` lit la racine, pas le cwd."""
    import pandas as pd

    from prediction import final_pipeline as fp

    capture = {}
    original = pd.read_parquet

    def lecteur_spychemin(chemin, *args, **kwargs):
        capture["chemin"] = str(chemin)
        raise RuntimeError("chemin resolu")

    pd.read_parquet = lecteur_spychemin
    try:
        for cible in CWDS:
            capture.clear()
            with dans_repertoire(cible):
                try:
                    fp.predict_payment_delay(
                        pd.DataFrame({"Invoice_Date": ["2026-09-15"], "Amount": [10.0]}),
                        cutoff_date="2026-08-31",
                    )
                except RuntimeError as exc:
                    assert str(exc) == "chemin resolu", exc
            assert capture.get("chemin") == str(paths.dataset_path()), capture
    finally:
        pd.read_parquet = original


def test_aucun_chemin_de_poste_dans_le_code():
    """Interdit les chemins absolus propres a un poste dans le code sources."""
    pattern = re.compile(r"[A-Za-z]:[\\/](?:Users|Projet)")
    dossiers = ["src", "tools", "tests", "notebooks"]
    fichiers = []
    for nom in dossiers:
        base = ROOT / nom
        fichiers.extend(p for p in base.rglob("*.py") if "__pycache__" not in p.parts)
    fichiers.extend(ROOT.glob("*.cmd"))
    fichiers.extend(ROOT.glob("*.ps1"))
    assert fichiers, "aucun fichier scanne"

    anomalies = []
    for fichier in fichiers:
        for numero, ligne in enumerate(
            fichier.read_text(encoding="utf-8", errors="replace").splitlines(), 1
        ):
            if pattern.search(ligne):
                anomalies.append("{}:{}".format(fichier.relative_to(ROOT), numero))

    for notebook in sorted((ROOT / "notebooks").glob("*.ipynb")):
        contenu = json.loads(notebook.read_text(encoding="utf-8"))
        for index, cellule in enumerate(contenu.get("cells", [])):
            source = "".join(cellule.get("source", []))
            for numero, ligne in enumerate(source.splitlines(), 1):
                if pattern.search(ligne):
                    anomalies.append("{}:cell{}:{}".format(notebook.name, index, numero))

    assert not anomalies, anomalies


def test_notebooks_utilisent_la_decouverte_de_racine():
    """Les notebooks ne doivent plus depiner le cwd ni un chemin de poste."""
    notebooks = sorted((ROOT / "notebooks").glob("*.ipynb"))
    assert len(notebooks) >= 6, [p.name for p in notebooks]
    fragiles = ['Path.cwd() if (Path.cwd() / "src").exists()', "if (p / 'data' / 'raw').is_dir()"]
    for notebook in notebooks:
        contenu = json.loads(notebook.read_text(encoding="utf-8"))
        source = "\n".join(
            "".join(cellule.get("source", []))
            for cellule in contenu.get("cells", [])
            if cellule.get("cell_type") == "code"
        )
        assert "_racine_analyses" in source, notebook.name
        for motif in fragiles:
            assert motif not in source, (notebook.name, motif)


if __name__ == "__main__":
    tests = [
        (nom, objet)
        for nom, objet in sorted(globals().items())
        if nom.startswith("test_") and callable(objet)
    ]
    echecs = []
    for nom, fonction in tests:
        try:
            fonction()
        except Exception as exc:  # noqa: BLE001
            echecs.append((nom, exc))
            print("ECHEC {} : {}: {}".format(nom, type(exc).__name__, exc))
        else:
            print("ok    {}".format(nom))
    print("\n{} tests, {} echec(s)".format(len(tests), len(echecs)))
    if echecs:
        sys.exit(1)
