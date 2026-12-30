@echo off
setlocal
cd /d "%~dp0"
title Stopping Atlas...
echo.
echo  Stopping all local Atlas services cleanly...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_atlas_v2.ps1" -Stop
if errorlevel 1 (
  echo.
  echo  [!] Atlas is still running. It could not be stopped from here.
  echo      Restart the computer, or ask whoever set Atlas up.
  pause
  exit /b 1
)
echo.
echo  Atlas stopped.
timeout /t 2 /nobreak >nul
endlocal
