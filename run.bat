@echo off
REM EMS-VOYNICH-BENCH (elle.evb) - Deck Host window
cd /d "%~dp0prod"
python run-in-deck-host.py
if errorlevel 1 pause
