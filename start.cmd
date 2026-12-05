@echo off
rem Double-click to start Q2 Transfer on Windows.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org and try again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing for the first time, this takes a minute...
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
call npm start
pause
