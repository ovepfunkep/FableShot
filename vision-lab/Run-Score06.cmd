@echo off
setlocal DisableDelayedExpansion
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0experiments\score06\run-regression.ps1" %*
if %errorlevel% equ 0 exit /b 0
if /i not "%~1"=="-NoOpen" pause
exit /b 1
