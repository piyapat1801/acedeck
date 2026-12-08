@echo off
setlocal EnableExtensions
title AceDeck
cd /d "%~dp0"

set "PORT=%ACEDECK_PORT%"
if "%PORT%"=="" set "PORT=3069"

set "MODE=prod"
set "FORCE_BUILD=0"
for %%A in (%*) do (
  if /I "%%~A"=="--dev" set "MODE=dev"
  if /I "%%~A"=="-d" set "MODE=dev"
  if /I "%%~A"=="--build" set "FORCE_BUILD=1"
  if /I "%%~A"=="-b" set "FORCE_BUILD=1"
)

echo.
echo ========================================
echo   AceDeck Launcher
echo ========================================
echo.

:: 1. Verify Node.js
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH.
  echo         Please install Node.js 16+ from https://nodejs.org/
  echo.
  pause
  exit /b 1
)

:: 2. Install dependencies if missing
if not exist "node_modules" (
  echo [INFO] Installing dependencies ^(npm install^)...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    echo.
    pause
    exit /b 1
  )
)

:: 3. Start Ace Stream Engine in background if installed and not already running
call :ensure_ace_engine

:: 4. Dev mode (--dev)
if /I "%MODE%"=="dev" goto :run_dev

:: 5. Production mode: check if AceDeck is already running on %PORT%
node -e "const n=require('net');const s=n.connect(%PORT%,'127.0.0.1',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),500);" >nul 2>&1
if not errorlevel 1 (
  echo [OK]   AceDeck is already running at http://127.0.0.1:%PORT%
  echo [INFO] Opening browser...
  start "" "http://127.0.0.1:%PORT%"
  timeout /t 2 /nobreak >nul
  exit /b 0
)

:: 6. Build frontend automatically if dist is missing, stale, or --build was passed
set "NEED_BUILD=%FORCE_BUILD%"
if "%NEED_BUILD%"=="0" (
  node -e "const fs=require('fs'),p=require('path');const d='dist/index.html';if(!fs.existsSync(d))process.exit(2);const dm=fs.statSync(d).mtimeMs;function newer(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=p.join(dir,e.name);if(e.isDirectory()){if(newer(f))return true;}else if(fs.statSync(f).mtimeMs>dm)return true;}return false;}if((fs.existsSync('index.html')&&fs.statSync('index.html').mtimeMs>dm)||newer('src')||newer('shared'))process.exit(2);" >nul 2>&1
  if errorlevel 2 set "NEED_BUILD=1"
)

if "%NEED_BUILD%"=="1" (
  echo [INFO] Building frontend ^(npm run build^)...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    echo.
    pause
    exit /b 1
  )
)

:: 7. Launch browser once server starts listening, then run server in foreground
echo [INFO] Starting AceDeck on http://127.0.0.1:%PORT%
echo [INFO] Keep this window open while using AceDeck. Press Ctrl+C to stop.
echo.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 40;$i++){try{$c=New-Object System.Net.Sockets.TcpClient('127.0.0.1',%PORT%);$c.Close();Start-Process 'http://127.0.0.1:%PORT%';break}catch{Start-Sleep -Milliseconds 250}}"

node server/index.mjs
if errorlevel 1 (
  echo.
  echo [ERROR] AceDeck server stopped with an error.
  pause
  exit /b 1
)
exit /b 0

:run_dev
echo [INFO] Starting AceDeck in DEV mode ^(http://localhost:5173^)...
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 60;$i++){try{$c=New-Object System.Net.Sockets.TcpClient('127.0.0.1',5173);$c.Close();Start-Process 'http://localhost:5173';break}catch{Start-Sleep -Milliseconds 300}}"
call npm run dev
if errorlevel 1 (
  echo.
  echo [ERROR] AceDeck dev server exited with an error.
  pause
  exit /b 1
)
exit /b 0

:ensure_ace_engine
tasklist /FI "IMAGENAME eq ace_engine.exe" 2>nul | find /I "ace_engine.exe" >nul
if not errorlevel 1 (
  echo [OK]   Ace Stream Engine is already running.
  exit /b 0
)
set "ACE_ENGINE="
if exist "%APPDATA%\ACEStream\engine\ace_engine.exe" set "ACE_ENGINE=%APPDATA%\ACEStream\engine\ace_engine.exe"
if not defined ACE_ENGINE if exist "%LOCALAPPDATA%\ACEStream\engine\ace_engine.exe" set "ACE_ENGINE=%LOCALAPPDATA%\ACEStream\engine\ace_engine.exe"
if not defined ACE_ENGINE if exist "%ProgramFiles%\ACEStream\engine\ace_engine.exe" set "ACE_ENGINE=%ProgramFiles%\ACEStream\engine\ace_engine.exe"
if not defined ACE_ENGINE if exist "%ProgramFiles(x86)%\ACEStream\engine\ace_engine.exe" set "ACE_ENGINE=%ProgramFiles(x86)%\ACEStream\engine\ace_engine.exe"
if defined ACE_ENGINE (
  echo [INFO] Starting Ace Stream Engine...
  start "" "%ACE_ENGINE%"
) else (
  echo [INFO] Ace Stream Engine not found ^(HLS streams still work in browser^).
)
exit /b 0
