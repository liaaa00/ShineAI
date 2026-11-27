@echo off
setlocal
chcp 65001 >nul
where node.exe >nul 2>&1
if errorlevel 1 if exist "%~dp0..\..\node-v20.20.2-win-x64\node.exe" set "PATH=%~dp0..\..\node-v20.20.2-win-x64;%PATH%"
node "%~dp0start-latest-dev.mjs"
set "SHINEAI_START_EXIT=%ERRORLEVEL%"
if not "%SHINEAI_START_EXIT%"=="0" pause
exit /b %SHINEAI_START_EXIT%
