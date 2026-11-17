@echo off
cd /d "%~dp0"
echo Starting Web Setting...
call npm start
if errorlevel 1 (
  echo.
  echo Failed to start. Run "npm install" first, then try again.
  pause
)
