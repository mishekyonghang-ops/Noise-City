@echo off
cd /d "%~dp0"
echo Starting NoiseMap... keep this window open while you use the website.
start "" cmd /c "timeout /t 2 >nul & start http://localhost:8000"
where python >nul 2>nul && (python server.py) || (py server.py)
pause
