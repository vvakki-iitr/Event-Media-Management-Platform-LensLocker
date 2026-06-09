@echo off
title LensLocker
echo ====================================================
echo             LensLocker - Starting...
echo ====================================================
echo.

cd /d "%~dp0"

:: Check if Node.js is installed
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not installed.
    echo Please install Node.js from https://nodejs.org/ first.
    echo.
    pause
    exit /b 1
)

:: Kill any existing node processes using port 3000
echo [INFO] Stopping any old LensLocker servers...
for /f "tokens=5" %%a in ('netstat -aon ^| findstr :3000 ^| findstr LISTENING 2^>nul') do (
    taskkill /F /PID %%a >nul 2>nul
)
timeout /t 2 /nobreak >nul

:: Install node modules if missing
if not exist "node_modules\" (
    echo [INFO] Installing dependencies (first time only)...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERROR] npm install failed. Check your internet connection.
        pause
        exit /b 1
    )
)

echo.
echo [INFO] Starting LensLocker Server...
echo [INFO] Browser will open in 3 seconds...
echo.
echo ====================================================
echo   DO NOT CLOSE THIS WINDOW while using the website
echo ====================================================
echo.

:: Start server in background, wait 3 seconds, then open browser
start /b node mainServer.js

timeout /t 3 /nobreak >nul

:: Open browser with cache-busting timestamp
start http://localhost:3000?nocache=%random%%random%

echo.
echo [OK] LensLocker is running at http://localhost:3000
echo [OK] Press Ctrl+C or close this window to stop.
echo.

:: Keep window alive
:wait
timeout /t 60 /nobreak >nul
goto wait
