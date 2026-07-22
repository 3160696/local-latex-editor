@echo off
setlocal
cd /d "%~dp0"

powershell.exe -NoProfile -Command "try { $null = Invoke-RestMethod -Uri 'http://127.0.0.1:3002/api/status' -TimeoutSec 1; exit 0 } catch { exit 1 }"
if not errorlevel 1 (
  start "" "http://127.0.0.1:3002"
  exit /b 0
)

if not exist "node_modules" (
  echo Installing local editor dependencies...
  call npm.cmd install
  if errorlevel 1 exit /b 1
)

echo Building Local LaTeX Editor...
call npm.cmd run build
if errorlevel 1 exit /b 1

set OPEN_BROWSER=1
set PORT=3002
call npm.cmd start
