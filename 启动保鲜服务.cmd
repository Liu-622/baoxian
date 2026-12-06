@echo off
chcp 65001 >nul
title 保鲜服务（关掉这个窗口服务就停了）
cd /d "%~dp0"

echo ============================================
echo   保鲜 - 本地核验服务
echo ============================================
echo.

echo [1/2] 检查端口 8731 是否已被占用...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8731" ^| findstr "LISTENING"') do (
    echo     端口已被 PID %%p 占用，先结束旧进程...
    taskkill /PID %%p /F >nul 2>&1
)
echo     端口空闲
echo.

echo [2/2] 启动服务（读取 .env.local 里的 key）...
echo.
echo   >>> 这个窗口请保持打开。关闭窗口 = 服务停止。
echo   >>> 浏览器访问 http://127.0.0.1:8731/ 能看到页面就是正常。
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-live.ps1"

echo.
echo 服务已退出（代码 %ERRORLEVEL%）。
echo 如果上面出现红色报错，截图发给我。
pause
