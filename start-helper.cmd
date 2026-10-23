@echo off
cd /d "%~dp0"
set "PY=tools\omr\.venv\python.exe"
if not exist "%PY%" set "PY=tools\omr\.venv\Scripts\python.exe"
if not exist "%PY%" (
  echo The PDF reader is not installed. Run tools\omr\setup-helper.cmd once, then start this again.
  pause
  exit /b 1
)
if not exist "tools\omr\.work" mkdir "tools\omr\.work"
set "TMP=%~dp0tools\omr\.work"
set "TEMP=%~dp0tools\omr\.work"
title keyfall PDF reader
"%PY%" -I tools\omr\helper.py %*
if errorlevel 1 pause
