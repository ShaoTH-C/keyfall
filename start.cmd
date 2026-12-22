@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
call npx vite build
if errorlevel 1 (
  echo build failed
  pause
  exit /b 1
)
call npx vite preview --port 5188 --strictPort --open
