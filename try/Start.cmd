@echo off
rem An older test build would only show its own window again. This ends that one, by its own name, and nothing else.
taskkill /IM "Chord Dictation Test.exe" /F >nul 2>&1
timeout /t 2 /nobreak >nul
start "" "%~dp0Chord Dictation Test.exe"
