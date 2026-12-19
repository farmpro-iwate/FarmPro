@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
 echo Node.js LTS is required. Install from https://nodejs.org/ then run this file again.
 pause
 exit /b 1
)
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
