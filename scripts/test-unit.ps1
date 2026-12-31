# Run Unit Tests across all services and packages
param(
    [string]$Target = "all"
)

$ErrorActionPreference = "Continue"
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
Write-Host " Running Unit Tests (Target: $Target)" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

# TypeScript Packages & Services
$tsProjects = @(
    "packages/ts",
    "services/api-gateway",
    "services/delivery-service",
    "services/notification-service",
    "services/realtime-service",
    "services/user-service"
)

# Go Packages & Services
$goProjects = @(
    "packages/go",
    "services/analytics-service",
    "services/driver-service",
    "services/media-service",
    "services/payment-service",
    "services/search-service"
)

if ($Target -ne "all") {
    $tsProjects = @($tsProjects | Where-Object { $_ -match $Target })
    $goProjects = @($goProjects | Where-Object { $_ -match $Target })
}

foreach ($proj in $tsProjects) {
    if (Test-Path "$proj/package.json") {
        Write-Host "`n---> Running Unit Tests for $proj (Node/Jest)..." -ForegroundColor Yellow
        $output = @()
        npm --prefix $proj test -- --coverage=false --passWithNoTests 2>&1 | ForEach-Object {
            $line = if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
            $output += $line
            Write-Host $line
        }
        $exitCode = $LASTEXITCODE
        if ($exitCode -ne 0) {
            Write-Host "[FAIL] Unit tests failed in $proj (exit $exitCode)" -ForegroundColor Red
            $failed += [PSCustomObject]@{
                Project = $proj
                Kind    = "Node/Jest"
                Code    = $exitCode
                Summary = Get-FailureSummary -OutputLines $output
            }
        } else {
            Write-Host "[PASS] Unit tests passed in $proj" -ForegroundColor Green
            $passed += $proj
        }
    } else {
        Write-Host "[SKIP] $proj (package.json not found)" -ForegroundColor DarkGray
        $skipped += $proj
    }
}

foreach ($proj in $goProjects) {
    if (Test-Path "$proj/go.mod") {
        Write-Host "`n---> Running Unit Tests for $proj (Go)..." -ForegroundColor Yellow
        Push-Location $proj
        try {
            $output = @()
            go test ./... 2>&1 | ForEach-Object {
                $line = if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
                $output += $line
                Write-Host $line
            }
            $exitCode = $LASTEXITCODE
            if ($exitCode -ne 0) {
                Write-Host "[FAIL] Unit tests failed in $proj (exit $exitCode)" -ForegroundColor Red
                $failed += [PSCustomObject]@{
                    Project = $proj
                    Kind    = "Go"
                    Code    = $exitCode
                    Summary = Get-FailureSummary -OutputLines $output
                }
            } else {
                Write-Host "[PASS] Unit tests passed in $proj" -ForegroundColor Green
                $passed += $proj
            }
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "[SKIP] $proj (go.mod not found)" -ForegroundColor DarkGray
        $skipped += $proj
    }
}

Write-Host "`n==========================================" -ForegroundColor Cyan
Write-Host " UNIT TEST SUMMARY (Target: $Target)" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ("  Passed : {0}" -f $passed.Count) -ForegroundColor Green
Write-Host ("  Failed : {0}" -f $failed.Count) -ForegroundColor $(if ($failed.Count -gt 0) { "Red" } else { "Green" })
if ($skipped.Count -gt 0) {
    Write-Host ("  Skipped: {0} ({1})" -f $skipped.Count, ($skipped -join ", ")) -ForegroundColor DarkGray
}

if ($failed.Count -gt 0) {
    Write-Host "`n  Failed Unit Test Targets:" -ForegroundColor Red
    foreach ($item in $failed) {
        Write-Host ("    - {0} [{1}] (exit {2})" -f $item.Project, $item.Kind, $item.Code) -ForegroundColor Red
        if ($item.Summary) {
            Write-Host ("      {0}" -f $item.Summary) -ForegroundColor DarkRed
        }
    }
    Write-Host "`n Unit tests finished with $($failed.Count) failure(s)" -ForegroundColor Red
    exit 1
} else {
    Write-Host "`n All unit tests passed successfully!" -ForegroundColor Green
    exit 0
}
