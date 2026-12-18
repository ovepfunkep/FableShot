@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-VisionLab.ps1" -CreateShortcut
if errorlevel 1 (
    echo Could not create Vision Lab shortcut.
    pause
    exit /b 1
)
echo Desktop shortcut created.
pause
exit /b 0
