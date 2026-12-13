@echo off
REM ============================================================
REM  DirectorAI - AP DUNG UPDATE (updater phia may nhan vien)
REM  Kiem tra ban moi -> tai -> verify sha -> ap dung -> build -> restart -> bao trang thai.
REM  Chay tay (double-click) HOAC do Panel goi khi bam "Cap nhat".
REM  DIRECTORAI_HOME = thu muc cai (mac dinh C:\DirectorAI).
REM  Bien test: DAI_TEST_NOBUILD=1 (bo build+restart) ; DAI_TEST_NORESTART=1 (bo restart).
REM ============================================================
setlocal enabledelayedexpansion
if not defined DIRECTORAI_HOME set "DIRECTORAI_HOME=C:\DirectorAI"
set "DHOME=%DIRECTORAI_HOME%"
set "STATE=%DHOME%\.dai-state.txt"
if not defined DAI_BASEURL set "DAI_BASEURL=https://lttstudios.com/directorai"
set "BASEURL=%DAI_BASEURL%"
set "WORK=%TEMP%\dai-update"
REM  S3: secret bao trang thai (chia se trong bo cai - chi chan spam tu ben ngoai).
set "DAI_STATUS_SECRET=af29da88fe8f3ed2a235999b"
REM  S1: KHOA CONG (base64) de verify chu ky manifest. Sinh boi tools\sinh-khoa-ky.ps1.
set "DAI_SIGN_PUB=PFJTQUtleVZhbHVlPjxNb2R1bHVzPnFob2h4aGlzV0tLZERSbVRWa3dLajg5WGVCNFhGMUFiamwxMUVVR2dyNUZrVzZqZzVDY2pzNnZDZHROTkFDNjZ3dy9TUjkrRkRneXVpMWd5VjdOZUpObFo4N1JGcG42a3hEZUZpUmhNRExoZkZwUmdldllxNGhTQmZxbWVDU2NDODd3NE9Fc2VmNmpYY3A5U3VCSVB3VlNzN3FFWGpSYzZIWmhPRlZKV3YwZWFTMmdVaXlZbkczam5JUXhXekRZdkRwK0NkWWZyY2NtUmpJRUhwQk92MlQrckJ2QUtrNmx0WmF6NFFmQi9YbFovejFJRWtXSktvWlpDNjhQMXU2ejgvM0d5aEdCODl4Si9jTlBvVlZ3Q1h1akNaclhKRnBXV1NCVVVZTFM1MUVjamV0RmQ2bG1UaS82YnNVb2l4WmxQYXVwTFZCQ3VpV2swNC9IN2s0L29QUT09PC9Nb2R1bHVzPjxFeHBvbmVudD5BUUFCPC9FeHBvbmVudD48L1JTQUtleVZhbHVlPg=="
title DirectorAI - Kiem tra cap nhat

echo ==================================================
echo   DirectorAI - Kiem tra cap nhat
echo   Thu muc cai: %DHOME%
echo ==================================================

REM --- GUARD: phai la ban da cai (co package.json) ---
if not exist "%DHOME%\package.json" (
  echo [x] Chua thay ban cai o "%DHOME%" ^(thieu package.json^).
  echo     Hay chay CAI-DAT.bat de cai truoc, roi moi cap nhat.
  goto :end_nolock
)

REM --- R2: KHOA chong chay trung (panel + double-click cung luc -^> dua ghi/build) ---
if not exist "%WORK%" mkdir "%WORK%"
set "LOCK=%WORK%\update.lock"
if exist "%LOCK%" (
  echo [x] Da co mot tien trinh cap nhat dang chay.
  echo     Neu chac chan KHONG con chay ^(vd lan truoc thoat dot ngot^), xoa file:
  echo       %LOCK%
  goto :end_nolock
)
> "%LOCK%" echo %DATE% %TIME% %COMPUTERNAME%

REM --- 2.1 Doc state local ---
set "LOCAL_BUILD=0"
set "LOCAL_NODE="
set "LOCAL_PY="
set "LOCAL_MODEL="
if exist "%STATE%" (
  for /f "usebackq eol=# tokens=1,2 delims==" %%A in ("%STATE%") do (
    if /I "%%A"=="build" set "LOCAL_BUILD=%%B"
    if /I "%%A"=="node_hash" set "LOCAL_NODE=%%B"
    if /I "%%A"=="py_hash" set "LOCAL_PY=%%B"
    if /I "%%A"=="model_version" set "LOCAL_MODEL=%%B"
  )
)

if not defined LOCAL_BUILD set "LOCAL_BUILD=0"
if "!LOCAL_BUILD!"=="" set "LOCAL_BUILD=0"

REM --- 2.2 Lay latest.json + parse (1 lan PowerShell) ---
if not exist "%WORK%" mkdir "%WORK%"
set "LJ=%WORK%\latest.json"
curl -sS -f "%BASEURL%/latest.json?t=%RANDOM%%RANDOM%" -o "%LJ%"
if errorlevel 1 (
  echo [x] Khong lay duoc latest.json ^(host offline / mat mang^). Chay ban local, khong cap nhat.
  goto :end
)
set "WEB_BUILD=" & set "WEB_VERSION=" & set "SRCFILE=" & set "SRCSHA=" & set "WEB_NODE=" & set "WEB_PY=" & set "WEB_MODEL=" & set "WEB_SIZE=" & set "WEB_SIG=" & set "WEB_MINBUILD="
for /f "usebackq tokens=1,* delims==" %%A in (`powershell -NoProfile -Command "$j=ConvertFrom-Json (Get-Content -LiteralPath '%LJ%' -Raw); 'build='+$j.build; 'version='+$j.version; 'srcfile='+$j.source.file; 'srcsha='+$j.source.sha256; 'size='+$j.source.size; 'nodeh='+$j.deps.node_hash; 'pyh='+$j.deps.py_hash; 'model='+$j.model_version; 'sig='+$j.signature; 'minb='+$j.min_build"`) do (
  if /I "%%A"=="build"   set "WEB_BUILD=%%B"
  if /I "%%A"=="version" set "WEB_VERSION=%%B"
  if /I "%%A"=="srcfile" set "SRCFILE=%%B"
  if /I "%%A"=="srcsha"  set "SRCSHA=%%B"
  if /I "%%A"=="size"    set "WEB_SIZE=%%B"
  if /I "%%A"=="nodeh"   set "WEB_NODE=%%B"
  if /I "%%A"=="pyh"     set "WEB_PY=%%B"
  if /I "%%A"=="model"   set "WEB_MODEL=%%B"
  if /I "%%A"=="sig"     set "WEB_SIG=%%B"
  if /I "%%A"=="minb"    set "WEB_MINBUILD=%%B"
)

if not defined WEB_BUILD ( echo [LOI] khong doc duoc build tu latest.json. & goto :end )
echo Local build: %LOCAL_BUILD%   ^|   Web build: %WEB_BUILD%
if %WEB_BUILD% LEQ %LOCAL_BUILD% ( echo ^>^> Da la ban moi nhat ^(build %LOCAL_BUILD%^). & goto :end )
echo ^>^> CO BAN MOI: build %LOCAL_BUILD% -^> %WEB_BUILD%  ^(%SRCFILE%^)

REM --- min_build: neu may QUA CU (LOCAL ^< min_build) thi overlay KHONG an toan ---
REM  (ban moi co breaking-change khong cap nhat chong len duoc) -^> yeu cau cai lai SACH.
if not defined WEB_MINBUILD set "WEB_MINBUILD=0"
if "%WEB_MINBUILD%"=="" set "WEB_MINBUILD=0"
if %LOCAL_BUILD% LSS %WEB_MINBUILD% (
  echo [x] Ban cai QUA CU ^(build %LOCAL_BUILD% ^< toi thieu %WEB_MINBUILD%^).
  echo     Ban moi co thay doi lon KHONG the cap nhat chong len.
  echo     Hay chay CAI-DAT.bat de CAI LAI SACH ^(giu .env/API key neu can^).
  goto :end
)

REM --- S1: VERIFY CHU KY manifest (chong gia latest.json/zip) TRUOC khi tai ---
if not defined WEB_SIG ( echo [LOI] Manifest KHONG co chu ky -^> TU CHOI ^(chi nhan ban da ky^). & goto :end )
set "DAI_VB=%WEB_BUILD%" & set "DAI_VF=%SRCFILE%" & set "DAI_VS=%SRCSHA%" & set "DAI_VZ=%WEB_SIZE%" & set "DAI_VSIG=%WEB_SIG%"
set "SIGOK="
for /f "usebackq delims=" %%V in (`powershell -NoProfile -Command "try{$p=$env:DAI_VB+[char]10+$env:DAI_VF+[char]10+$env:DAI_VS+[char]10+$env:DAI_VZ; $r=New-Object System.Security.Cryptography.RSACryptoServiceProvider; $r.FromXmlString([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DAI_SIGN_PUB))); if($r.VerifyData([Text.Encoding]::UTF8.GetBytes($p),'SHA256',[Convert]::FromBase64String($env:DAI_VSIG))){'OK'}else{'BAD'}}catch{'ERR'}"`) do set "SIGOK=%%V"
if not "%SIGOK%"=="OK" ( echo [LOI] CHU KY KHONG HOP LE ^(SIGOK=%SIGOK%^) -^> TU CHOI, khong tai/ap dung. & goto :end )
echo   ^>^> Chu ky HOP LE ^(RSA-SHA256^).

REM --- 2.3 Tai + verify sha256 ---
set "ZIP=%WORK%\%SRCFILE%"
echo [tai] %SRCFILE% ...
curl -sS -f "%BASEURL%/%SRCFILE%?t=%RANDOM%%RANDOM%" -o "%ZIP%"
if errorlevel 1 ( echo [LOI] tai %SRCFILE% that bai. & goto :end )
for /f "usebackq delims=" %%H in (`powershell -NoProfile -Command "(Get-FileHash -Algorithm SHA256 -LiteralPath '%ZIP%').Hash.ToLower()"`) do set "GOTSHA=%%H"
if /I not "%GOTSHA%"=="%SRCSHA%" ( echo [LOI] SHA256 KHONG KHOP -^> BO, khong ap dung. & del /q "%ZIP%" 2>nul & goto :end )
echo   ^>^> SHA256 KHOP - file toan ven.

REM --- 2.4 Giai nen + overlay len DIRECTORAI_HOME ---
echo [ap dung] Giai nen + cap nhat file vao %DHOME% ...
set "EXTRACT=%WORK%\extract"
if exist "%EXTRACT%" rmdir /s /q "%EXTRACT%"
mkdir "%EXTRACT%"
"%SystemRoot%\System32\tar.exe" -x -f "%ZIP%" -C "%EXTRACT%"
if not exist "%EXTRACT%\DirectorAI-Next" ( echo [LOI] zip sai cau truc. & goto :end )
REM --- SAFETY: sao luu .env (API key) truoc khi dong vao file -> khoi phuc o cuoi neu mat/rong.
set "ENVBAK=%WORK%\env-backup.txt"
if exist "%DHOME%\.env" ( copy /Y "%DHOME%\.env" "%ENVBAK%" >nul & echo   [safety] Da sao luu .env )
robocopy "%EXTRACT%\DirectorAI-Next" "%DHOME%" /E /NFL /NDL /NJH /NJS /NP /XF .env /XD node_modules .venv vendor >nul
if errorlevel 8 ( echo [LOI] cap nhat file that bai. & goto :end )
del /s /q "%DHOME%\packages\*.tsbuildinfo" >nul 2>nul
del /s /q "%DHOME%\apps\*.tsbuildinfo" >nul 2>nul

REM --- R1: PURGE file source cu da bi go khoi ban moi (dua .dai-files.txt). ---
REM  Danh sach CHI chua file tu source-zip -> node_modules/.venv/vendor/.env KHONG bao gio bi dung.
set "DAI_EXTRACT=%EXTRACT%\DirectorAI-Next"
set "DAI_DHOME=%DHOME%"
powershell -NoProfile -Command "$ex=$env:DAI_EXTRACT; $dh=$env:DAI_DHOME; $lf=Join-Path $dh '.dai-files.txt'; $base=(Resolve-Path -LiteralPath $ex).Path.TrimEnd('\')+'\'; $new=Get-ChildItem -LiteralPath $ex -Recurse -File | ForEach-Object { $_.FullName.Substring($base.Length).Replace('\','/') }; if(Test-Path -LiteralPath $lf){ $ns=@{}; $new | ForEach-Object { $ns[$_]=$true }; foreach($o in (Get-Content -LiteralPath $lf)){ if($o -and -not $ns.ContainsKey($o)){ $p=Join-Path $dh ($o -replace '/','\'); if(Test-Path -LiteralPath $p -PathType Leaf){ Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue } } } }; Set-Content -LiteralPath $lf -Value $new -Encoding UTF8" 2>nul
echo   ^>^> Da cap nhat source ^(giu nguyen .venv/node_modules/vendor/.env^).

if defined DAI_TEST_NOBUILD ( echo [TEST] Bo qua build + restart. & goto :stamp )

REM --- 2.5 Deps (neu doi) + Build ---
pushd "%DHOME%"
if not "!WEB_NODE!"=="!LOCAL_NODE!" ( echo [deps] Thu vien Node doi -^> pnpm install... & call pnpm install )
if not "!WEB_PY!"=="!LOCAL_PY!" ( echo [deps] Thu vien Python doi -^> chay setup-dist ^(idempotent^)... & call "%DHOME%\setup-dist.bat" )
REM --- SAFETY: khoi phuc .env neu update/setup lam MAT hoac lam RONG GEMINI_API_KEY ---
set "DAI_ENVBAK=%ENVBAK%"
if exist "%ENVBAK%" powershell -NoProfile -Command "$dh=$env:DAI_DHOME; $bak=$env:DAI_ENVBAK; $envf=Join-Path $dh '.env'; $bk=Get-Content -LiteralPath $bak -Raw; $bkey=([regex]::Match($bk,'(?m)^GEMINI_API_KEY=(.+)$')).Groups[1].Value.Trim(); if($bkey){ $cur=''; if(Test-Path -LiteralPath $envf){ $cur=([regex]::Match((Get-Content -LiteralPath $envf -Raw),'(?m)^GEMINI_API_KEY=(.*)$')).Groups[1].Value.Trim() }; if(-not (Test-Path -LiteralPath $envf) -or -not $cur){ Copy-Item -LiteralPath $bak -Destination $envf -Force; Write-Host '   [safety] .env bi mat/rong key -> DA KHOI PHUC tu backup (giu API key).' } }" 2>nul
REM --- Dong dau phien-ban.txt=WEB_BUILD TRUOC pnpm build: webpack DefinePlugin doc file
REM  nay de nhung __BUNDLE_BUILD__ vao bundle. phien-ban.txt BI LOAI khoi source-zip (PHAT-HANH
REM  /XF) nen overlay khong cap nhat -> phai ghi TAY o day, neu khong bundleBuild bi ket o
REM  build cu -> canh bao "BUNDLE CU" GIA. Ghi TRUOC build de bundle nhung dung so.
> "%DHOME%\phien-ban.txt" echo # DirectorAI - so build hien tai.
>> "%DHOME%\phien-ban.txt" echo build=%WEB_BUILD%
echo [build] pnpm build --force...
call pnpm build --force
if errorlevel 1 (
  popd
  echo [LOI] BUILD THAT BAI - GIU ban cu, KHONG doi phien ban. Sua roi chay lai.
  > "%WORK%\st_err.json" echo {"machine":"%COMPUTERNAME%","build":%LOCAL_BUILD%,"version":"loi-build","status":"error","gpu":"?","note":"build fail -> v%WEB_BUILD%"}
  curl -sS -X POST -H "Content-Type: application/json" -H "X-DAI-Secret: %DAI_STATUS_SECRET%" --data-binary "@%WORK%\st_err.json" "%BASEURL%/status.php" >nul 2>nul
  goto :end
)
popd

REM --- Auto-migration DB: bang MOI da tu tao (init_db/create_all luc sidecar khoi dong).
REM  Buoc nay CHI chay khi du an chuyen sang alembic (co alembic.ini) -> ap migration DOI
REM  schema bang cu (future-proof cho may nhay nhieu ban). Chua co alembic.ini -> bo qua.
if exist "%DHOME%\apps\context-engine\alembic.ini" (
  echo [migrate] alembic upgrade head...
  pushd "%DHOME%\apps\context-engine"
  call ".venv\Scripts\python.exe" -m alembic upgrade head
  if errorlevel 1 echo   [x] alembic upgrade loi - kiem tra migration.
  popd
)

:stamp
REM --- 2.6 Dong dau .dai-state + POST status ve dashboard ---
echo [state] Dong dau build=%WEB_BUILD% ...
> "%STATE%" echo # DirectorAI - trang thai may (AP-DUNG-UPDATE ghi). Dung sua tay.
>> "%STATE%" echo build=%WEB_BUILD%
>> "%STATE%" echo node_hash=%WEB_NODE%
>> "%STATE%" echo py_hash=%WEB_PY%
>> "%STATE%" echo model_version=%WEB_MODEL%
set "GPUTAG=?"
if exist "%DHOME%\.dai-gpu.txt" for /f "usebackq delims=" %%G in ("%DHOME%\.dai-gpu.txt") do set "GPUTAG=%%G"
> "%WORK%\st.json" echo {"machine":"%COMPUTERNAME%","build":%WEB_BUILD%,"version":"%WEB_VERSION%","status":"ok","gpu":"%GPUTAG%","note":"auto-update"}
curl -sS -X POST -H "Content-Type: application/json" -H "X-DAI-Secret: %DAI_STATUS_SECRET%" --data-binary "@%WORK%\st.json" "%BASEURL%/status.php" >nul 2>nul
echo   ^>^> Da bao trang thai ve dashboard.

if defined DAI_TEST_NOBUILD ( echo [TEST] Xong ^(khong restart^). & goto :end )
if defined DAI_TEST_NORESTART ( echo [TEST] Build xong, bo qua restart. & goto :end )

REM --- 2.7 Restart server + sidecar ---
echo [restart] Khoi dong lai dich vu...
powershell -NoProfile -ExecutionPolicy Bypass -File "%DHOME%\tools\stop-runtime-verified.ps1" -Root "%DHOME%"
if errorlevel 1 ( echo [LOI] Khong the dung sach runtime cu; TU CHOI khoi dong chong port. & goto :end )
if exist "%DHOME%\run-dist.bat" ( start "" "%DHOME%\run-dist.bat" )
powershell -NoProfile -ExecutionPolicy Bypass -File "%DHOME%\tools\verify-runtime-listeners.ps1" -Root "%DHOME%" -TimeoutSeconds 180
if errorlevel 1 ( echo [LOI] Runtime moi khong dat exactly-one-listener; kiem tra log, KHONG mo them. & goto :end )
echo.
echo  ================================================================
echo    CAP NHAT XONG - build %WEB_BUILD% ^(%WEB_VERSION%^).
echo    -^> NAP LAI panel trong Premiere ^(hoac mo lai Premiere^) de lay code moi.
echo  ================================================================

:end
if defined LOCK if exist "%LOCK%" del /q "%LOCK%" >nul 2>nul
:end_nolock
echo.
if not defined DAI_NOPAUSE pause
exit /b 0
