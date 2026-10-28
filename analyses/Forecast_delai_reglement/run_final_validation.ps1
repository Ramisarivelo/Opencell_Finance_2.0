$ErrorActionPreference = "Stop"
$project = "C:\\Projet_Analyse_Survie\\Opencell_Finance_BIOS\\Forecast_delai_reglement"
Set-Location $project
$report = Join-Path $project "data\reports\final_validation_report.md"
New-Item -ItemType Directory -Force -Path (Split-Path $report) | Out-Null
$log = [System.Collections.Generic.List[string]]::new()
$log.Add("# Final validation report")
$log.Add("Date: $(Get-Date -Format o)")
$log.Add("")

$config = Join-Path $project "src\opencell_payment\config.py"
$lines = Get-Content -LiteralPath $config -Encoding UTF8
$updated = $lines | Where-Object { $_ -notmatch '"Revenue sub-category",' }
Set-Content -LiteralPath $config -Value $updated -Encoding UTF8
if ((Select-String -LiteralPath $config -Pattern '"Revenue sub-category",' -Quiet)) { throw "OD-07 non appliquée" }
$log.Add("- OD-07 applied; Revenue sub-category removed from canonical key.")

function Run-Step([string]$name, [string]$command) {
  $log.Add("")
  $log.Add("## $name")
  $log.Add("Command: " + $command)
  $output = & cmd.exe /c $command 2>&1
  $code = $LASTEXITCODE
  $log.Add("Return code: $code")
  $log.Add('```text')
  $log.Add(($output -join "`n"))
  $log.Add('```')
  if ($code -ne 0) { $script:failed = $true }
}

$failed = $false
Run-Step "Tests dépôt" "python -m pytest -q"
Run-Step "Tests info Power BI et prédiction" "python -m pytest -q info\\powerbi info\\prediction"
Run-Step "T2 identité canonique" "python scripts\\build_canonical_events.py"
Run-Step "T3 cibles de survie" "python scripts\\build_survival_targets.py"
Run-Step "T4 baselines" "python scripts\\run_baselines_eda.py"
Run-Step "T5 validation temporelle" "python scripts\\run_temporal_validation.py"
Run-Step "T6 features" "python scripts\\run_feature_engineering.py"
Run-Step "T7 Kaplan-Meier" "python scripts\\run_kaplan_meier.py"
Run-Step "T8 Cox" "python scripts\\run_cox.py"
Run-Step "T9 RSF" "python scripts\\run_rsf.py"
Run-Step "T10 calibration" "python scripts\\run_interval_calibration.py"
Run-Step "T10-T16 état" "python scripts\\finalize_remaining_tasks.py"

$log.Add("")
$log.Add("## Result")
$log.Add($(if($failed){"REMAINING ERRORS: at least one step failed."}else{"All steps completed successfully."}))
Set-Content -LiteralPath $report -Value $log -Encoding UTF8
Write-Host "Rapport : $report"
if ($failed) { exit 1 } else { exit 0 }
