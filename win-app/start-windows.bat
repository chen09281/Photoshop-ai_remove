@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-windows.ps1"
if errorlevel 1 (
    echo.
    echo [ERROR] Startup failed. See details above.
    pause
)
