@echo off
cd /d "%~dp0"
echo ============================================
echo  Math Bank local server on port 8000
echo  Phone/iPad must be on the same Wi-Fi.
echo  Open: http://YOUR-PC-IP:8000
echo ============================================
echo.
ipconfig | findstr /C:"IPv4"
echo.
where python >nul 2>nul
if %errorlevel%==0 goto usepython
where py >nul 2>nul
if %errorlevel%==0 goto usepylauncher
echo Python is not installed. Please install Python first.
pause
exit /b
:usepython
python -m http.server 8000 --bind 0.0.0.0
goto done
:usepylauncher
py -m http.server 8000 --bind 0.0.0.0
:done
pause
