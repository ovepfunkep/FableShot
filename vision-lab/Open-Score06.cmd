@echo off
setlocal DisableDelayedExpansion
call "%~dp0Run-Score06.cmd" -ReportOnly %*
exit /b %errorlevel%
