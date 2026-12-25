@echo off
setlocal
REM Koda — One-Click Desktop App Launcher (Windows)
REM Double-click to start Koda in a frameless app window (no terminal or Docker required).
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0scripts\launch-koda.ps1" %*
endlocal
