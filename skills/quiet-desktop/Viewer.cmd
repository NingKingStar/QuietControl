@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File "%~dp0scripts\QuietDesktop.ps1" -Viewer
if errorlevel 1 pause
