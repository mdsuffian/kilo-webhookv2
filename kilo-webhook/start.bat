@echo off
title Kilo Webhook
cd /d "%~dp0"

echo.
echo ╔══════════════════════════════════════════════════════════╗
echo ║         KILO WEBHOOK — Powered by Kilo Code SDK          ║
echo ╚══════════════════════════════════════════════════════════╝
echo.
echo   Web UI     :  http://localhost:3000
echo   Prompt API :  POST http://localhost:3000/api/prompt
echo   Health     :  GET  http://localhost:3000/api/health
echo   Sessions   :  GET  http://localhost:3000/api/session
echo   Config     :  GET/POST http://localhost:3000/api/config
echo.
echo   Press Ctrl+C to stop
echo.

node server.js
pause
