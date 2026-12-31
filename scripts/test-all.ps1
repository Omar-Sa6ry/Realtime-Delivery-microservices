# Run ALL Unit and E2E Tests across all services and packages, continuing
# through failures so a single summary at the end reports every failing target.
param(
    [string]$Target = "all"
)

$ErrorActionPreference = "Continue"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$unitExit = 0
$e2eExit = 0

Write-Host "==========================================" -ForegroundColor Magenta
Write-Host " FULL TEST SUITE (Unit + E2E) | Target: $Target" -ForegroundColor Magenta
Write-Host "==========================================" -ForegroundColor Magenta

& "$scriptDir\test-unit.ps1" -Target $Target
$unitExit = $LASTEXITCODE

& "$scriptDir\test-e2e.ps1" -Target $Target
$e2eExit = $LASTEXITCODE

Write-Host "`n==========================================" -ForegroundColor Magenta
Write-Host " FINAL COMBINED TEST SUMMARY" -ForegroundColor Magenta
Write-Host "==========================================" -ForegroundColor Magenta
Write-Host ("  Unit Tests : {0}" -f $(if ($unitExit -eq 0) { "PASS" } else { "FAIL (exit $unitExit)" })) -ForegroundColor $(if ($unitExit -eq 0) { "Green" } else { "Red" })
Write-Host ("  E2E Tests  : {0}" -f $(if ($e2eExit -eq 0) { "PASS" } else { "FAIL (exit $e2eExit)" })) -ForegroundColor $(if ($e2eExit -eq 0) { "Green" } else { "Red" })

if ($unitExit -ne 0 -or $e2eExit -ne 0) {
    Write-Host "`n Some tests failed. Scroll up to the UNIT / E2E summaries for exact failing targets and error lines." -ForegroundColor Red
    exit 1
}

Write-Host "`n All Unit and E2E tests passed!" -ForegroundColor Green
exit 0
