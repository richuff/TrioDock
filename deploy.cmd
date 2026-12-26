@echo off
setlocal
cd /d "%~dp0"
echo ========================================
echo   TrioDock 一键打包部署脚本
echo ========================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy.ps1" %*
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERROR] 部署失败，请检查上方日志。
    pause
    exit /b %ERRORLEVEL%
)
echo.
echo [OK] 一键打包部署已完成！
echo 产物路径: D:\TrioDock
echo.
pause
