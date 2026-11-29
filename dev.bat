@echo off
cd /d "%~dp0"

echo Starting dev mode (hot reload)...
echo - Renderer changes (Vue/CSS): apply instantly, no restart
echo - Main/preload changes: Electron restarts automatically
echo Tip: exit the running instance from the tray first (single-instance lock).
echo.
call npm run dev
if errorlevel 1 (
  echo.
  echo Dev server exited with an error. Run "npm install" first, then try again.
  pause
)
