@echo off
cd /d "%~dp0"
echo Starting Webpage Setting (self-test diagnostics)...
echo It will auto-exit in about 40 seconds. Please do NOT close this window.
set WEBPAGE_SETTING_SELFTEST=1
set WEBPAGE_SETTING_SELFTEST_HOLD=30
call npm start
echo.
echo Done. Diagnostic files: _diag_guest.json, _capture_guest.png, _capture_web.png
pause
