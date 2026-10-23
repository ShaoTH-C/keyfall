@echo off
rem about 4 GB with an NVIDIA GPU, 1 GB without, -Cpu skips CUDA
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-helper.ps1" %*
if errorlevel 1 (
  echo.
  echo setup did not finish, see the message above
  pause
  exit /b 1
)
pause
