@echo off
rem Lance JupyterLab dans le dossier analyses.
rem Chemins relatifs uniquement : aucun chemin propre a un poste.
cd /d "%~dp0"
set "PYTHON_EXE=%OPENCELL_PYTHON%"
if "%PYTHON_EXE%"=="" if exist "%~dp0..\..\.venv\Scripts\python.exe" set "PYTHON_EXE=%~dp0..\..\.venv\Scripts\python.exe"
if "%PYTHON_EXE%"=="" if exist "%~dp0..\.venv\Scripts\python.exe" set "PYTHON_EXE=%~dp0..\.venv\Scripts\python.exe"
if not "%PYTHON_EXE%"=="" (
  "%PYTHON_EXE%" -m jupyter lab
) else (
  python -m jupyter lab
)
