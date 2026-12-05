@echo off
title Start GoPay Liberia
cd /d "%~dp0"
docker info >nul 2>&1
if errorlevel 1 (
  echo Docker Desktop is not running. Open it, wait until it shows "Engine running", then double click this file again.
  pause
  exit /b 1
)
if not exist .env (
  echo This folder has not been set up yet. Double click "Setup GoPay.cmd" first.
  pause
  exit /b 1
)
echo Starting GoPay Liberia...
docker compose up -d
if errorlevel 1 (
  echo The app did not start. Send a photo of this window to the team.
  pause
  exit /b 1
)
timeout /t 5 /nobreak >nul
echo GoPay Liberia is running at http://localhost:3000
start "" http://localhost:3000
timeout /t 5 /nobreak >nul
