@echo off
cd /d "%~dp0"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & '%~dp0scripts\need-build.ps1'"
if errorlevel 1 (
  echo Building latest code...
  call npm run build
  if errorlevel 1 (
    echo.
    echo Build failed. Run "npm install" first, then try again.
    pause
    exit /b 1
  )
)

echo Starting Qingyue...
call npm start
if errorlevel 1 (
  echo.
  echo Failed to start. Run "npm install" first, then try again.
  pause
)
