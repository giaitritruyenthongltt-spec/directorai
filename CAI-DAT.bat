@echo off
REM ============================================================
REM  DirectorAI - CAI DAT (installer). Double-click tren may moi.
REM
REM  KHAC BAN CU: KHONG cai vao thu muc nay nua. Thay vao do:
REM    - Copy source (loai node_modules/.venv/dist/.env) sang  C:\DirectorAI
REM    - Cai + build + venv + model NGAY TAI  C:\DirectorAI
REM  => Bo cai (thu muc nay) LUON SACH -> nen/phan phoi/update thoai mai.
REM
REM  Doi dich cai: dat bien DIRECTORAI_HOME truoc khi chay, vd:
REM    set "DIRECTORAI_HOME=%LOCALAPPDATA%\DirectorAI" & CAI-DAT.bat
REM  GPU 50-series (Blackwell):  CAI-DAT.bat cu128
REM ============================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "SRC=%~dp0"
title DirectorAI - Cai dat (installer)

if not defined DIRECTORAI_HOME set "DIRECTORAI_HOME=C:\DirectorAI"
set "DEST=%DIRECTORAI_HOME%"
set "BASEURL=https://lttstudios.com/directorai"
REM  S3: secret bao trang thai (khop status.php). Chia se trong bo cai.
set "DAI_STATUS_SECRET=af29da88fe8f3ed2a235999b"

echo.
echo  ================================================================
echo             DirectorAI - CAI DAT (bo cai  -^>  %DEST%)
echo  ================================================================
echo    Bo cai (day)  : %SRC%
echo    Cai dat vao   : %DEST%
echo    (Bo cai KHONG bi thay doi -^> giu sach de update/phan phoi sau)
echo  ================================================================
echo.
echo  CAN co san (cai tay): Premiere Pro 2026, NVIDIA driver, UXP Developer Tools.
echo  Node/Python/torch/model -^> script tu lo. Lan dau ~10-30 phut + vai GB.
echo.
pause

REM --- Chan cai de LEN chinh bo cai ---
if /I "%SRC:~0,-1%"=="%DEST%" (
  echo [LOI] Dich cai trung voi bo cai. Chon DIRECTORAI_HOME khac.
  pause & exit /b 1
)

REM --- Tao thu muc dich ---
if not exist "%DEST%\" (
  mkdir "%DEST%" 2>nul
  if not exist "%DEST%\" (
    echo [LOI] Khong tao duoc "%DEST%".
    echo       - Neu la o C:\ goc: chuot phai CAI-DAT.bat -^> "Run as administrator".
    echo       - Hoac dung noi khong can quyen admin:
    echo           set "DIRECTORAI_HOME=%LOCALAPPDATA%\DirectorAI"  ^&  CAI-DAT.bat
    pause & exit /b 1
  )
)

REM --- 1) Deploy: copy source -> dest, loai thu may-rieng / sinh-ra ---
echo.
echo [1/2] Copy bo cai -^> %DEST%
echo       (loai node_modules/.venv/dist/.env; giu vendor/model+ffmpeg de khoi tai lai)
echo       Co the mat 1-2 phut neu co model goi kem (~vai GB). Cho chut...
robocopy "%SRC:~0,-1%" "%DEST%" /E /NFL /NDL /NJH /NJS /NP /XD node_modules .venv dist .turbo .git __pycache__ .cache .secrets update-cat-track /XF .env *.tsbuildinfo *.log publish-config.txt ftp-config.txt
if errorlevel 8 (
  echo [LOI] Copy bo cai that bai - ma loi robocopy !errorlevel!.
  pause & exit /b 1
)
echo       Copy xong.

REM --- 2) Setup TAI DEST (setup-dist.bat tu tuong doi -> cai vao DEST) ---
echo.
echo [2/2] Chay setup tai %DEST% ...
call "%DEST%\setup-dist.bat" %*
if errorlevel 1 (
  echo.
  echo [x] Setup tai %DEST% chua xong. Doc dong [LOI] o tren, sua roi chay lai.
  pause & exit /b 1
)

REM --- Pha 4: ghi .dai-state (build da cai) de AP-DUNG-UPDATE biet phien ban ---
set "INST_BUILD=0"
if exist "%DEST%\phien-ban.txt" (
  for /f "usebackq eol=# tokens=1,2 delims==" %%A in ("%DEST%\phien-ban.txt") do (
    if /I "%%A"=="build" set "INST_BUILD=%%B"
  )
)
REM  R3: nap node_hash/py_hash tu latest.json NEU web build == build vua cai
REM      -> tranh lan update dau chay lai pnpm install + setup-dist thua.
set "SEED_NODE=" & set "SEED_PY=" & set "WEB_B=" & set "SRCFILE="
curl -sS -f "%BASEURL%/latest.json?t=%RANDOM%%RANDOM%" -o "%TEMP%\dai-inst-latest.json" 2>nul
if exist "%TEMP%\dai-inst-latest.json" (
  for /f "usebackq tokens=1,* delims==" %%A in (`powershell -NoProfile -Command "$j=ConvertFrom-Json (Get-Content -LiteralPath '%TEMP%\dai-inst-latest.json' -Raw); 'wb='+$j.build; 'nh='+$j.deps.node_hash; 'ph='+$j.deps.py_hash; 'sf='+$j.source.file"`) do (
    if /I "%%A"=="wb" set "WEB_B=%%B"
    if /I "%%A"=="nh" set "SEED_NODE=%%B"
    if /I "%%A"=="ph" set "SEED_PY=%%B"
    if /I "%%A"=="sf" set "SRCFILE=%%B"
  )
  del /q "%TEMP%\dai-inst-latest.json" 2>nul
)
if not "!WEB_B!"=="!INST_BUILD!" ( set "SEED_NODE=" & set "SEED_PY=" )
> "%DEST%\.dai-state.txt" echo # DirectorAI - trang thai may (build da cai). AP-DUNG-UPDATE cap nhat.
>> "%DEST%\.dai-state.txt" echo build=!INST_BUILD!
>> "%DEST%\.dai-state.txt" echo node_hash=!SEED_NODE!
>> "%DEST%\.dai-state.txt" echo py_hash=!SEED_PY!
>> "%DEST%\.dai-state.txt" echo model_version=m1
echo    [i] Da ghi .dai-state ^(build !INST_BUILD!^).

REM  Bo sung: seed .dai-files.txt = danh sach file trong source-zip (khop updater)
REM  -> PURGE chay ngay tu update DAU. Chi khi web build == build vua cai.
if "!WEB_B!"=="!INST_BUILD!" if defined SRCFILE (
  curl -sS -f "%BASEURL%/!SRCFILE!?t=%RANDOM%%RANDOM%" -o "%TEMP%\dai-seed.zip" 2>nul
  if exist "%TEMP%\dai-seed.zip" (
    powershell -NoProfile -Command "$e=(& $env:SystemRoot\System32\tar.exe -tf '%TEMP%\dai-seed.zip'); $e | Where-Object { $_ -notmatch '/$' -and $_ -match '^DirectorAI-Next/' } | ForEach-Object { $_ -replace '^DirectorAI-Next/','' } | Set-Content -LiteralPath '%DEST%\.dai-files.txt' -Encoding UTF8"
    del /q "%TEMP%\dai-seed.zip" 2>nul
    echo    [i] Da seed .dai-files.txt ^(purge san sang tu update dau^).
  )
)

REM --- Pha 7: bao dashboard "may vua cai" (best-effort - offline khong chan cai) ---
set "GPUTAG=?"
if exist "%DEST%\.dai-gpu.txt" for /f "usebackq delims=" %%G in ("%DEST%\.dai-gpu.txt") do set "GPUTAG=%%G"
> "%TEMP%\dai-install.json" echo {"machine":"%COMPUTERNAME%","build":!INST_BUILD!,"version":"installed","status":"ok","gpu":"!GPUTAG!","note":"cai dat moi"}
curl -sS -X POST -H "Content-Type: application/json" -H "X-DAI-Secret: %DAI_STATUS_SECRET%" --data-binary "@%TEMP%\dai-install.json" "%BASEURL%/status.php" >nul 2>nul
del /q "%TEMP%\dai-install.json" >nul 2>nul
echo    [i] Da bao dashboard ^(may vua cai^).

echo.
echo  ================================================================
echo    CAI DAT HOAN TAT!  Ban chay dat tai:  %DEST%
echo  ----------------------------------------------------------------
echo    1) Mo  %DEST%\.env   -^>  dien  GEMINI_API_KEY=...
echo    2) Premiere: Edit -^> Preferences -^> Plugins -^> tick
echo       "Enable developer mode" -^> khoi dong lai Premiere (1 lan/may).
echo    3) Chay  %DEST%\run-dist.bat
echo    4) Premiere: UXP Developer Tools -^> Add Plugin
echo       -^> %DEST%\apps\panel\dist\manifest.json  -^> Load
echo       -^> Window -^> UXP Plugins -^> DirectorAI
echo.
echo    * Bo cai o "%SRC%" van SACH - dung de update/phan phoi lan sau.
echo  ================================================================
pause
