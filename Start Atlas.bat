@echo off
setlocal
cd /d "%~dp0"
title Starting Atlas...
echo.
echo  Starting Atlas (Local Workspace Server + ICM Sidecar + Ollama + MCP)...
echo  (Keeping chat and embedding models warm in memory for fast responses)
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_atlas_v2.ps1" -WithMcp
if errorlevel 3 (
  rem Atlas runs, but a prepared restore has not happened. The text above says what to do.
  pause
  goto open
)
if errorlevel 2 (
  echo.
  pause
  exit /b 1
)
if errorlevel 1 (
  echo.
  echo  [!] Atlas failed to start. Check .local\logs\ for details.
  pause
  exit /b 1
)
:open
echo.
echo  Atlas is online! Opening http://127.0.0.1:3001 in your browser...
start "" "http://127.0.0.1:3001"
timeout /t 2 /nobreak >nul
endlocal
