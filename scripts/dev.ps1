<#
.SYNOPSIS
    Starts Koda natively on Windows (Django, Celery with --pool=threads, Celery Beat, and React Vite).
.PARAMETER SkipDockerInfra
    Pass -SkipDockerInfra if you are running PostgreSQL and Redis natively on Windows (e.g. Postgres + Memurai).
#>
param(
    [switch]$SkipDockerInfra
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"

function Invoke-Checked {
    param([scriptblock]$Command, [string]$Label)
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE."
    }
}

function Find-Python312 {
    if (Get-Command py -ErrorAction SilentlyContinue) {
        foreach ($arg in @("-3.12", "-3")) {
            $ver = & py $arg -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
            if ($LASTEXITCODE -eq 0 -and $ver -and ([version]$ver -ge [version]"3.12")) {
                return @("py", $arg)
            }
        }
    }
    if (Get-Command python -ErrorAction SilentlyContinue) {
        $ver = & python -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
        if ($LASTEXITCODE -eq 0 -and $ver -and ([version]$ver -ge [version]"3.12")) {
            return @("python")
        }
    }
    throw "Python 3.12+ is required. Install from https://www.python.org/downloads/ and re-run."
}

function Get-CombinedHash {
    param([string[]]$Paths)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $bytes = [System.Collections.Generic.List[byte]]::new()
    foreach ($p in $Paths) {
        if (Test-Path -LiteralPath $p) {
            $bytes.AddRange([System.IO.File]::ReadAllBytes($p))
        }
    }
    return ([BitConverter]::ToString($sha.ComputeHash($bytes.ToArray())) -replace "-", "").ToLowerInvariant()
}

function Quote-PsSingle {
    param([string]$Value)
    return "'" + ($Value -replace "'", "''") + "'"
}

function Get-DotEnvValue([string]$Key, [string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $result = $null
    foreach ($rawLine in (Get-Content -LiteralPath $Path)) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith("#")) { continue }
        if ($line -match '^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            if ($Matches[1] -ne $Key) { continue }
            $val = $Matches[2].Trim()
            if (($val.Length -ge 2) -and (
                ($val.StartsWith('"') -and $val.EndsWith('"')) -or
                ($val.StartsWith("'") -and $val.EndsWith("'"))
            )) {
                $val = $val.Substring(1, $val.Length - 2)
            } else {
                $val = ($val -replace '\s+#.*$', '').Trim()
            }
            $result = $val
        }
    }
    return $result
}

function Get-EffectiveEnvValue([string]$Key, [string]$DefaultValue = "") {
    $shellVal = [Environment]::GetEnvironmentVariable($Key)
    if (-not [string]::IsNullOrWhiteSpace($shellVal)) {
        return $shellVal.Trim()
    }
    $dotenvVal = Get-DotEnvValue $Key $EnvFile
    if (-not [string]::IsNullOrWhiteSpace($dotenvVal)) {
        return $dotenvVal
    }
    return $DefaultValue
}

function Test-TcpPort([string]$HostName, [int]$Port) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        $connected = $async.AsyncWaitHandle.WaitOne(250, $false)
        if ($connected -and $client.Connected) {
            $client.EndConnect($async)
            $client.Close()
            return $true
        }
        $client.Close()
        return $false
    } catch {
        return $false
    }
}

$EnvFile = Join-Path $RepoRoot ".env"
if (-not (Test-Path -LiteralPath $EnvFile)) {
    Write-Host "Creating .env from .env.example..." -ForegroundColor Cyan
    Copy-Item -LiteralPath (Join-Path $RepoRoot ".env.example") -Destination $EnvFile
}

if (-not $SkipDockerInfra) {
    Write-Host "Starting PostgreSQL + Redis via docker-compose.infra.yml..." -ForegroundColor Cyan
    Invoke-Checked { docker compose -f (Join-Path $RepoRoot "docker-compose.infra.yml") up -d --wait } "docker compose infra"
}

$VenvDir = Join-Path $BackendDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$VenvCelery = Join-Path $VenvDir "Scripts\celery.exe"

if (-not (Test-Path -LiteralPath $VenvPython)) {
    Write-Host "Creating Python virtual environment..." -ForegroundColor Cyan
    $pyCmd = Find-Python312
    if ($pyCmd.Length -eq 2) {
        Invoke-Checked { & $pyCmd[0] $pyCmd[1] -m venv $VenvDir } "python venv"
    } else {
        Invoke-Checked { & $pyCmd[0] -m venv $VenvDir } "python venv"
    }
}

$ReqHashFile = Join-Path $VenvDir ".deps.sha256"
$CurrentReqHash = Get-CombinedHash @((Join-Path $BackendDir "requirements.txt"), (Join-Path $BackendDir "requirements-dev.txt"))
$RawReqHash = if (Test-Path -LiteralPath $ReqHashFile) { Get-Content -LiteralPath $ReqHashFile -Raw } else { $null }
$StoredReqHash = if ($null -ne $RawReqHash) { $RawReqHash.Trim() } else { "" }

if ($CurrentReqHash -ne $StoredReqHash) {
    Write-Host "Installing/updating Python dependencies..." -ForegroundColor Cyan
    Invoke-Checked { & $VenvPython -m pip install -r (Join-Path $BackendDir "requirements-dev.txt") } "pip install"
    Set-Content -LiteralPath $ReqHashFile -Value $CurrentReqHash
}

Write-Host "Running Django database migrations..." -ForegroundColor Cyan
Push-Location -LiteralPath $BackendDir
try {
    Invoke-Checked { & $VenvPython manage.py migrate --noinput } "manage.py migrate"
} finally {
    Pop-Location
}

$NodeModulesDir = Join-Path $FrontendDir "node_modules"
$LockHashFile = Join-Path $NodeModulesDir ".lock.sha256"
$CurrentLockHash = Get-CombinedHash @((Join-Path $FrontendDir "package-lock.json"))
$RawLockHash = if (Test-Path -LiteralPath $LockHashFile) { Get-Content -LiteralPath $LockHashFile -Raw } else { $null }
$StoredLockHash = if ($null -ne $RawLockHash) { $RawLockHash.Trim() } else { "" }

if ((-not (Test-Path -LiteralPath $NodeModulesDir)) -or ($CurrentLockHash -ne $StoredLockHash)) {
    Write-Host "Installing/updating frontend dependencies..." -ForegroundColor Cyan
    Push-Location -LiteralPath $FrontendDir
    try {
        Invoke-Checked { npm install } "npm install"
        Set-Content -LiteralPath $LockHashFile -Value $CurrentLockHash
    } finally {
        Pop-Location
    }
}

$qPython = Quote-PsSingle $VenvPython
$qCelery = Quote-PsSingle $VenvCelery
$EffectiveUseRedis = Get-EffectiveEnvValue "USE_REDIS" "auto"
$RedisPortStr = Get-EffectiveEnvValue "REDIS_PORT" "6379"
$RedisPort = 6379
[void][int]::TryParse($RedisPortStr, [ref]$RedisPort)

Write-Host "Launching Koda services in separate terminals..." -ForegroundColor Green
Start-Process powershell -WorkingDirectory $BackendDir -ArgumentList "-NoExit", "-Command", "& $qPython manage.py runserver 127.0.0.1:8000"
if (($EffectiveUseRedis -ne "false") -and (Test-TcpPort "127.0.0.1" $RedisPort) -and (Test-Path -LiteralPath $VenvCelery)) {
    Start-Process powershell -WorkingDirectory $BackendDir -ArgumentList "-NoExit", "-Command", "& $qCelery -A config worker --pool=threads --concurrency=4 --loglevel=info"
    Start-Process powershell -WorkingDirectory $BackendDir -ArgumentList "-NoExit", "-Command", "& $qCelery -A config beat --loglevel=info"
} else {
    Write-Host "[Koda] Redis not enabled or not reachable on 127.0.0.1:$RedisPort — running with built-in in-process scheduler & local cache." -ForegroundColor Yellow
}
Start-Process powershell -WorkingDirectory $FrontendDir -ArgumentList "-NoExit", "-Command", "npm run dev"

Write-Host ""
Write-Host "Koda is starting!" -ForegroundColor Green
Write-Host "  UI:  http://127.0.0.1:5173"
Write-Host "  API: http://127.0.0.1:8000/api/v1/health/"
