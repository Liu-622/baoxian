@echo off
chcp 65001 >nul
title baoxian service
rem Keep this file pure ASCII: cmd parses .cmd in the OEM codepage.

cd /d "%~dp0.."

echo ==========================================
echo   baoxian local service - port 8731
echo ==========================================
echo.

netstat -ano | findstr ":8731" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [status] already running
    echo [url]    http://127.0.0.1:8731/
    echo.
    echo Press any key to stop it.
    pause >nul
    for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8731" ^| findstr "LISTENING"') do (
        taskkill /PID %%p /F >nul 2>&1
    )
    echo [stopped]
    pause
    exit /b 0
)

echo [status] not running, starting...
wscript.exe "%~dp0scripts\start-hidden.vbs"

rem wait for the port to come up
for /L %%i in (1,1,20) do (
    timeout /t 1 /nobreak >nul
    netstat -ano | findstr ":8731" | findstr "LISTENING" >nul 2>&1
    if not errorlevel 1 goto :up
)

echo [failed] port 8731 did not come up
echo check server-autostart.log in the project folder
pause
exit /b 1

:up
echo [ok] service is up: http://127.0.0.1:8731/
echo.
echo This window can be closed. The service keeps running.
pause
