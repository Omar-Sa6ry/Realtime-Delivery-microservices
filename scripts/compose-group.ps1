# Start or stop lightweight microservice groups via Docker Compose (no Minikube/Skaffold)
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("infra", "auth", "core", "realtime", "media", "search", "analytics", "full")]
    [string]$Group,

    [ValidateSet("up", "stop", "down")]
    [string]$Action = "up",

    [string]$Env = "development",

    [switch]$Build
)

$ErrorActionPreference = "Stop"
$envFile = "config/env/.env.$Env"
$composeFile = "infrastructure/docker/compose.yml"
# Prevent Docker BuildKit from choking CPU/RAM/network with 10 parallel builds
$env:COMPOSE_PARALLEL_LIMIT = "1"

if (!(Test-Path $envFile)) {
    Write-Error "Env file not found: $envFile"
    exit 1
}

$allAppServices = @(
    "user-service",
    "notification-service",
    "delivery-service",
    "driver-service",
    "payment-service",
    "realtime-service",
    "media-service",
    "search-service",
    "analytics-service",
    "api-gateway"
)

function Invoke-SequentialBuild {
    param(
        [string[]]$BaseArgs,
        [string[]]$Services
    )
    foreach ($svc in $Services) {
        $built = $false
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            Write-Host "`n---> Building $svc (attempt $attempt/3, sequential)..." -ForegroundColor Yellow
            $buildArgs = $BaseArgs + @("build", $svc)
            & docker @buildArgs
            if ($LASTEXITCODE -eq 0) {
                $built = $true
                break
            }
            if ($attempt -lt 3) {
                Write-Host "[WARN] Build failed for $svc (likely transient network timeout). Retrying in 5s..." -ForegroundColor DarkYellow
                Start-Sleep -Seconds 5
            }
        }
        if (-not $built) {
            Write-Error "Failed to build $svc after 3 attempts."
            exit 1
        }
    }
}

$infra = @("redis-srv", "nats-srv", "rabbitmq-srv", "kafka-srv")

$groups = @{
    infra = @{
        Services = $infra
        StopOnly = $infra
        Subgraphs = ""
        Docs = "Shared infrastructure (Redis, NATS, RabbitMQ, Kafka)"
    }
    auth = @{
        Services = @("user-db-srv", "notification-db-srv", "user-service", "notification-service")
        StopOnly = @("notification-service", "notification-db-srv")
        Subgraphs = "user,notification"
        Docs = "auth.graphql, user.graphql, notification.graphql"
    }
    core = @{
        Services = @("user-db-srv", "delivery-db-srv", "driver-db-srv", "payment-db-srv", "user-service", "delivery-service", "driver-service", "payment-service")
        StopOnly = @("delivery-service", "driver-service", "payment-service", "delivery-db-srv", "driver-db-srv", "payment-db-srv")
        Subgraphs = "user,delivery,driver,payment"
        Docs = "delivery.graphql, driver.graphql, payment.graphql (+ auth/user)"
    }
    realtime = @{
        Services = @("user-db-srv", "user-service", "realtime-service")
        StopOnly = @("realtime-service")
        Subgraphs = "user,realtime"
        Docs = "realtime.graphql + WebSocket /ws (+ auth/user)"
    }
    media = @{
        Services = @("user-db-srv", "localstack-srv", "user-service", "media-service")
        StopOnly = @("media-service", "localstack-srv")
        Subgraphs = "user,media"
        Docs = "media.graphql (+ auth/user)"
    }
    search = @{
        Services = @("user-db-srv", "opensearch-srv", "user-service", "search-service")
        StopOnly = @("search-service", "opensearch-srv")
        Subgraphs = "user,search"
        Docs = "search.graphql (+ auth/user)"
    }
    analytics = @{
        Services = @("user-db-srv", "clickhouse-srv", "user-service", "analytics-service")
        StopOnly = @("analytics-service", "clickhouse-srv")
        Subgraphs = "user,analytics"
        Docs = "analytics.graphql (+ auth/user)"
    }
    full = @{
        Services = @()
        StopOnly = @()
        Subgraphs = "all"
        Docs = "All 10 microservices via Docker Compose (no Minikube, no observability stack)"
    }
}

$cfg = $groups[$Group]
$baseArgs = @("compose", "--env-file", $envFile, "-f", $composeFile)

if ($Action -eq "stop" -or $Action -eq "down") {
    if ($Group -eq "full") {
        Write-Host "Stopping full Docker Compose stack (volumes preserved)..." -ForegroundColor Cyan
        & docker @baseArgs down
        exit $LASTEXITCODE
    }
    Write-Host "Stopping group '$Group': $($cfg.StopOnly -join ', ')" -ForegroundColor Cyan
    $stopArgs = $baseArgs + @("stop") + $cfg.StopOnly
    & docker @stopArgs
    exit $LASTEXITCODE
}

if ($Group -eq "full") {
    $env:ENABLED_SUBGRAPHS = "all"
    Write-Host "Starting FULL stack: $($cfg.Docs)" -ForegroundColor Cyan
    if ($Build) {
        Invoke-SequentialBuild -BaseArgs $baseArgs -Services $allAppServices
    }

    $fullInfra = @(
        "redis-srv",
        "nats-srv",
        "rabbitmq-srv",
        "kafka-srv",
        "localstack-srv",
        "user-db-srv",
        "notification-db-srv",
        "delivery-db-srv",
        "payment-db-srv",
        "driver-db-srv",
        "opensearch-srv",
        "clickhouse-srv"
    )
    $fullDomainServices = @($allAppServices | Where-Object { $_ -ne "api-gateway" })

    Write-Host "`n[1/3] Starting infrastructure & databases (waiting for healthchecks)..." -ForegroundColor Cyan
    $stage1Args = $baseArgs + @("up", "-d", "--wait") + $fullInfra
    & docker @stage1Args
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "`n[2/3] Starting domain microservices..." -ForegroundColor Cyan
    $stage2Args = $baseArgs + @("up", "-d") + $fullDomainServices
    & docker @stage2Args
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "`n[3/3] Starting api-gateway..." -ForegroundColor Cyan
    $stage3Args = $baseArgs + @("up", "-d", "api-gateway")
    & docker @stage3Args
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "`n[READY] Full stack started!" -ForegroundColor Green
    Write-Host "  API Gateway : http://localhost:4000/graphql (ping: http://localhost:4000/ping)" -ForegroundColor Gray
    Write-Host "  Frontend    : npm --prefix frontend run dev  ->  http://localhost:5173" -ForegroundColor Gray
    Write-Host "  Stripe Hook : stripe listen --forward-to localhost:4012/webhook/payment" -ForegroundColor Gray
    Write-Host "  Stop stack  : make group-full-down" -ForegroundColor Gray
    exit 0
}

if ($Group -eq "infra") {
    Write-Host "Starting shared infra: $($infra -join ', ')" -ForegroundColor Cyan
    $cmdArgs = $baseArgs + @("up", "-d") + $infra
    & docker @cmdArgs
    exit $LASTEXITCODE
}

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host " Starting group: $Group" -ForegroundColor Cyan
Write-Host " Covers        : $($cfg.Docs)" -ForegroundColor Cyan
Write-Host " Subgraphs     : $($cfg.Subgraphs)" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

# 1. Ensure shared infra is running
$infraArgs = $baseArgs + @("up", "-d") + $infra
& docker @infraArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 2. Build (sequentially, one service at a time) if requested, then start only this group's DBs & services
if ($Build) {
    $groupAppServices = @($cfg.Services | Where-Object { $allAppServices -contains $_ })
    if ($groupAppServices.Count -gt 0) {
        Invoke-SequentialBuild -BaseArgs $baseArgs -Services $groupAppServices
    }
    Invoke-SequentialBuild -BaseArgs $baseArgs -Services @("api-gateway")
}
$svcArgs = $baseArgs + @("up", "-d") + $cfg.Services
& docker @svcArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 3. Recreate api-gateway with ONLY this group's ENABLED_SUBGRAPHS (--no-deps avoids pulling other services)
$env:ENABLED_SUBGRAPHS = $cfg.Subgraphs
$gwArgs = $baseArgs + @("up", "-d", "--force-recreate", "--no-deps", "api-gateway")
& docker @gwArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n[READY] Group '$Group' started!" -ForegroundColor Green
Write-Host "  API Gateway : http://localhost:4000/graphql (ping: http://localhost:4000/ping)" -ForegroundColor Gray
Write-Host "  Subgraphs   : $($cfg.Subgraphs)" -ForegroundColor Gray
Write-Host "  Frontend    : npm --prefix frontend run dev  ->  http://localhost:5173" -ForegroundColor Gray
Write-Host "  Stop group  : make group-$Group-stop" -ForegroundColor Gray
