@echo off
setlocal EnableExtensions EnableDelayedExpansion

:: ============================================================================
:: StudioFlow Local Dev Launcher (Windows -> WSL2)
:: - Opens visible Backend (FastAPI) & Frontend (Next.js) WSL terminals
:: - Polls both http://localhost:8000/api/health and http://localhost:3000
:: - Opens http://localhost:3000 in your default browser ONLY once both are ready
:: ============================================================================

set "PROJECT_DIR=%~dp0."
set "BACKEND_URL=http://localhost:8000/api/health"
set "FRONTEND_URL=http://localhost:3000"
set "MAX_ATTEMPTS=150"

cd /d "%~dp0"

echo ==========================================
echo   StudioFlow Dev Launcher
echo ==========================================
echo Project: "%~dp0"
echo.

:: Detect installed Ubuntu WSL distro safely (avoiding hardcoded distro errors)
set "WSL_DISTRO="
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "$lines = (wsl.exe -l -q 2>$null) -replace '\x00','' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' -and $_ -notmatch '^docker-desktop' }; $u = $lines | Where-Object { $_ -match '^Ubuntu' } | Select-Object -First 1; if ($u) { $u } elseif ($lines) { $lines[0] }"`) do (
    set "WSL_DISTRO=%%D"
)

set "WSL_DISTRO_ARG="
if not "!WSL_DISTRO!"=="" (
    set WSL_DISTRO_ARG=-d "!WSL_DISTRO!"
    echo [StudioFlow] Using WSL distro: !WSL_DISTRO!
) else (
    echo [StudioFlow] Using default WSL distro
)

:: Launch visible Backend & Frontend terminals (Windows Terminal tabs if installed, else normal windows)
where wt.exe >nul 2>&1
if %errorlevel%==0 (
    echo [StudioFlow] Launching Backend and Frontend in Windows Terminal tabs...
    start "" wt.exe --title "StudioFlow Backend" wsl.exe !WSL_DISTRO_ARG! --cd "%PROJECT_DIR%" -- bash ./scripts/run-backend.sh ^; new-tab --title "StudioFlow Frontend" wsl.exe !WSL_DISTRO_ARG! --cd "%PROJECT_DIR%" -- bash ./scripts/run-frontend.sh
) else (
    echo [StudioFlow] Launching visible Backend and Frontend WSL terminals...
    start "StudioFlow Backend" wsl.exe !WSL_DISTRO_ARG! --cd "%PROJECT_DIR%" -- bash ./scripts/run-backend.sh
    start "StudioFlow Frontend" wsl.exe !WSL_DISTRO_ARG! --cd "%PROJECT_DIR%" -- bash ./scripts/run-frontend.sh
)

:: Choose readiness probe (prefer native curl.exe, fallback to PowerShell)
set "USE_CURL=0"
where curl.exe >nul 2>&1
if %errorlevel%==0 set "USE_CURL=1"

echo.
echo [StudioFlow] Waiting for StudioFlow backend ^& frontend to become ready...
echo (Press Ctrl+C to cancel waiting; servers will keep running in their terminals.)
echo.

set /a ATTEMPT=0
:POLL_LOOP
set /a ATTEMPT+=1
set /a ELAPSED=ATTEMPT*2
set "BACKEND_OK=0"
set "FRONTEND_OK=0"

if "!USE_CURL!"=="1" (
    curl.exe -fsS --max-time 2 -o nul "%BACKEND_URL%" >nul 2>&1
    if !errorlevel!==0 set "BACKEND_OK=1"
    curl.exe -fsS --max-time 2 -o nul "%FRONTEND_URL%" >nul 2>&1
    if !errorlevel!==0 set "FRONTEND_OK=1"
) else (
    powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 '%BACKEND_URL%'; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 400) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
    if !errorlevel!==0 set "BACKEND_OK=1"
    powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 '%FRONTEND_URL%'; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 400) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
    if !errorlevel!==0 set "FRONTEND_OK=1"
)

if "!BACKEND_OK!"=="1" (set "B_STATUS=READY") else (set "B_STATUS=starting...")
if "!FRONTEND_OK!"=="1" (set "F_STATUS=READY") else (set "F_STATUS=starting...")

echo   [!ELAPSED!s] Waiting for StudioFlow backend ^& frontend... Backend: !B_STATUS! ^| Frontend: !F_STATUS!

if "!BACKEND_OK!"=="1" if "!FRONTEND_OK!"=="1" goto SERVERS_READY

if !ATTEMPT! geq %MAX_ATTEMPTS% (
    echo.
    echo [WARN] Timed out after 5 minutes waiting for both servers.
    echo Check the StudioFlow Backend and Frontend terminal windows for startup logs.
    pause
    exit /b 1
)

timeout /t 2 /nobreak >nul
goto POLL_LOOP

:SERVERS_READY
echo.
echo [StudioFlow] Both servers are READY!
echo [StudioFlow] Opening %FRONTEND_URL% in your default browser...
start "" "%FRONTEND_URL%"

timeout /t 2 /nobreak >nul
endlocal
exit /b 0
