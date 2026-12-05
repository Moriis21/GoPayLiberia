@echo off
title GoPay Liberia LIVE on the hackathon hub - keep this window open
cd /d "%~dp0"
if not exist .env.live (
  echo The live settings file .env.live is missing. Ask the team for help.
  pause
  exit /b 1
)
echo Starting the database. Docker Desktop must be running...
docker start govpaydb >nul 2>&1
if errorlevel 1 (
  echo Could not start the database. Open Docker Desktop, wait until it says running, then run this file again.
  pause
  exit /b 1
)
timeout /t 3 /nobreak >nul
docker exec govpaydb psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='govpay_live'" | findstr "1" >nul
if errorlevel 1 (
  echo First run: creating a separate live database so the practice data stays untouched...
  docker exec govpaydb createdb -U postgres govpay_live
  node --env-file=.env.live scripts/seed.js --demo
  node --env-file=.env.live scripts/live-setup.js
)
echo.
echo GoPay is starting in LIVE mode on the hackathon hub, as Team 5.
echo Open http://localhost:3000 in your browser. Close this window to stop.
echo Payments approved in this mode are real payments on the shared test hub.
echo.
node --env-file=.env.live src/server.js
echo.
echo The app has stopped. Any error is shown above.
pause
