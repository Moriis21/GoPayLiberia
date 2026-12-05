@echo off
title Stop GoPay Liberia
cd /d "%~dp0"
echo Stopping GoPay Liberia. Your demo data is kept for next time.
docker compose stop
timeout /t 5 /nobreak >nul
