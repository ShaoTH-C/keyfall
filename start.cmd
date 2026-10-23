@echo off
cd /d "%~dp0"
if exist "tools\omr\.venv\" start "keyfall PDF reader" /min cmd /c .\start-helper.cmd
if not exist node_modules call npm install
if not exist public\vendor\transkun\transkun.onnx call node tools\vendor\fetch-transkun.mjs
if not exist public\vendor\onnxruntime\ort-wasm-simd-threaded.jsep.wasm call node tools\vendor\fetch-transkun.mjs
call npx vite build
if errorlevel 1 (
  echo build failed
  pause
  exit /b 1
)
call npx vite preview --port 5188 --strictPort --open
