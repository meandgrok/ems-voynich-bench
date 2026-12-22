@echo off
REM EMS-VOYNICH-BENCH (elle.evb) - standalone browser
cd /d "%~dp0"
python run-standalone.py
if errorlevel 1 pause
