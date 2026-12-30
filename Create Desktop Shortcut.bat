@echo off
setlocal
cd /d "%~dp0"
echo Creating branded Atlas Desktop shortcut with Atlas logo...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\create_shortcut.ps1"
echo.
echo Done! Double-click "Atlas" on your Desktop anytime.
echo (It opens Atlas as a clean standalone app window and stops all services when you close it.)
pause
endlocal
