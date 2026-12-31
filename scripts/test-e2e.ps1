# Run E2E Tests across all services
param(
    [string]$Target = "all"
)

$ErrorActionPreference = "Continue"
$env:NO_PROXY = if ($env:NO_PROXY) { "$env:NO_PROXY,localhost,127.0.0.1" } else { "localhost,127.0.0.1" }
$env:no_proxy = $env:NO_PROXY
$passed = @()
$failed = @()
$skipped = @()

function Get-FailureSummary {
    param([object[]]$OutputLines)
    $textLines = $OutputLines | ForEach-Object { "$_" }
    $highlights = $textLines | Where-Object {
        $_ -match '^\s*(FAIL\s+|●\s+|---\s+FAIL:|FAIL\t|Error:|npm error|Test Suites:.*failed|Tests:.*failed|cannot find|undefined:)'
    } | Select-Object -First 15
    if (-not $highlights -or $highlights.Count -eq 0) {
        $highlights = $textLines | Select-Object -Last 10
    }
    return ($highlights -join "`n      ")
}

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host " Running E2E Tests (Target: $Target)" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

# TypeScript Services with e2e
$tsServices = @(
    "services/api-gateway",
    "services/delivery-service",
    "services/notification-service",
    "services/realtime-service",
    "services/user-service"
)

# Go Services with e2e
$goServices = @(
    "services/analytics-service",
    "services/driver-service",
    "services/media-service",
    "services/payment-service",
    "services/search-service"
)

if ($Target -ne "all") {
    $tsServices = @($tsServices | Where-Object { $_ -match $Target })
    $goServices = @($goServices | Where-Object { $_ -match $Target })
}

foreach ($srv in $tsServices) {
    if (Test-Path "$srv/test/jest-e2e.json") {
        Write-Host "`n---> Running E2E Tests for $srv (Node/Jest)..." -ForegroundColor Yellow
        $output = @()
        npm --prefix $srv run test:e2e -- --passWithNoTests 2>&1 | ForEach-Object {
            $line = if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
            $output += $line
            Write-Host $line
        }
        $exitCode = $LASTEXITCODE
        if ($exitCode -ne 0) {
            Write-Host "[FAIL] E2E tests failed in $srv (exit $exitCode)" -ForegroundColor Red
            $failed += [PSCustomObject]@{
                Project = $srv
                Kind    = "Node/Jest E2E"
                Code    = $exitCode
                Summary = Get-FailureSummary -OutputLines $output
            }
        } else {
            Write-Host "[PASS] E2E tests passed in $srv" -ForegroundColor Green
            $passed += $srv
        }
    } else {
        Write-Host "[SKIP] $srv (no test/jest-e2e.json)" -ForegroundColor DarkGray
        $skipped += $srv
    }
}

foreach ($srv in $goServices) {
    if ((Test-Path "$srv/go.mod") -and (Test-Path "$srv/test/e2e")) {
        Write-Host "`n---> Running E2E Tests for $srv (Go)..." -ForegroundColor Yellow
        Push-Location $srv
        try {
            $output = @()
            go test -v ./test/e2e/... 2>&1 | ForEach-Object {
                $line = if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
                $output += $line
                Write-Host $line
            }
            $exitCode = $LASTEXITCODE
            if ($exitCode -ne 0) {
                Write-Host "[FAIL] E2E tests failed in $srv (exit $exitCode)" -ForegroundColor Red
                $failed += [PSCustomObject]@{
                    Project = $srv
                    Kind    = "Go E2E"
                    Code    = $exitCode
                    Summary = Get-FailureSummary -OutputLines $output
                }
            } else {
                Write-Host "[PASS] E2E tests passed in $srv" -ForegroundColor Green
                $passed += $srv
            }
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "[SKIP] $srv (no test/e2e directory)" -ForegroundColor DarkGray
        $skipped += $srv
    }
}

Write-Host "`n==========================================" -ForegroundColor Cyan
Write-Host " E2E TEST SUMMARY (Target: $Target)" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ("  Passed : {0}" -f $passed.Count) -ForegroundColor Green
Write-Host ("  Failed : {0}" -f $failed.Count) -ForegroundColor $(if ($failed.Count -gt 0) { "Red" } else { "Green" })
if ($skipped.Count -gt 0) {
    Write-Host ("  Skipped: {0} ({1})" -f $skipped.Count, ($skipped -join ", ")) -ForegroundColor DarkGray
}

if ($failed.Count -gt 0) {
    Write-Host "`n  Failed E2E Test Targets:" -ForegroundColor Red
    foreach ($item in $failed) {
        Write-Host ("    - {0} [{1}] (exit {2})" -f $item.Project, $item.Kind, $item.Code) -ForegroundColor Red
        if ($item.Summary) {
            Write-Host ("      {0}" -f $item.Summary) -ForegroundColor DarkRed
        }
    }
    Write-Host "`n E2E tests finished with $($failed.Count) failure(s)" -ForegroundColor Red
    exit 1
} else {
    Write-Host "`n All E2E tests passed successfully!" -ForegroundColor Green
    exit 0
}
