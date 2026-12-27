@echo off
setlocal
cd /d "%~dp0"
title TruePhones Dev Launcher

if not exist "node_modules" (
    echo [TruePhones] Installing npm dependencies...
    call npm.cmd install
    if errorlevel 1 goto :error
)

if not exist "node_modules\electron\dist\electron.exe" (
    echo [TruePhones] Downloading Electron runtime binary...
    node node_modules\electron\install.js
    if errorlevel 1 goto :error
)

if /i "%~1"=="test" (
    echo [TruePhones] Running typecheck...
    call npm.cmd run typecheck
    if errorlevel 1 goto :error
    echo [TruePhones] Running unit tests...
    call npm.cmd test
    if errorlevel 1 goto :error
    echo.
    echo [TruePhones] All checks passed!
    pause
    exit /b 0
)

if /i "%~1"=="web" (
    echo [TruePhones] Starting Vite dev server and opening browser...
    start "" "http://localhost:5174"
    call npm.cmd run dev:vite
    if errorlevel 1 goto :error
    exit /b 0
)

echo [TruePhones] Starting Vite + Electron dev mode...
call npm.cmd run dev
if errorlevel 1 goto :error
exit /b 0

:error
echo.
echo [TruePhones] Error occurred (exit code %errorlevel%).
pause
exit /b %errorlevel%
