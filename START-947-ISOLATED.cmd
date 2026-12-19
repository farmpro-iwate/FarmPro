@echo off
setlocal
cd /d "%~dp0"
REM Use an official portable runtime; no administrator privileges or system install.
if not exist "%CD%\.fixture-node\node.exe" (
 echo Downloading the official portable Node.js 22 runtime for this test folder...
 powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $base='https://nodejs.org/dist/latest-v22.x/'; $m=(Invoke-WebRequest -UseBasicParsing ($base+'SHASUMS256.txt')).Content; $line=($m -split [char]10 | Where-Object {$_ -match '^[0-9a-f]{64}\s+node-v22\.\d+\.\d+-win-x64\.zip\s*$'} | Select-Object -First 1); if(!$line){throw 'Official checksum not found'}; $parts=$line.Trim() -split '\s+'; $file=$parts[1]; $tmp=Join-Path $env:TEMP ('farmpro-node-'+[guid]::NewGuid()); New-Item -ItemType Directory $tmp | Out-Null; $zip=Join-Path $tmp $file; Invoke-WebRequest -UseBasicParsing ($base+$file) -OutFile $zip; if((Get-FileHash -Algorithm SHA256 $zip).Hash -ne $parts[0]){throw 'SHA256 mismatch'}; Expand-Archive $zip $tmp; $src=Join-Path $tmp ([IO.Path]::GetFileNameWithoutExtension($file)); Move-Item $src (Join-Path (Get-Location) '.fixture-node'); Remove-Item $tmp -Recurse -Force"
 if errorlevel 1 goto error
)
set "PATH=%CD%\.fixture-node;%PATH%"
call node --version
if errorlevel 1 goto error
call npm ci --prefix client --no-audit --no-fund
if errorlevel 1 goto error
call npm ci --prefix server --no-audit --no-fund
if errorlevel 1 goto error
pushd client
call .\node_modules\.bin\vite.cmd build --config vite.fixture-947-physical.config.ts
if errorlevel 1 (popd & goto error)
popd
call server\node_modules\.bin\tsx.cmd server/scripts/fixture-947-physical.ts
goto end
:error
echo Setup failed. No production data was accessed. Please share this error screen.
:end
pause
