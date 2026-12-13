@echo off
REM ============================================================
REM  DirectorAI - SIDECAR supervisor (ban phan phoi, tu khoi dong lai).
REM  Khac run-sidecar.bat goc: nap vendor\ffmpeg vao PATH truoc khi chay,
REM  de sidecar luon thay ffmpeg (khong phu thuoc may co cai ffmpeg hay khong).
REM  Dong cua so nay = tat han sidecar.
REM ============================================================
set "ROOT=%~dp0"
cd /d "%ROOT%apps\context-engine"

REM  ffmpeg nhung -> dau PATH (assemble/recut/render/frame-sampler can ffmpeg).
if exist "%ROOT%vendor\ffmpeg\ffmpeg.exe" set "PATH=%ROOT%vendor\ffmpeg;%PATH%"

REM  Tro cache model ve bundle (neu goi kem) -> khong tai lai, khong phu thuoc may.
if exist "%ROOT%set-model-env.bat" call "%ROOT%set-model-env.bat"

REM  Them Scripts dir cua Python vao PATH de goi duoc 'uv' (phuc hoi python nen neu can).
where uv >nul 2>nul || for /f "delims=" %%P in ('python -c "import sysconfig;print(sysconfig.get_path('scripts'))" 2^>nul') do set "PATH=%%P;%PATH%"
where uv >nul 2>nul || for /f "delims=" %%P in ('python -c "import sysconfig;print(sysconfig.get_path('scripts','nt_user'))" 2^>nul') do set "PATH=%%P;%PATH%"

if not exist ".venv\Scripts\python.exe" (
  echo [LOI] Chua co .venv. Chay setup-dist.bat truoc.
  pause & exit /b 1
)

:loop
echo.
echo ===== [Sidecar :8000] KHOI DONG (%date% %time%) =====

REM  Giai phong cong 8000 truoc khi bind (giet orphan con sot tu phien truoc).
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { try { Stop-Process -Id $_ -Force -ErrorAction Stop; Write-Host ('[Sidecar] da giai phong :8000 (giet orphan PID ' + $_ + ')') } catch {} }" 2>nul

REM  Tu phuc hoi python nen neu uv da GC/di doi (shim bao exit 103).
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
