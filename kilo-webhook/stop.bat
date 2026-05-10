@echo off
title Stopping Kilo Webhook...
cd /d "%~dp0"

echo.
echo Stopping Kilo Webhook server...

REM Kill node processes on port 3000
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3000.*LISTENING"') do (
    echo   Killing PID %%p on port 3000...
    taskkill /pid %%p /f >nul 2>&1
    echo   Done.
    goto :kill_kilo
)

echo   No server found on port 3000.

:kill_kilo
REM Also kill any orphan kilo.exe processes
taskkill /im kilo.exe /f >nul 2>&1 && echo   Killed kilo.exe processes.

echo.
echo Kilo Webhook stopped.
echo.
pause
