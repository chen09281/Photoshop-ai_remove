@echo off
setlocal
cd /d "%~dp0"

echo [1/4] Checking lightweight GUI dependencies and PyInstaller (fast mode)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-windows.ps1" -SetupOnly -IncludeBuildTools
if errorlevel 1 (
    echo [ERROR] Environment setup failed.
    pause
    exit /b 1
)

set "VENV_PY=%~dp0.venv\Scripts\python.exe"

echo [2/4] Running pre-build lightweight self-check...
"%VENV_PY%" -m localgen_studio --self-check
if errorlevel 1 (
    echo [ERROR] Pre-build self-check failed. Please inspect output above.
    pause
    exit /b 1
)

echo [3/4] Building lightweight LocalGenStudio.exe (~15s via LocalGenStudio.spec)...
"%VENV_PY%" -m PyInstaller --noconfirm LocalGenStudio.spec
if errorlevel 1 (
    echo [ERROR] PyInstaller build failed.
    pause
    exit /b 1
)

echo [4/4] Running post-build smoke test on dist\LocalGenStudio\LocalGenStudio.exe ...
start /wait "" "%~dp0dist\LocalGenStudio\LocalGenStudio.exe" --self-check
if errorlevel 1 (
    echo [ERROR] Post-build smoke test FAILED! Details:
    if exist "%APPDATA%\LocalGenStudio\self_check.log" type "%APPDATA%\LocalGenStudio\self_check.log"
    pause
    exit /b 1
)

echo.
echo [OK] Fast build and self-check PASSED!
echo [OK] Executable: %~dp0dist\LocalGenStudio\LocalGenStudio.exe
pause
