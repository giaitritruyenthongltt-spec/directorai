@echo off
REM ============================================================
REM  DirectorAI - TAO BO CAI (tao ban phan phoi cho may moi)
REM  Copy cay DEV -> D:\DirectorAI-bo-cai (loai runtime/model-cache/.secrets,
REM  GIU vendor/ffmpeg + vendor/upscale/engine + YuNet .onnx + phien-ban.txt),
REM  roi chay lam-sach-bo-cai.bat. Xong -> nen thu muc do de phat cho may moi.
REM  Chay TREN CAY DEV (D:\DirectorAI-Next). KHONG cham cay dev goc.
REM ============================================================
setlocal
cd /d "%~dp0"
set "SRC=%~dp0"
set "DST=D:\DirectorAI-bo-cai"

echo [1/2] Copy dev -^> %DST% (loai node_modules/.venv/dist/model-cache/.secrets)...
if exist "%DST%" rmdir /s /q "%DST%"
robocopy "%SRC:~0,-1%" "%DST%" /E /NFL /NDL /NJH /NJS /NP /XD node_modules .venv dist .turbo .git __pycache__ .cache .secrets update-cat-track .claude model-cache /XF .env *.tsbuildinfo *.log *.bak publish-config.txt ftp-config.txt .dai-state.txt .dai-gpu.txt .dai-files.txt >nul
if errorlevel 8 ( echo [LOI] robocopy that bai - ma !errorlevel!. & pause & exit /b 1 )

echo [2/2] Lam sach ban copy...
echo y| call "%DST%\lam-sach-bo-cai.bat" >nul

echo.
echo  ================================================================
echo    XONG - bo cai o %DST% (build tu phien-ban.txt).
echo    Nen thu muc do thanh .zip -^> phat cho may moi -^> CAI-DAT.bat.
echo  ================================================================
pause
