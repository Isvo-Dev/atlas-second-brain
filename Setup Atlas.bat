@echo off
setlocal
cd /d "%~dp0"
title Atlas First-Run Setup Wizard
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup_atlas.ps1"
if errorlevel 1 (
  echo.
  echo  [!] Setup encountered an issue. Review the message above.
  pause
  exit /b 1
)
echo.
set /p LAUNCH_NOW="Launch Atlas right now? [Y/n]: "
if /i "%LAUNCH_NOW%"=="n" goto :done
call "%~dp0Start Atlas.bat"
:done
endlocal
