# -*- mode: python ; coding: utf-8 -*-
"""Recette PyInstaller : dossier dist/OpencellForecast avec OpencellForecast.exe.

Lancer depuis la racine du dépôt via packaging/build_exe.ps1.
"""
from pathlib import Path

from PyInstaller.utils.hooks import collect_all, collect_submodules, copy_metadata

ROOT = Path(SPECPATH).resolve().parent

datas = [
    (str(ROOT / "app.py"), "."),
    (str(ROOT / ".streamlit" / "config.toml"), ".streamlit"),
    (str(ROOT / "static"), "static"),
    (str(ROOT / "opencell" / "assets"), "opencell/assets"),
    # Pages de st.navigation : scripts lus depuis le disque, pas depuis l'archive compilée.
    (str(ROOT / "opencell" / "ui" / "pages"), "opencell/ui/pages"),
]
datas += [(str(ROOT / "MRR" / "referentiel_forecast_modele.xlsx"), "MRR")]
binaries = []
hiddenimports = collect_submodules("opencell")

for package in ("streamlit", "pyarrow"):
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(package)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden
for package in ("streamlit", "pandas", "openpyxl", "msal", "requests", "python-dotenv", "pyarrow"):
    datas += copy_metadata(package)
hiddenimports += ["xlrd", "openpyxl", "msal", "requests", "dotenv"]

a = Analysis(
    [str(ROOT / "packaging" / "launcher.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "matplotlib", "IPython", "notebook", "jupyter", "lifelines", "sksurv",
              "sklearn", "scipy", "statsmodels", "pytest", "playwright"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="OpencellForecast",
    console=True,
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="OpencellForecast", upx=False)
