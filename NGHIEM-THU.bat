@echo off
REM ============================================================
REM  DirectorAI - NGHIEM THU (smoke test sau khi cai / update)
REM  Chay tai thu muc cai (C:\DirectorAI). Kiem nhanh:
REM    state/gpu/files + server:7778 + sidecar:8000 + update.check.
REM  Chay run-dist.bat truoc de co dich vu, roi chay file nay.
REM ============================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "ROOT=%~dp0"
set "OKALL=1"

echo ============================================================
echo   DirectorAI - NGHIEM THU (smoke test)
echo   Thu muc: %ROOT%
echo ============================================================

REM --- 1) File trang thai ---
if exist "%ROOT%.dai-state.txt" (
  for /f "usebackq eol=# tokens=1,2 delims==" %%A in ("%ROOT%.dai-state.txt") do if /I "%%A"=="build" echo   [ok] .dai-state build=%%B
) else (
  echo   [X] thieu .dai-state.txt
  set "OKALL=0"
)
if exist "%ROOT%.dai-gpu.txt"   ( echo   [ok] .dai-gpu.txt co ) else ( echo   [!] chua co .dai-gpu.txt ^(co sau setup GPU^) )
if exist "%ROOT%.dai-files.txt" ( echo   [ok] .dai-files.txt co ^(purge san sang^) ) else ( echo   [!] chua co .dai-files.txt ^(co sau update dau^) )
if not exist "%ROOT%package.json" ( echo   [X] thieu package.json ^(chua cai?^) & set "OKALL=0" )

REM --- 2) Dich vu ---
set "P7778=0" & set "P8000=0"
for /f %%P in ('powershell -NoProfile -Command "(Get-NetTCPConnection -LocalPort 7778 -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count"') do set "P7778=%%P"
for /f %%P in ('powershell -NoProfile -Command "(Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count"') do set "P8000=%%P"
if "!P7778!"=="0" ( echo   [X] server :7778 CHUA chay -^> chay run-dist.bat truoc & set "OKALL=0" ) else ( echo   [ok] server :7778 dang chay )
if "!P8000!"=="0" ( echo   [!] sidecar :8000 chua chay ^(co the dang load model^) ) else ( echo   [ok] sidecar :8000 dang chay )

REM --- 3) update.check qua server ---
if not "!P7778!"=="0" (
  where node >nul 2>nul
  if not errorlevel 1 (
    call node "%ROOT%tools\smoke-ws.mjs"
    if errorlevel 1 set "OKALL=0"
  ) else (
    echo   [!] khong co node de goi update.check
  )
)

echo ============================================================
if "!OKALL!"=="1" ( echo   KET QUA: PASS - ban cai san sang. ) else ( echo   KET QUA: CO LOI - xem cac dong [X] o tren. )
echo ============================================================
if not defined DAI_NOPAUSE pause
