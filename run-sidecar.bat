@echo off
REM ============================================================
REM  DirectorAI - SIDECAR supervisor (tu khoi dong lai).
REM  Chay trong cua so RIENG (run.bat goi). Neu uvicorn thoat vi
REM  bat ky ly do gi (crash / bi kill / OOM) -> tu bat lai sau 3s.
REM  Dong cua so nay = tat han sidecar.
REM ============================================================
cd /d "%~dp0apps\context-engine"

if not exist ".venv\Scripts\python.exe" (
  echo [LOI] Chua co .venv. Chay setup.bat truoc.
  pause & exit /b 1
)

:loop
echo.
echo ===== [Sidecar :8000] KHOI DONG (%date% %time%) =====

REM  GIAI PHONG CONG 8000 TRUOC KHI BIND: sidecar CU con sot (vd tu phien truoc /
REM  process detached khong co cua so) van LISTEN :8000 -> uvicorn moi bao
REM  [Errno 10048] bind fail -> loop vo tan. Dau moi vong, process cua VONG TRUOC
REM  da thoat, nen bat ky ai con om :8000 deu la ORPHAN -> giet de doc cong.
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { try { Stop-Process -Id $_ -Force -ErrorAction Stop; Write-Host ('[Sidecar] da giai phong :8000 (giet orphan PID ' + $_ + ')') } catch {} }" 2>nul

REM  TU PHUC HOI: python cua .venv la shim tro toi python do uv quan ly. Neu uv
REM  GC/di doi python nen -> shim bao "No Python at..." (exit 103). Kiem tra
REM  nhanh; neu hong -> cai lai python nen qua uv (idempotent) roi chay tiep.
.venv\Scripts\python.exe -c "import sys" >nul 2>&1
if errorlevel 1 (
  echo [Sidecar] venv python KHONG chay duoc -^> phuc hoi python nen qua uv...
  where uv >nul 2>&1 && uv python install 3.11.15
)

REM  Dung venv python TRUC TIEP (KHONG "uv run" -- tranh torch CPU).
.venv\Scripts\python.exe -m uvicorn directorai_context.main:app --host 127.0.0.1 --port 8000 --app-dir src
echo.
echo ===== [Sidecar :8000] DA THOAT (ma %errorlevel%). Tu khoi dong lai sau 3s... =====
echo       (Dong cua so nay neu muon TAT HAN sidecar)
timeout /t 3 /nobreak >nul
goto loop
