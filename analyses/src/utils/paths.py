"""Resolution centrale des chemins du sous-projet ``analyses/``.

Aucun chemin n'est code en dur : la racine du sous-projet est retrouvee
depuis l'emplacement de ce module (``src/utils/paths.py``), ou, pour les
notebooks qui n'ont pas de ``__file__``, en remontant depuis un repertoire de
depart a la recherche du marqueur ``src/prediction/final_pipeline.py``.

Module sans dependance (standard lib uniquement au niveau import) : les
lecture de donnees (pandas/pyarrow) sont faites dans les fonctions de
manifeste, pour que ``dataset_path()`` reste utilisable partout, y compris
dans les tests legers.

Tous les chemins rendus sont des ``pathlib.Path`` **absolus** ; les chemins
consignes dans le manifeste de jeu de donnees sont relatifs a la racine, au
format POSIX (aucun chemin propre a un poste n'est stocke).
"""
from __future__ import annotations

import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, Optional, Union

# Marqueur de racine : fichier de reference du sous-projet.
MARQUEUR = Path("src") / "prediction" / "final_pipeline.py"
# Jeu de donnees canonique de la chaine de survie.
DATASET = Path("data") / "processed" / "survival_dataset.parquet"
# Manifeste de jeu de donnees (sortie, versionnee par regeneration).
MANIFESTE = Path("data") / "outputs" / "dataset_manifest.json"
SCHEMA_MANIFESTE = 1

__all__ = [
    "MARQUEUR",
    "DATASET",
    "MANIFESTE",
    "SCHEMA_MANIFESTE",
    "analyses_root",
    "find_analyses_root",
    "src_dir",
    "data_dir",
    "raw_dir",
    "processed_dir",
    "outputs_dir",
    "models_dir",
    "docs_dir",
    "notebooks_dir",
    "tests_dir",
    "tools_dir",
    "dataset_path",
    "manifest_path",
    "bundle_dir",
    "audit_final_dir",
    "predictions_dir",
    "relative_path",
    "resolve_path",
    "sha256_file",
    "build_dataset_manifest",
    "write_dataset_manifest",
    "load_dataset_manifest",
    "verify_dataset_manifest",
]


# ---------------------------------------------------------------------------
# Racine du sous-projet
# ---------------------------------------------------------------------------
def analyses_root() -> Path:
    """Racine ``analyses/`` deduite de l'emplacement de ce module.

    Fonctionne quel que soit le repertoire courant : ``paths.py`` se trouve en
    ``analyses/src/utils/paths.py``, d'ou trois remontees.
    """
    return Path(__file__).resolve().parents[2]


def find_analyses_root(start: Union[str, Path, None] = None) -> Path:
    """Racine ``analyses/`` en partant d'un repertoire (notebooks, tests).

    Recherche, dans l'ordre :

    1. ``start`` puis ses parents, a la recherche du marqueur ;
    2. les sous-dossiers directs et indirects (``x/analyses``,
       ``x/y/analyses``) des memes parents, pour couvrir un lancement depuis la
       racine du depot (``projet_opencell/``) ou de son parent.

    Raises
    ------
    FileNotFoundError
        Si aucune racine n'est identifiable.
    """
    debut = Path(start).resolve() if start is not None else Path.cwd().resolve()
    parents = [debut, *debut.parents]

    for base in parents:
        if (base / MARQUEUR).is_file():
            return base

    for base in parents:
        for motif in ("*/analyses", "*/*/analyses"):
            for candidat in sorted(base.glob(motif)):
                if (candidat / MARQUEUR).is_file():
                    return candidat

    raise FileNotFoundError(
        "Racine analyses/ introuvable depuis '{}' : lancez la commande depuis "
        "le depot ou son dossier analyses/.".format(debut)
    )


# ---------------------------------------------------------------------------
# Dossiers du sous-projet
# ---------------------------------------------------------------------------
def _under(*parts: Union[str, Path]) -> Path:
    return analyses_root().joinpath(*parts)


def src_dir() -> Path:
    return _under("src")


def data_dir() -> Path:
    return _under("data")


def raw_dir() -> Path:
    return _under("data", "raw")


def processed_dir() -> Path:
    return _under("data", "processed")


def outputs_dir() -> Path:
    return _under("data", "outputs")


def models_dir() -> Path:
    return _under("models")


def docs_dir() -> Path:
    return _under("docs")


def notebooks_dir() -> Path:
    return _under("notebooks")


def tests_dir() -> Path:
    return _under("tests")


def tools_dir() -> Path:
    return _under("tools")


def dataset_path() -> Path:
    """Dataset canonique ``data/processed/survival_dataset.parquet``."""
    return _under(DATASET)


def manifest_path() -> Path:
    """Manifeste ``data/outputs/dataset_manifest.json``."""
    return _under(MANIFESTE)


def bundle_dir() -> Path:
    """Dossier du bundle de production ``models/final_engine``."""
    return _under("models", "final_engine")


def audit_final_dir() -> Path:
    """Dossier de l'audit final ``data/outputs/audit_final``."""
    return _under("data", "outputs", "audit_final")


def predictions_dir() -> Path:
    """Dossier des exports de prediction ``data/outputs/predictions``."""
    return _under("data", "outputs", "predictions")


def resolve_path(path: Union[str, Path, None]) -> Optional[Path]:
    """Normalise un chemin recu par parametre.

    - ``None`` -> ``None`` ;
    - absolu -> tel quel (resolu) ;
    - relatif -> rapporte a la racine ``analyses/``, jamais au cwd.
    """
    if path is None:
        return None
    p = Path(path)
    if not p.is_absolute():
        p = analyses_root() / p
    return p.resolve()


def relative_path(path: Union[str, Path]) -> str:
    """Chemin relatif a la racine, format POSIX (pour manifestes et rapports)."""
    p = Path(path)
    if p.is_absolute():
        try:
            p = p.resolve().relative_to(analyses_root())
        except ValueError:
            return p.as_posix()
    return p.as_posix()


def sha256_file(path: Union[str, Path], chunk_size: int = 1024 * 1024) -> str:
    """Empreinte SHA-256 d'un fichier (lecture par blocs)."""
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


# ---------------------------------------------------------------------------
# Manifeste du jeu de donnees
# ---------------------------------------------------------------------------
# Definitions explicitement conservees : la meme regle produit toujours les
# memes comptes, quel que soit l'ordre des lectures.
FILTRES: Dict[str, str] = {
    "lignes": "toutes les lignes du fichier",
    "factures": "distincts Invoice_ID",
    "clients": "distincts End_Customer",
    "paiements": "lignes avec Date_Paid renseigne",
    "payees_avant_coupure": "lignes avec Event == 1 (payees avant la coupure)",
    "censurees": "lignes avec Event == 0",
    "eligibles": "lignes avec Survival_Eligible == True",
    "date_max": "maximum sur Invoice_Date, Date_Paid et Data_Cutoff_Date",
}


def build_dataset_manifest(dataset: Union[str, Path, None] = None) -> Dict[str, Any]:
    """Construit le manifeste du jeu de donnees (comptes, empreinte, dates).

    Le chemin consigne est relatif a la racine ``analyses/`` : aucun chemin de
    poste n'apparait dans la sortie.
    """
    import pandas as pd

    path = resolve_path(dataset) or dataset_path()
    if not path.is_file():
        raise FileNotFoundError(
            "Jeu de donnees introuvable : {}".format(path)
        )

    df = pd.read_parquet(path)
    compte_cols = ["Invoice_Date", "Date_Paid", "Data_Cutoff_Date"]
    date_cols = [c for c in compte_cols if c in df.columns]

    dates: Dict[str, Optional[str]] = {}
    for col in date_cols:
        values = pd.to_datetime(df[col], errors="coerce").dropna()
        dates[col] = str(values.max().date()) if len(values) else None
    date_max = max((v for v in dates.values() if v), default=None)

    has_invoice = "Invoice_ID" in df.columns
    has_customer = "End_Customer" in df.columns
    has_paid = "Date_Paid" in df.columns
    has_event = "Event" in df.columns
    has_eligible = "Survival_Eligible" in df.columns

    factures = int(df["Invoice_ID"].nunique()) if has_invoice else None
    clients = int(df["End_Customer"].nunique()) if has_customer else None
    paiements = int(df["Date_Paid"].notna().sum()) if has_paid else None
    payees = int((df["Event"] == 1).sum()) if has_event else None
    censurees = int((df["Event"] == 0).sum()) if has_event else None
    eligibles = (
        int(df["Survival_Eligible"].fillna(False).astype(bool).sum())
        if has_eligible
        else None
    )
    doublons = int(df["Invoice_ID"].duplicated().sum()) if has_invoice else None

    manifest: Dict[str, Any] = {
        "schema_version": SCHEMA_MANIFESTE,
        "jeu_de_donnees": "survival_dataset",
        "chemin": relative_path(path),
        "sha256": sha256_file(path),
        "taille_octets": int(path.stat().st_size),
        "lignes": int(len(df)),
        "colonnes": [str(c) for c in df.columns],
        "factures": factures,
        "clients": clients,
        "paiements": paiements,
        "payees_avant_coupure": payees,
        "censurees": censurees,
        "eligibles": eligibles,
        "doublons_invoice_id": doublons,
        "date_max": date_max,
        "date_max_par_colonne": dates,
        "comptes": {
            "lignes": int(len(df)),
            "factures": factures,
            "clients": clients,
            "paiements": paiements,
            "payees_avant_coupure": payees,
            "censurees": censurees,
            "eligibles": eligibles,
        },
        "filtres": dict(FILTRES),
        "date_generation": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "environnement": {
            "python": sys.version.split()[0],
            "pandas": getattr(pd, "__version__", "inconnu"),
        },
    }
    return manifest


def write_dataset_manifest(
    dataset: Union[str, Path, None] = None,
    sortie: Union[str, Path, None] = None,
) -> Dict[str, Any]:
    """Ecrit le manifeste JSON et retourne le dictionnaire genere."""
    manifest = build_dataset_manifest(dataset)
    cible = resolve_path(sortie) or manifest_path()
    cible.parent.mkdir(parents=True, exist_ok=True)
    with cible.open("w", encoding="utf-8") as stream:
        json.dump(manifest, stream, ensure_ascii=False, indent=2, default=str)
        stream.write("\n")
    return manifest


def load_dataset_manifest(
    chemin: Union[str, Path, None] = None,
) -> Dict[str, Any]:
    """Lit le manifeste existant (sans le regenerer)."""
    source = resolve_path(chemin) or manifest_path()
    with Path(source).open(encoding="utf-8") as stream:
        return json.load(stream)


def verify_dataset_manifest(
    manifest: Optional[Dict[str, Any]] = None,
    dataset: Union[str, Path, None] = None,
) -> Iterator[str]:
    """Recontrole le manifeste contre le fichier de donnees ; yields anomalies."""
    attendu = manifest if manifest is not None else build_dataset_manifest(dataset)
    actuel = build_dataset_manifest(dataset)
    for key in (
        "chemin",
        "sha256",
        "taille_octets",
        "lignes",
        "factures",
        "clients",
        "paiements",
        "payees_avant_coupure",
        "censurees",
        "eligibles",
        "doublons_invoice_id",
        "date_max",
    ):
        if attendu.get(key) != actuel.get(key):
            yield "{} : manifeste {!r} != fichier {!r}".format(
                key, attendu.get(key), actuel.get(key)
            )
    if not Path(actuel["chemin"]).is_absolute():
        # le chemin du manifeste est relatif : il doit remonter a la racine
        if not (analyses_root() / actuel["chemin"]).is_file():
            yield "chemin : {!r} introuvable depuis la racine".format(actuel["chemin"])
