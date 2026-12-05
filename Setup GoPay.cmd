@echo off
title GoPay Liberia first time setup
cd /d "%~dp0"
echo.
echo  GoPay Liberia first time setup
echo  ===============================
echo.

echo Step 1 of 4: Checking Docker Desktop...
docker info >nul 2>&1
if errorlevel 1 (
  echo.
  echo Docker Desktop is not running.
  echo Open Docker Desktop, wait until it shows "Engine running", then double click this file again.
  echo.
  pause
  exit /b 1
)
echo Docker Desktop is running.
echo.

echo Step 2 of 4: Creating your settings file...
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\make-env.ps1"
if errorlevel 1 (
  echo Could not create the .env file. Send a photo of this window to the team.
  pause
  exit /b 1
)
echo.

echo Step 3 of 4: Building and starting the app and its database.
echo The first time this downloads about 300 MB and can take 5 to 10 minutes.
docker compose up --build -d
if errorlevel 1 (
  echo.
  echo The app did not start. Send a photo of this window to the team.
  pause
  exit /b 1
)
echo.

echo Step 4 of 4: Loading the demo data (agencies, users, services, references)...
docker compose run --rm app node scripts/seed.js --demo
if errorlevel 1 (
  echo.
  echo The demo data did not load. Wait one minute and double click this file again.
  pause
  exit /b 1
)

for /f "tokens=1,* delims==" %%a in ('findstr /b "DEMO_PASSWORD=" .env') do set DEMOPW=%%b
echo.
echo  ===============================================
echo  Setup finished.
echo.
echo  Portal:      http://localhost:3000
echo  Citizen app: http://localhost:3000/citizen
echo.
echo  Usernames:   admin, mof.maker, mof.checker, lra.revenue
echo  Password:    %DEMOPW%
echo  (the password is also saved in the .env file in this folder)
echo  ===============================================
echo.
start "" http://localhost:3000
pause
