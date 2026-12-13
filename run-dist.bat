@echo off
REM ============================================================
REM  DirectorAI - RUN (ban phan phoi). Bat moi lan muon dung plugin.
REM  Mo 2 cua so: Sidecar (Python GPU :8000) + Server (Node :7778).
REM ============================================================
cd /d "%~dp0"
title DirectorAI - Run

set "COREPACK_ENABLE_DOWNLOAD_PROMPT=0"

if not exist "apps\context-engine\.venv\Scripts\python.exe" (
  echo [LOI] Chua setup. Chay  setup-dist.bat  ^(hoac CAI-DAT.bat^) truoc.
  pause & exit /b 1
)

REM  Bao dam localhost KHONG bi day qua proxy he thong (neu may co proxy bat).
REM  Neu localhost bi proxy nuot, panel UXP khong noi duoc ws://127.0.0.1:7778.
REM  Chi chinh khi can; may khong co proxy -> khong lam gi. Xem tools\fix-localhost-proxy.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\fix-localhost-proxy.ps1"

REM  Dung sach CA CAY process runtime cu (ke ca supervisor tu hoi sinh sidecar),
REM  cho port rong roi moi duoc khoi dong. Port process la -> fail-closed.
echo Don sach runtime cu va xac minh cong 7777/7778/8000...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\stop-runtime-verified.ps1" -Root "%~dp0."
if errorlevel 1 ( echo [LOI] Khong the don runtime cu an toan. & pause & exit /b 1 )

echo Bat SIDECAR (Python GPU, port 8000) - co supervisor tu khoi dong lai...
start "DirectorAI Sidecar :8000" cmd /k "%~dp0run-sidecar-dist.bat"

echo Bat SERVER (Node/tsx, port 7778)...
start "DirectorAI Server :7778" cmd /k "cd /d "%~dp0" && pnpm --filter @directorai/server serve"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\verify-runtime-listeners.ps1" -Root "%~dp0." -TimeoutSeconds 180
if errorlevel 1 ( echo [LOI] Runtime khong dat exactly-one-listener. Khong mo them lan nua. & pause & exit /b 1 )

echo.
echo Da bat 2 dich vu. Cho ~30-60s (sidecar load model lan dau lau hon).
echo Mo Premiere -^> panel DirectorAI (Window -^> UXP Plugins -^> DirectorAI) la dung duoc.
echo Dong 2 cua so do de tat dich vu.
