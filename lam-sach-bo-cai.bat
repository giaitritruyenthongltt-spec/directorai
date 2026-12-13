@echo off
REM ============================================================
REM  DirectorAI - LAM SACH BO CAI
REM  Xoa cac thu muc/file MAY-RIENG hoac SINH-RA khoi thu muc nay,
REM  de bo cai SACH -> nen (.zip) phan phoi / update ma khong xung dot.
REM
REM  XOA:  node_modules (goc + apps\* + packages\*), .venv, dist (moi noi),
REM        .turbo, *.tsbuildinfo, .env, vendor\model-cache (~2.1GB - may tu tai tu HF)
REM  GIU:  source code, vendor\ffmpeg, *.bat, *.json
REM
REM  CHI chay tren BO CAI (thu muc phan phoi) - KHONG chay tren C:\DirectorAI
REM  dang su dung (se xoa mat venv/model dang chay).
REM ============================================================
setlocal
cd /d "%~dp0"

echo.
echo  Thu muc se lam sach:  %~dp0
echo.
echo  Se XOA:  node_modules, .venv, dist, .turbo, *.tsbuildinfo, .env
echo           vendor\model-cache (~2.1GB - moi may tu tai lai tu HuggingFace)
echo  Se GIU:  source, vendor\ffmpeg, *.bat
echo.
set /p OK="Go 'y' roi Enter de xac nhan XOA (khac = huy): "
if /I not "%OK%"=="y" ( echo Da huy. & pause & exit /b 0 )

echo.
echo [1/7] Xoa node_modules (goc)...
if exist "node_modules" rd /s /q "node_modules"
echo [2/7] Xoa node_modules (apps\* + packages\*)...
for /d %%A in (apps\* packages\*) do if exist "%%A\node_modules" rd /s /q "%%A\node_modules"
echo [3/7] Xoa .venv...
if exist "apps\context-engine\.venv" rd /s /q "apps\context-engine\.venv"
echo [4/7] Xoa dist (moi noi)...
if exist "dist" rd /s /q "dist"
for /d %%A in (apps\* packages\*) do if exist "%%A\dist" rd /s /q "%%A\dist"
echo [5/7] Xoa .turbo + *.tsbuildinfo...
if exist ".turbo" rd /s /q ".turbo"
del /s /q "*.tsbuildinfo" >nul 2>nul
echo [6/7] Xoa vendor\model-cache (~2.1GB - may tu tai lai tu HF khi setup)...
if exist "vendor\model-cache" rd /s /q "vendor\model-cache"
echo [7/7] Xoa .env + secret admin (publish-config/ftp-config/.secrets)...
if exist ".env" del /q ".env"
if exist "publish-config.txt" del /q "publish-config.txt"
if exist "ftp-config.txt" del /q "ftp-config.txt"
REM  .secrets chua KHOA RIENG ky so (S1) - TUYET DOI khong duoc lot sang may nhan vien.
if exist ".secrets" rd /s /q ".secrets"

echo.
echo  ================================================================
echo   XONG - bo cai da SACH.
echo   Gio co the nen thu muc nay thanh .zip de phan phoi / update.
echo   (Tren may dich: giai nen -^> chay CAI-DAT.bat -^> cai vao C:\DirectorAI)
echo  ================================================================
pause
