# PR #1128 local-only QA launcher (Windows PowerShell 5.1+).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .github/qa/start-local-qa.ps1
# NO Render, NO production API, NO payment calls. Uses fresh disposable farm data.
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$requiredBranch = "feat/free-cattle-limit-standard-inline-20261215"
$actualBranch = (& git -C $repo branch --show-current 2>$null).Trim()
if ($LASTEXITCODE -ne 0 -or $actualBranch -ne $requiredBranch) {
    throw "Wrong Git branch. Switch to $requiredBranch before running. Current: $actualBranch"
}
foreach ($command in @("node", "npm", "git")) {
    if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
        throw "$command is missing. Install Node.js LTS and Git first."
    }
}
$nodeMajor = [int]((& node --version).TrimStart("v").Split(".")[0])
if ($nodeMajor -lt 20) { throw "Node.js 20 or newer is required." }
foreach ($port in @(4000, 5173)) {
    $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if ($listener) { throw "Port $port is already in use. Stop that service before starting QA. Nothing was changed." }
}
$qaPath = Join-Path $env:TEMP ("farmpro-pr1128-qa-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $qaPath -Force | Out-Null
Write-Host "QA-only data folder: $qaPath"
Write-Host "Installing dependencies from the current QA branch..."
& npm --prefix (Join-Path $repo "client") ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "Client dependency install failed." }
& npm --prefix (Join-Path $repo "server") ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "Server dependency install failed." }

# Remove any production integration keys inherited from the developer shell.
# All child processes inherit only freshly-created QA settings for FarmPro,
# Stripe, Resend, LINE, and Vite. This script runs in a separate PowerShell process.
Get-ChildItem Env: | Where-Object { $_.Name -match '^(FARMPRO_|STRIPE_|RESEND_|LINE_|VITE_)' } |
    ForEach-Object { Remove-Item ("Env:" + $_.Name) }
# Child processes inherit these variables. Do not copy .env from production.
$env:NODE_ENV = "development"
$env:FARMPRO_QA_PREVIEW = "true"
$env:VITE_FARMPRO_QA_PREVIEW = "true"
$env:FARMPRO_DATA_DIR = $qaPath
$env:FARMPRO_AUTH_SECRET = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$env:PORT = "4000"
$backend = $null
$frontend = $null
try {
    $backend = Start-Process -FilePath "cmd.exe" -ArgumentList @("/d", "/s", "/c", "npm run dev") -WorkingDirectory (Join-Path $repo "server") -PassThru -WindowStyle Minimized -RedirectStandardOutput (Join-Path $qaPath "server.log") -RedirectStandardError (Join-Path $qaPath "server.err")
    $frontend = Start-Process -FilePath "cmd.exe" -ArgumentList @("/d", "/s", "/c", "npm run dev -- --host 127.0.0.1 --strictPort") -WorkingDirectory (Join-Path $repo "client") -PassThru -WindowStyle Minimized -RedirectStandardOutput (Join-Path $qaPath "client.log") -RedirectStandardError (Join-Path $qaPath "client.err")
    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if ($backend.HasExited -or $frontend.HasExited) { break }
        try {
            $api = Invoke-RestMethod -Uri "http://127.0.0.1:4000/api/health" -TimeoutSec 2
            $page = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:5173/" -TimeoutSec 2
            if ($api.status -eq "ok" -and $page.StatusCode -eq 200) { $ready = $true; break }
        } catch { Start-Sleep -Milliseconds 500 }
    }
    if (-not $ready) { throw "QA servers did not become healthy. Review logs in $qaPath" }
    $blocked = $false
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:4000/api/stripe/webhook" -Method Post -Body '{}' -TimeoutSec 3 | Out-Null
    } catch {
        $blocked = $_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 403
    }
    if (-not $blocked) { throw "Payment endpoint was not blocked (expected HTTP 403)." }
    Write-Host ""
    Write-Host "PASS: localhost frontend, isolated backend and payment blocking." -ForegroundColor Green
    Write-Host "Open in a SEPARATE browser profile: http://127.0.0.1:5173/login"
    Write-Host "Only test farm: demo@farmpro.local / password"
    Write-Host "First register 9 then 10 FICTIONAL breeding cows."
    Write-Host "For test-only Standard switch visit: http://127.0.0.1:5173/cattle?devPlan=standard"
    Write-Host "Then confirm original cows/history and register cow 11."
    Write-Host "DO NOT open production, use real accounts or complete any payment."
    Read-Host "Press Enter after QA to stop both localhost servers"
} finally {
    foreach ($proc in @($frontend, $backend)) {
        if ($null -ne $proc -and -not $proc.HasExited) {
            & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
        }
    }
    Write-Host "Local QA servers stopped. Data remains only in $qaPath (delete manually after testing)."
}
