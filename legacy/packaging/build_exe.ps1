# Construit dist\OpencellForecast\OpencellForecast.exe puis dist\OpencellForecast-<version>.zip.
# Usage, depuis n'importe où :  powershell -ExecutionPolicy Bypass -File packaging\build_exe.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$python = Join-Path $root ".build-env\Scripts\python.exe"
if (!(Test-Path $python)) {
    Write-Host "Création de l'environnement de build .build-env"
    python -m venv .build-env
}
& $python -m pip install --quiet --upgrade pip
& $python -m pip install --quiet -r requirements.txt -r packaging\requirements-build.txt

& $python -m PyInstaller --noconfirm --clean --distpath dist --workpath build packaging\opencell.spec
if ($LASTEXITCODE -ne 0) { throw "Échec de PyInstaller." }

$version = & $python -c "import opencell; print(opencell.__version__)"
$zip = Join-Path $root "dist\OpencellForecast-$version.zip"
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path (Join-Path $root "dist\OpencellForecast") -DestinationPath $zip
Write-Host "Exécutable : dist\OpencellForecast\OpencellForecast.exe"
Write-Host "Archive    : $zip"
