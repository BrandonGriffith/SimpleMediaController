@echo off
title Simple Media Controller
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo The app's packages aren't installed. See README.md.
  pause
  exit /b 1
)
echo Starting Simple Media Controller. Keep this window open while you use it.
call npm start
if errorlevel 1 pause
