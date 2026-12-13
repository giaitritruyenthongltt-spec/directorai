@echo off
REM ============================================================
REM  DirectorAI - PHAT HANH ban moi (chay tren ban DEV nay)
REM  Dong goi source SACH (chi code) -> source-vN.zip + latest.json
REM  (ban dang xay tung buoc; hien tai: BUOC 1.1 - version)
REM
REM  Dung:  PHAT-HANH.bat  ["version-label"]  ["ghi chu"]
REM         (khong truyen -> se hoi)
REM ============================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "SRC=%~dp0"
set "OUTDIR=D:\DirectorAI-dist"
set "VERFILE=%SRC%phien-ban.txt"

REM --- HARD GATE: chi phat hanh khi D source + D runtime + UXP D da audit PASS ---
powershell -NoProfile -ExecutionPolicy Bypass -File "%SRC%tools\verify-dev-audit-gate.ps1"
if errorlevel 1 (
  echo [LOI] CHAN PHAT HANH: DEV audit tren D chua PASS, da cu hoac sai Git HEAD.
  echo       Chay tools\invoke-dev-audit.ps1 sau khi audit Premiere/UXP tu source D.
  pause & exit /b 1
)

title DirectorAI - Phat hanh

REM --- Doc build hien tai tu phien-ban.txt (bo qua dong # comment) ---
set "BUILD=0"
if exist "%VERFILE%" (
  for /f "usebackq eol=# tokens=1,2 delims==" %%A in ("%VERFILE%") do (
    if /I "%%A"=="build" set "BUILD=%%B"
  )
)
set /a NEWBUILD=BUILD+1

REM --- Version label + ghi chu: tu tham so, khong co thi hoi ---
set "VLABEL=%~1"
set "VNOTES=%~2"
if "%VLABEL%"=="" set /p VLABEL="Nhap version label (vd v1-cattrack): "
if "%VNOTES%"=="" set /p VNOTES="Nhap ghi chu (changelog): "

echo.
echo  ================================================================
echo    SE PHAT HANH
echo  ----------------------------------------------------------------
echo    build    : %BUILD%  -^>  !NEWBUILD!
echo    version  : !VLABEL!
echo    notes    : !VNOTES!
echo    nguon    : %SRC%
echo    xuat ra  : %OUTDIR%
echo  ================================================================
echo.

set "STAGE=%OUTDIR%\_staging"
set "ZIP=%OUTDIR%\source-v!NEWBUILD!.zip"

REM --- 1.2 Copy source SACH -> staging (loai runtime + vendor/model) ---
echo [1/4] Copy source sach -^> staging (loai node_modules/.venv/dist/vendor/.env)...
if not exist "%OUTDIR%" mkdir "%OUTDIR%"
if exist "%STAGE%" rmdir /s /q "%STAGE%"
mkdir "%STAGE%"
robocopy "%SRC:~0,-1%" "%STAGE%\DirectorAI-Next" /E /NFL /NDL /NJH /NJS /NP /XD node_modules .venv dist .turbo .git __pycache__ .cache .secrets vendor update-cat-track .claude /XF .env *.tsbuildinfo *.log *.bak publish-config.txt ftp-config.txt phien-ban.txt .dai-state.txt .dai-gpu.txt .dai-files.txt >nul
if errorlevel 8 ( echo [LOI] robocopy that bai - ma !errorlevel!. & pause & exit /b 1 )
REM Package phai mang build MOI de updater build panel/server dung version.
> "%STAGE%\DirectorAI-Next\phien-ban.txt" echo # DirectorAI - build dong goi boi PHAT-HANH.bat.
>> "%STAGE%\DirectorAI-Next\phien-ban.txt" echo build=!NEWBUILD!

REM --- 1.2b Nen zip ---
echo [2/4] Nen -^> source-v!NEWBUILD!.zip...
if exist "!ZIP!" del /q "!ZIP!"
REM Ep dung bsdtar cua Windows (System32) + ten tuong doi -> tranh GNU tar hieu "D:" la remote host
pushd "%OUTDIR%"
"%SystemRoot%\System32\tar.exe" -a -c -f "source-v!NEWBUILD!.zip" -C "%STAGE%" "DirectorAI-Next"
popd
if not exist "!ZIP!" ( echo [LOI] tao zip that bai. & pause & exit /b 1 )

REM --- 1.3 + 1.4 Hash + latest.json (giao cho PowerShell) ---
echo [3/4] Tinh hash + sinh latest.json...
REM  min_build: mac dinh 0 (moi may cu deu update thang). Khi phat hanh BREAKING-CHANGE
REM  (khong the overlay, phai cai lai sach) -> dat:  set "DAI_MIN_BUILD=<build>"  truoc khi chay.
if not defined DAI_MIN_BUILD set "DAI_MIN_BUILD=0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%SRC%tools\phat-hanh-manifest.ps1" -Zip "!ZIP!" -Build !NEWBUILD! -Version "!VLABEL!" -Notes "!VNOTES!" -SrcRoot "%SRC:~0,-1%" -Out "%OUTDIR%\latest.json" -MinBuild !DAI_MIN_BUILD!
if errorlevel 1 ( echo [LOI] sinh manifest that bai. & pause & exit /b 1 )
powershell -NoProfile -ExecutionPolicy Bypass -File "%SRC%tools\verify-release-artifact.ps1" -Zip "!ZIP!" -Manifest "%OUTDIR%\latest.json" -ExpectedBuild !NEWBUILD!
if errorlevel 1 ( echo [LOI] release artifact khong dat acceptance. & pause & exit /b 1 )
REM Luu archive de rollback (RONG-VE.bat doc lai manifest tung build)
copy /y "%OUTDIR%\latest.json" "%OUTDIR%\latest-v!NEWBUILD!.json" >nul

REM --- LOCAL CANARY: tao/ky/verify artifact nhung KHONG stamp source va KHONG upload. ---
REM Sau canary PASS moi chay luong publish binh thuong de promote co kiem soat.
if defined DAI_LOCAL_CANARY goto :local_canary_done

REM --- 1.5 Dong dau build moi (CHI sau khi thanh cong -> ban cu van con de rollback) ---
echo [4/4] Dong dau build=!NEWBUILD! vao phien-ban.txt...
> "%VERFILE%" echo # DirectorAI - so build hien tai. PHAT-HANH.bat TU TANG khi phat hanh thanh cong.
>> "%VERFILE%" echo build=!NEWBUILD!

REM --- Pha 1b: upload len host qua HTTP (publish.php) neu co publish-config.txt ---
set "PUBCFG=%SRC%publish-config.txt"
if not exist "%PUBCFG%" (
  echo.
  echo  [PUB] Chua co publish-config.txt -^> BO QUA upload tu dong.
  echo        Upload tay 2 file, hoac tao publish-config.txt de tu upload.
  goto :done
)
set "PUBLISH_URL=" & set "PUBLISH_SECRET="
for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%PUBCFG%") do (
  if /I "%%A"=="PUBLISH_URL"    set "PUBLISH_URL=%%B"
  if /I "%%A"=="PUBLISH_SECRET" set "PUBLISH_SECRET=%%B"
)
if "!PUBLISH_URL!"=="" ( echo [PUB] thieu PUBLISH_URL trong publish-config.txt - bo qua. & goto :done )
set "B64Z=%OUTDIR%\_up_zip.b64"
set "B64J=%OUTDIR%\_up_json.b64"
echo.
echo [PUB] Ma hoa base64 (de qua WAF chan nhi phan)...
powershell -NoProfile -Command "[IO.File]::WriteAllText('!B64Z!', [Convert]::ToBase64String([IO.File]::ReadAllBytes('!ZIP!')))"
powershell -NoProfile -Command "[IO.File]::WriteAllText('!B64J!', [Convert]::ToBase64String([IO.File]::ReadAllBytes('%OUTDIR%\latest.json')))"
echo [PUB] Upload source-v!NEWBUILD!.zip -^> host ...
curl -sS --fail-with-body -X POST --data-binary "@!B64Z!" -H "X-DAI-Secret: !PUBLISH_SECRET!" -H "X-DAI-File: source-v!NEWBUILD!.zip" -H "X-DAI-Encoding: base64" "!PUBLISH_URL!"
echo.
if errorlevel 1 ( del /q "!B64Z!" "!B64J!" 2>nul & echo [LOI] upload zip that bai ^(xem loi tren^). & pause & exit /b 1 )
echo [PUB] Upload latest.json -^> host ...
curl -sS --fail-with-body -X POST --data-binary "@!B64J!" -H "X-DAI-Secret: !PUBLISH_SECRET!" -H "X-DAI-File: latest.json" -H "X-DAI-Encoding: base64" "!PUBLISH_URL!"
echo.
if errorlevel 1 ( del /q "!B64Z!" "!B64J!" 2>nul & echo [LOI] upload latest.json that bai ^(xem loi tren^). & pause & exit /b 1 )
del /q "!B64Z!" "!B64J!" 2>nul
echo [PUB] Upload xong. Kiem tra: https://lttstudios.com/directorai/latest.json

REM --- Verify-after-publish: tai lai latest.json tu HOST + verify chu ky ngay (bat loi phat hanh) ---
set "LATESTURL=!PUBLISH_URL:publish.php=latest.json!"
set "VPUB=%SRC%.secrets\sign-public.b64"
if not exist "%VPUB%" ( echo [PUB] ^(bo qua verify: thieu %VPUB%^) & goto :done )
set "VJ=%OUTDIR%\_verify_latest.json"
curl -sS -f "!LATESTURL!?t=%RANDOM%%RANDOM%" -o "%VJ%"
if errorlevel 1 ( echo [LOI] Khong tai lai duoc latest.json de verify. & pause & exit /b 1 )
set "PUBVOK="
for /f "usebackq delims=" %%V in (`powershell -NoProfile -Command "try{$j=ConvertFrom-Json (Get-Content -LiteralPath '%VJ%' -Raw); if([int]$j.build -ne !NEWBUILD!){'BUILDMISMATCH';exit}; $p=[string]$j.build+[char]10+$j.source.file+[char]10+$j.source.sha256+[char]10+[string]$j.source.size; $r=New-Object System.Security.Cryptography.RSACryptoServiceProvider; $r.FromXmlString([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((Get-Content -LiteralPath '%VPUB%' -Raw)))); if($r.VerifyData([Text.Encoding]::UTF8.GetBytes($p),'SHA256',[Convert]::FromBase64String($j.signature))){'OK'}else{'BADSIG'}}catch{'ERR'}"`) do set "PUBVOK=%%V"
del /q "%VJ%" 2>nul
if not "!PUBVOK!"=="OK" ( echo [LOI] VERIFY SAU PHAT HANH THAT BAI ^(!PUBVOK!^) - host co the luu sai/chua cap nhat. Kiem tra ngay. & pause & exit /b 1 )
echo [PUB] Verify sau phat hanh: OK ^(build !NEWBUILD!, chu ky hop le tren host^).

:done
echo.
echo  ================================================================
echo    PHAT HANH build !NEWBUILD! (!VLABEL!) - XONG.
echo      - !ZIP!
echo      - %OUTDIR%\latest.json
echo  ================================================================
exit /b 0

:local_canary_done
echo.
echo  ================================================================
echo    LOCAL CANARY artifact build !NEWBUILD! (!VLABEL!) - SAN SANG.
echo      - !ZIP!
echo      - %OUTDIR%\latest.json
echo      - KHONG upload; KHONG thay doi phien-ban.txt tai source D.
echo  ================================================================
exit /b 0
