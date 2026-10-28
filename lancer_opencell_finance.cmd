@echo off
setlocal EnableExtensions

rem Lanceur OpenCell Finance (Next.js / TypeScript)
set "APP_DIR=C:\Projet_Analyse_Survie\Opencell_Finance"
set "APP_URL=http://127.0.0.1:3000"
set "APP_PORT=3000"
set "PNPM_CMD="
set "RUNNER="

cd /d "%APP_DIR%" || (
  echo [ERREUR] Dossier introuvable : %APP_DIR%
  pause
  exit /b 1
)

rem Recherche de pnpm dans le PATH et dans les emplacements Windows usuels.
for /f "delims=" %%P in ('where pnpm.cmd 2^>nul') do if not defined PNPM_CMD set "PNPM_CMD=%%P"
if not defined PNPM_CMD if exist "%LocalAppData%\pnpm\pnpm.cmd" set "PNPM_CMD=%LocalAppData%\pnpm\pnpm.cmd"
if not defined PNPM_CMD if exist "%AppData%\npm\pnpm.cmd" set "PNPM_CMD=%AppData%\npm\pnpm.cmd"
if not defined PNPM_CMD if exist "%ProgramFiles%\nodejs\pnpm.cmd" set "PNPM_CMD=%ProgramFiles%\nodejs\pnpm.cmd"
if not defined PNPM_CMD if exist "%UserProfile%\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback\pnpm.cmd" set "PNPM_CMD=%UserProfile%\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback\pnpm.cmd"

if defined PNPM_CMD set "RUNNER=pnpm"

rem Corepack peut fournir pnpm sans l'ajouter au PATH.
if not defined RUNNER (
  where corepack.cmd >nul 2>&1
  if not errorlevel 1 set "RUNNER=corepack"
)

rem Dernier recours : npm est livr? avec Node.js et peut ex?cuter le script dev.
if not defined RUNNER (
  where npm.cmd >nul 2>&1
  if not errorlevel 1 set "RUNNER=npm"
)

if not defined RUNNER (
  echo [ERREUR] Aucun gestionnaire Node.js trouve : pnpm, Corepack ou npm.
  echo Installez Node.js LTS depuis https://nodejs.org/ puis relancez ce fichier.
  pause
  exit /b 1
)

if not exist "node_modules\.bin\next.cmd" (
  echo Installation des dependances avec %RUNNER%...
  if /i "%RUNNER%"=="pnpm" call "%PNPM_CMD%" install
  if /i "%RUNNER%"=="corepack" call corepack pnpm install
  if /i "%RUNNER%"=="npm" call npm install
  if errorlevel 1 (
    echo [ERREUR] Installation des dependances echouee.
    pause
    exit /b 1
  )
)

rem Ouvre Chrome imm?diatement, avant le d?marrage du serveur.
set "CHROME_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_EXE if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_EXE if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if defined CHROME_EXE (
  start "" "%CHROME_EXE%" --new-window "%APP_URL%"
) else (
  start "" "%APP_URL%"
)

rem D?marre le serveur dans une console s?par?e pour conserver les logs.
if /i "%RUNNER%"=="pnpm" start "OpenCell Finance - Next.js" /D "%APP_DIR%" cmd /k call "%PNPM_CMD%" dev --hostname 127.0.0.1 --port %APP_PORT%
if /i "%RUNNER%"=="corepack" start "OpenCell Finance - Next.js" /D "%APP_DIR%" cmd /k corepack pnpm dev --hostname 127.0.0.1 --port %APP_PORT%
if /i "%RUNNER%"=="npm" start "OpenCell Finance - Next.js" /D "%APP_DIR%" cmd /k npm run dev -- --hostname 127.0.0.1 --port %APP_PORT%

endlocal
exit /b 0

