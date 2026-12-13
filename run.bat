@echo off
REM ============================================================
REM  DirectorAI - RUN (bat server + sidecar)
REM  Chay MOI LAN muon dung plugin (sau khi da setup.bat 1 lan).
REM  Mo 2 cua so: Sidecar (Python GPU :8000) + Server (Node :7778).
REM ============================================================
cd /d "%~dp0"

REM  Tat prompt "Corepack is about to download pnpm... [Y/n]" -> tu dong dong y.
set "COREPACK_ENABLE_DOWNLOAD_PROMPT=0"

if not exist "apps\context-engine\.venv\Scripts\python.exe" (
  echo [LOI] Chua setup. Chay setup.bat truoc.
  pause & exit /b 1
)

REM  Dung sach CA CAY process runtime cu (ke ca supervisor tu hoi sinh sidecar),
REM  cho port rong roi moi duoc khoi dong. Port process la -> fail-closed.
echo Don sach runtime cu va xac minh cong 7777/7778/8000...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\stop-runtime-verified.ps1" -Root "%~dp0."
if errorlevel 1 ( echo [LOI] Khong the don runtime cu an toan. & pause & exit /b 1 )

echo Bat SIDECAR (Python GPU, port 8000) - co supervisor tu khoi dong lai...
REM  Goi run-sidecar.bat = vong lap tu hoi sinh (chet vi bat ky ly do gi -> bat lai sau 3s).
start "DirectorAI Sidecar :8000" cmd /k "%~dp0run-sidecar.bat"

echo Bat SERVER (Node/tsx, port 7778)...
REM  Dung "serve" = tsx src/index.ts (chay thang TypeScript + resolve workspace).
REM  KHONG dung "start" (node dist/index.js) -- loi ERR_MODULE_NOT_FOUND vi
REM  cac package workspace export ./src/*.ts (node khong chay .ts). tsx KHONG
REM  can build truoc, va KHONG --watch nen khong tu restart (tranh rot ket noi).
start "DirectorAI Server :7778" cmd /k "cd /d "%~dp0" && pnpm --filter @directorai/server serve"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\verify-runtime-listeners.ps1" -Root "%~dp0." -TimeoutSeconds 180
if errorlevel 1 ( echo [LOI] Runtime khong dat exactly-one-listener. Khong mo them lan nua. & pause & exit /b 1 )

echo.
echo Da bat 2 dich vu. Cho ~30-60s (sidecar load model lan dau lau hon).
echo Mo Premiere -^> panel DirectorAI (Window -^> Extensions) la dung duoc.
echo Dong 2 cua so do de tat dich vu.
