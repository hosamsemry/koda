<#
.SYNOPSIS
    One-click desktop app launcher for Koda on Windows.
    Auto-detects PostgreSQL / MySQL / SQL Server / SQLite and Redis / Standalone mode,
    starts only services not already running, and opens Chrome/Edge/Brave in frameless --app mode.
#>
param(
    [switch]$KeepRunning,
    [int]$ApiPort = 8000,
    [int]$UiPort = 5173
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$StateDir = Join-Path $RepoRoot ".koda"
$LogDir = Join-Path $StateDir "logs"
$ProfileDir = Join-Path $StateDir "browser-profile"

$UiUrl = "http://127.0.0.1:$UiPort"
$HealthUrl = "http://127.0.0.1:$ApiPort/api/v1/health/"

New-Item -ItemType Directory -Force -Path $LogDir, $ProfileDir | Out-Null

$EnvFile = Join-Path $RepoRoot ".env"
$EnvExample = Join-Path $RepoRoot ".env.example"
if (-not (Test-Path $EnvFile) -and (Test-Path $EnvExample)) {
    Copy-Item $EnvExample $EnvFile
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

function Wait-HttpReady([string]$Url, [int]$TimeoutSeconds = 25) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) {
                return $true
            }
        } catch {
            Start-Sleep -Milliseconds 300
        }
    }
    return $false
}

function Find-ChromiumBrowser {
    $candidates = @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LocalAppData\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe",
        "$env:LocalAppData\BraveSoftware\Brave-Browser\Application\brave.exe"
    )
    foreach ($path in $candidates) {
        if ($path -and (Test-Path $path)) { return $path }
    }
    foreach ($cmd in @("chrome", "msedge", "brave")) {
        $found = Get-Command $cmd -ErrorAction SilentlyContinue
        if ($found) { return $found.Source }
    }
    return $null
}

function Show-ErrorDialog([string]$Title, [string]$Message) {
    try {
        Add-Type -AssemblyName PresentationFramework -ErrorAction SilentlyContinue
        [System.Windows.MessageBox]::Show($Message, $Title, 'OK', 'Error') | Out-Null
    } catch {
        Write-Error "$Title`: $Message"
    }
}

function Assert-LastExitCode([string]$StepName) {
    if ($LASTEXITCODE -ne 0) {
        throw "$StepName failed with exit code $LASTEXITCODE. Check logs in $LogDir."
    }
}

try {
    # 1. Ensure Python virtual environment & backend packages
    $VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
    $VenvPip = Join-Path $BackendDir ".venv\Scripts\pip.exe"
    $VenvCelery = Join-Path $BackendDir ".venv\Scripts\celery.exe"

    if (-not (Test-Path $VenvPython)) {
        $uv = Get-Command uv -ErrorAction SilentlyContinue
        if ($uv) {
            & $uv.Source venv (Join-Path $BackendDir ".venv") | Out-Null
        } else {
            & python -m venv (Join-Path $BackendDir ".venv")
        }
        Assert-LastExitCode "Creating Python virtual environment"
    }

    $ReqFile = Join-Path $BackendDir "requirements.txt"
    $ReqHash = (Get-FileHash -Algorithm SHA256 $ReqFile).Hash
    $ReqStamp = Join-Path $BackendDir ".venv\.koda-deps.sha256"
    if (-not (Test-Path $ReqStamp) -or ((Get-Content $ReqStamp -Raw).Trim() -ne $ReqHash)) {
        if (Test-Path $VenvPip) {
            & $VenvPip install -q -r $ReqFile
        } elseif (Get-Command uv -ErrorAction SilentlyContinue) {
            & uv pip install --python $VenvPython -r $ReqFile
        } else {
            & $VenvPython -m ensurepip --upgrade
            Assert-LastExitCode "Bootstrapping pip"
            & $VenvPip install -q -r $ReqFile
        }
        Assert-LastExitCode "Installing backend dependencies"
        Set-Content -Path $ReqStamp -Value $ReqHash -NoNewline
    }

    # 2. Ensure frontend node_modules
    $NodeModules = Join-Path $FrontendDir "node_modules"
    $LockFile = Join-Path $FrontendDir "package-lock.json"
    $LockHash = (Get-FileHash -Algorithm SHA256 $LockFile).Hash
    $LockStamp = Join-Path $NodeModules ".lock.sha256"
    if (-not (Test-Path $NodeModules) -or -not (Test-Path $LockStamp) -or ((Get-Content $LockStamp -Raw).Trim() -ne $LockHash)) {
        Push-Location $FrontendDir
        try {
            & npm install --silent
            Assert-LastExitCode "Installing frontend dependencies"
        } finally {
            Pop-Location
        }
        Set-Content -Path $LockStamp -Value $LockHash -NoNewline
    }

    # 3. Apply migrations (auto-selects PostgreSQL / MySQL / SQL Server / SQLite)
    Push-Location $BackendDir
    try {
        & $VenvPython manage.py migrate --noinput *> (Join-Path $LogDir "migrate.log")
        Assert-LastExitCode "Applying database migrations"
    } finally {
        Pop-Location
    }

    # Configure custom-port proxy & CORS origins for child processes
    $ExtraCors = "http://127.0.0.1:$UiPort,http://localhost:$UiPort"
    if ($env:CORS_ALLOWED_ORIGINS) {
        $env:CORS_ALLOWED_ORIGINS = "$($env:CORS_ALLOWED_ORIGINS),$ExtraCors"
    } else {
        $env:CORS_ALLOWED_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000,$ExtraCors"
    }
    $env:VITE_PROXY_TARGET = "http://127.0.0.1:$ApiPort"

    $StartedProcs = New-Object System.Collections.Generic.List[System.Diagnostics.Process]

    try {
        # 4. Start Django API if not already listening
        if (-not (Test-TcpPort "127.0.0.1" $ApiPort)) {
            $p = Start-Process -FilePath $VenvPython `
                -ArgumentList "manage.py", "runserver", "--noreload", "127.0.0.1:$ApiPort" `
                -WorkingDirectory $BackendDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $LogDir "backend.out.log") `
                -RedirectStandardError (Join-Path $LogDir "backend.err.log") `
                -PassThru
            $StartedProcs.Add($p)
        }

        # 5. Start Celery worker + beat ONLY if Redis is reachable
        if (($env:USE_REDIS -ne "false") -and (Test-TcpPort "127.0.0.1" 6379) -and (Test-Path $VenvCelery)) {
            $w = Start-Process -FilePath $VenvCelery `
                -ArgumentList "-A", "config", "worker", "--pool=threads", "--concurrency=4", "--loglevel=warning" `
                -WorkingDirectory $BackendDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $LogDir "celery-worker.out.log") `
                -RedirectStandardError (Join-Path $LogDir "celery-worker.err.log") `
                -PassThru
            $b = Start-Process -FilePath $VenvCelery `
                -ArgumentList "-A", "config", "beat", "--loglevel=warning" `
                -WorkingDirectory $BackendDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $LogDir "celery-beat.out.log") `
                -RedirectStandardError (Join-Path $LogDir "celery-beat.err.log") `
                -PassThru
            $StartedProcs.Add($w)
            $StartedProcs.Add($b)
        }

        # 6. Start Vite UI if not already listening
        if (-not (Test-TcpPort "127.0.0.1" $UiPort)) {
            $v = Start-Process -FilePath "cmd.exe" `
                -ArgumentList "/c", "npx vite --host 127.0.0.1 --port $UiPort --strictPort" `
                -WorkingDirectory $FrontendDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $LogDir "frontend.out.log") `
                -RedirectStandardError (Join-Path $LogDir "frontend.err.log") `
                -PassThru
            $StartedProcs.Add($v)
        }

        if (-not (Wait-HttpReady $HealthUrl 25)) {
            throw "Koda API failed to start on $HealthUrl. Check logs in $LogDir."
        }
        if (-not (Wait-HttpReady $UiUrl 25)) {
            throw "Koda UI failed to start on $UiUrl. Check logs in $LogDir."
        }

        # 7. Open frameless desktop app window
        $Browser = Find-ChromiumBrowser
        if ($Browser) {
            $QuotedProfileArg = "`"--user-data-dir=$ProfileDir`""
            $browserProc = Start-Process -FilePath $Browser `
                -ArgumentList `
                    "--app=$UiUrl", `
                    $QuotedProfileArg, `
                    "--window-size=1440,900", `
                    "--no-first-run", `
                    "--no-default-browser-check" `
                -PassThru
            $browserProc.WaitForExit()
        } else {
            $KeepRunning = $true
            Start-Process $UiUrl
        }
    } finally {
        if (-not $KeepRunning) {
            foreach ($proc in $StartedProcs) {
                if ($proc -and -not $proc.HasExited) {
                    try {
                        # Kill process tree cleanly on Windows (e.g. cmd.exe -> node vite)
                        & taskkill /PID $proc.Id /T /F 2>$null | Out-Null
                    } catch {}
                }
            }
        }
    }
} catch {
    Show-ErrorDialog "Koda failed to start" "$($_.Exception.Message)`n`nLogs directory: $LogDir"
    exit 1
}
