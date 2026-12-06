@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo ERROR: Install Node.js 24 or newer and make npm available on PATH.
  exit /b 1
)
if not exist "index.html" (
  echo ERROR: This copy has no index.html. The complete FableShot web source is required.
  exit /b 1
)
if not exist "node_modules\vite\bin\vite.js" (
  echo ERROR: Install the web dependencies before launching the demo.
  exit /b 1
)
echo Opening http://fableshot.localhost:5173/ after the demo server starts.
call npm.cmd run dev:demo -- --open http://fableshot.localhost:5173/
if errorlevel 1 (
  echo ERROR: Demo server failed. Check the Vite message above and make sure port 5173 is free.
  exit /b 1
)
