<#
.SYNOPSIS
    Starts Getman natively on Windows (Django, Celery with --pool=threads, Celery Beat, and React Vite).
.PARAMETER SkipDockerInfra
    Pass -SkipDockerInfra if you are running PostgreSQL and Redis natively on Windows (e.g. Postgres + Memurai).
#>
param(
    [switch]$SkipDockerInfra
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"

if (-not (Test-Path (Join-Path $RepoRoot ".env"))) {
    Write-Host "Creating .env from .env.example..." -ForegroundColor Cyan
    Copy-Item (Join-Path $RepoRoot ".env.example") (Join-Path $RepoRoot ".env")
}

if (-not $SkipDockerInfra) {
    Write-Host "Starting PostgreSQL + Redis via docker-compose.infra.yml..." -ForegroundColor Cyan
    docker compose -f (Join-Path $RepoRoot "docker-compose.infra.yml") up -d --wait
}

$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
$VenvCelery = Join-Path $BackendDir ".venv\Scripts\celery.exe"

if (-not (Test-Path $VenvPython)) {
    Write-Host "Creating Python virtual environment..." -ForegroundColor Cyan
    python -m venv (Join-Path $BackendDir ".venv")
    & $VenvPython -m pip install -r (Join-Path $BackendDir "requirements-dev.txt")
}

Write-Host "Running Django database migrations..." -ForegroundColor Cyan
Push-Location $BackendDir
& $VenvPython manage.py migrate --noinput
Pop-Location

if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
    Write-Host "Installing frontend dependencies..." -ForegroundColor Cyan
    Push-Location $FrontendDir
    npm install
    Pop-Location
}

Write-Host "Launching Getman services in separate terminals..." -ForegroundColor Green
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$BackendDir'; & '$VenvPython' manage.py runserver 127.0.0.1:8000"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$BackendDir'; & '$VenvCelery' -A config worker --pool=threads --concurrency=4 --loglevel=info"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$BackendDir'; & '$VenvCelery' -A config beat --loglevel=info"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$FrontendDir'; npm run dev"

Write-Host ""
Write-Host "Getman is starting!" -ForegroundColor Green
Write-Host "  UI:  http://localhost:5173"
Write-Host "  API: http://127.0.0.1:8000/api/v1/health/"
