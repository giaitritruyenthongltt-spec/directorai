@echo off
REM ============================================================
REM  DirectorAI - DOCTOR (kiem tra suc khoe cai dat)
REM  In bang OK/X cho tung hang muc + cach sua. Chay luc nao cung duoc.
REM ============================================================
REM  disabledelayedexpansion: ep tat de dau '!' trong cac nhan [! ] hien dung
REM  (doctor co the duoc 'call' tu setup-dist.bat dang bat delayed expansion).
setlocal disabledelayedexpansion
cd /d "%~dp0"
title DirectorAI - Doctor
set "PY=apps\context-engine\.venv\Scripts\python.exe"
set "FAIL=0"

echo.
echo ===================== DirectorAI DOCTOR =====================
echo  Thu muc: %cd%
echo ============================================================
echo.

REM --- Phan mem nen ---
call :chk_cmd node    "Node.js"   "Cai >=20: https://nodejs.org"
call :chk_cmd python  "Python"    "Cai 3.11/3.12, tick Add to PATH"
call :chk_cmd pnpm    "pnpm"      "Chay setup-dist.bat (tu cai)"
call :chk_cmd uv      "uv"        "Chay setup-dist.bat (tu cai)"

REM --- ffmpeg (vendor) ---
if exist "vendor\ffmpeg\ffmpeg.exe" (
  echo   [OK] ffmpeg            ^(vendor\ffmpeg^)
) else (
  where ffmpeg >nul 2>nul && ( echo   [OK] ffmpeg            ^(trong PATH^) ) || ( echo   [X ] ffmpeg            -^> chay setup-dist.bat de tai vendor\ffmpeg & set "FAIL=1" )
)

REM --- venv ---
if not exist "%PY%" (
  echo   [X ] Python venv       -^> chua setup. Chay setup-dist.bat truoc.
  set "FAIL=1"
  goto :ports
)
echo   [OK] Python venv

REM --- NVIDIA driver ---
where nvidia-smi >nul 2>nul && ( echo   [OK] NVIDIA driver     ^(nvidia-smi^) ) || ( echo   [X ] NVIDIA driver     -^> cai driver NVIDIA moi & set "FAIL=1" )

REM --- torch + CUDA ---
call "%PY%" -c "import torch,sys; sys.exit(0 if torch.cuda.is_available() else 2)" >nul 2>nul
if errorlevel 2 ( echo   [X ] torch CUDA        -^> torch ban CPU. Chay lai setup-dist.bat ^(dung CUDA tag^) & set "FAIL=1" ) else (
  if errorlevel 1 ( echo   [X ] torch             -^> chua cai. Chay setup-dist.bat & set "FAIL=1" ) else ( echo   [OK] torch CUDA )
)

REM --- ML phu ---
call "%PY%" -c "import demucs" >nul 2>nul && ( echo   [OK] demucs ^(tach nhac/SFX^) ) || ( echo   [! ] demucs THIEU      -^> recut van chay, mat tach nhac/SFX. setup-dist.bat de cai. )
call "%PY%" -c "import ultralytics" >nul 2>nul && ( echo   [OK] ultralytics/YOLO ) || ( echo   [! ] YOLO THIEU        -^> reframe ve giua khung. setup-dist.bat de cai. )
call "%PY%" -c "import panns_inference" >nul 2>nul && ( echo   [OK] panns_inference ) || ( echo   [! ] PANNs THIEU       -^> phan loai audio gioi han. )

REM --- Do mat (YuNet) + Beauty Box (lam min da) ---
if exist "apps\context-engine\src\directorai_context\models\face_detection_yunet_2023mar.onnx" (
  call "%PY%" -c "import cv2,sys; sys.exit(0 if hasattr(cv2,'FaceDetectorYN') else 1)" >nul 2>nul && ( echo   [OK] Do mat YuNet ^(lam min da^) ) || ( echo   [! ] opencv thieu FaceDetectorYN -^> nang opencv-python-headless^>=4.10 )
) else (
  echo   [! ] Model YuNet THIEU  -^> lam min da khong chay. Chay: powershell -File tools\fetch-face-model.ps1
)
echo   [i] Beauty Box la plugin NGOAI ^(Digital Anarchy^) - cai TAY trong Premiere neu muon lam min da. Mau/look khong can.

REM --- Runtime HE THONG (may vua cai lai Win RAT hay thieu) ---
if exist "%SystemRoot%\System32\vcruntime140_1.dll" ( echo   [OK] VC++ Redistributable ) else ( echo   [X ] VC++ Redist 2015-2022 THIEU -^> tai https://aka.ms/vs/17/release/vc_redist.x64.exe ^(ncnn/native module can^) & set "FAIL=1" )
if exist "%SystemRoot%\System32\vulkan-1.dll" ( echo   [OK] Vulkan runtime ) else ( echo   [! ] vulkan-1.dll THIEU -^> cap nhat driver GPU ^(upscale can Vulkan^) )
if exist "vendor\upscale\engine\realesrgan-ncnn-vulkan.exe" ( echo   [OK] Engine upscale ) else ( echo   [! ] Engine upscale THIEU -^> se tu tai lan chay dau, hoac cai lai tu bo cai )

:ports
REM --- .env key ---
if exist ".env" (
  findstr /B /C:"GEMINI_API_KEY=" ".env" | findstr /R "GEMINI_API_KEY=..*" >nul 2>nul && ( echo   [OK] GEMINI_API_KEY    ^(.env^) ) || ( echo   [! ] GEMINI_API_KEY trong -^> mo .env dien key ^(can cho AI^) )
) else (
  echo   [X ] .env             -^> chay setup-dist.bat de tao tu mau & set "FAIL=1"
)

REM --- Cong + dich vu ---
call :chk_port 8000 "Sidecar"
call :chk_port 7778 "Server WS"

REM --- Premiere pref: MAU/TEN per-clip (UseProjectItemOrMasterClipProperiesForTrackItems) ---
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\sua-mau-premiere-pref.ps1" -CheckOnly 2>nul

echo.
if "%FAIL%"=="1" (
  echo ============================================================
  echo  KET QUA: CON THIEU ^(xem dong [X ] o tren^). Sua roi chay lai.
  echo ============================================================
) else (
  echo ============================================================
  echo  KET QUA: SAN SANG. Chay run-dist.bat roi nap panel.
  echo ============================================================
)
echo.
pause
goto :eof


:chk_cmd
REM  Khong dat %~3 (goi y, co the chua dau ngoac) trong khoi ( ): dau ) trong
REM  %~3 se dong khoi som lam 'set FAIL=1' chay vo dieu kien. Echo ngoai khoi.
where %~1 >nul 2>nul
if not errorlevel 1 ( echo   [OK] %~2 & exit /b 0 )
echo   [X ] %~2  -^> %~3
set "FAIL=1"
exit /b 0

:chk_port
REM  %1 = port ; %2 = ten. Dang LISTEN = dich vu dang chay (tot khi da run-dist).
powershell -NoProfile -Command "if(Get-NetTCPConnection -LocalPort %~1 -State Listen -ErrorAction SilentlyContinue){exit 0}else{exit 1}" >nul 2>nul
if errorlevel 1 ( echo   [..] %~2 ^(:%~1^) chua chay  ^(binh thuong neu chua bat run-dist.bat^) ) else ( echo   [OK] %~2 ^(:%~1^) dang chay )
exit /b 0
