@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-ps-plugin-windows.ps1"
echo.
pause
