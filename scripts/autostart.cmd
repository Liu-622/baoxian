@echo off
rem Autostart entry for the baoxian local service.
rem Keep this file pure ASCII: cmd parses .cmd in the OEM codepage,
rem and any UTF-8 Chinese text here breaks the parser.

cd /d "%~dp0.."

set "NODE_EXE=%BOX_AGENT_NODE%"
if not defined NODE_EXE set "NODE_EXE=node.exe"

set "LOG=%~dp0..\server-autostart.log"

netstat -ano | findstr ":8731" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo %date% %time% already running >> "%LOG%"
    exit /b 0
)

echo %date% %time% launching >> "%LOG%"
start "baoxian-service" /min "%NODE_EXE%" "%~dp0autostart.mjs"
exit /b 0
