@echo off
setlocal
title FableShot - local development
pushd "%~dp0" || goto :failed

if /i "%~1"=="--shortcut" goto :shortcut

echo Project: "%CD%"
where node.exe
if errorlevel 1 (
    echo Node.js 24 or newer is required. Install Node.js and try again.
    goto :failed
)
node --version
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
    echo FableShot requires Node.js 24 or newer.
    goto :failed
)

if /i "%~1"=="--install" goto :install
if exist "node_modules\vite\bin\vite.js" goto :start

:install
echo Installing project dependencies...
set "BUNDLED_NPM=%~dp0..\.tools\web-npm\package\bin\npm-cli.js"
if exist "%BUNDLED_NPM%" goto :bundled
where npm.cmd >nul 2>nul
if errorlevel 1 (
    echo npm was not found. Install npm and try again.
    goto :failed
)
call npm.cmd ci
if errorlevel 1 goto :failed
goto :start

:bundled
node "%BUNDLED_NPM%" ci
if errorlevel 1 goto :failed

:start
if not exist "node_modules\vite\bin\vite.js" (
    echo Vite is missing. Run this launcher with --install.
    goto :failed
)
set "FABLESHOT_MODE=demo"
set "FABLESHOT_URL=http://fableshot.localhost:5173/"
if /i "%~1"=="--personal" (
    set "FABLESHOT_MODE=development"
    set "FABLESHOT_URL=http://127.0.0.1:5173/"
)
echo Starting FableShot at %FABLESHOT_URL%
echo Keep this window open. Press Ctrl+C to stop the server.
node "node_modules\vite\bin\vite.js" --host 127.0.0.1 --port 5173 --strictPort --mode "%FABLESHOT_MODE%" --open "%FABLESHOT_URL%"
if errorlevel 1 goto :failed
echo FableShot server stopped.
popd
exit /b 0

:shortcut
set "FABLESHOT_LAUNCHER=%~f0"
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference = 'Stop'; $launcher = (Get-Item -LiteralPath $env:FABLESHOT_LAUNCHER -ErrorAction Stop).FullName; $desktop = [Environment]::GetFolderPath('Desktop'); if (-not (Test-Path -LiteralPath $desktop -PathType Container)) { throw 'Desktop folder not found.' }; $q = [string][char]39; $command = '$ErrorActionPreference = ''Stop''; & ' + $q + $launcher.Replace($q, ($q + $q)) + $q; $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command)); $target = Join-Path $PSHOME 'powershell.exe'; $arguments = '-NoLogo -NoProfile -NoExit -EncodedCommand ' + $encoded; $shell = New-Object -ComObject WScript.Shell; $linkPath = Join-Path $desktop 'FableShot Local.lnk'; $link = $shell.CreateShortcut($linkPath); $link.TargetPath = $target; $link.Arguments = $arguments; $link.WorkingDirectory = (Split-Path -Parent $launcher); $link.Description = 'Start FableShot local development'; $link.Save(); $saved = $shell.CreateShortcut($linkPath); if ($saved.TargetPath -ne $target -or $saved.Arguments -ne $arguments) { throw 'Shortcut verification failed.' }; Write-Host ('Launcher: ' + $launcher); Write-Host ('Shortcut: ' + $linkPath)"
if errorlevel 1 goto :failed
echo Desktop shortcut created.
popd
exit /b 0

:failed
echo.
echo Could not start FableShot. See the error above.
pause
popd
exit /b 1
