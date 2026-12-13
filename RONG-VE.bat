@echo off
REM ============================================================
REM  DirectorAI - RONG VE (ROLLBACK) — dua may ve ban cu.
REM  Co che: may chi TIEN toi build cao hon -> rollback = phat hanh
REM  NOI DUNG cu duoi 1 build MOI (cao hon). May se "tien ve noi dung cu".
REM  Yeu cau: source-vTARGET.zip con tren host (PHAT-HANH giu cac ban cu).
REM ============================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "SRC=%~dp0"
set "OUTDIR=D:\DirectorAI-dist"
set "VERFILE=%SRC%phien-ban.txt"
set "PUBCFG=%SRC%publish-config.txt"
title DirectorAI - Rollback

echo ================================================================
echo   DirectorAI - ROLLBACK (dua may ve ban cu)
echo ================================================================
echo  Cac ban da phat hanh (archive trong %OUTDIR%):
for %%F in ("%OUTDIR%\latest-v*.json") do echo     %%~nF
echo.
set /p TARGET="Nhap SO build muon quay ve (vd 2): "
set "ARCH=%OUTDIR%\latest-v%TARGET%.json"
if not exist "%ARCH%" ( echo [LOI] Khong co archive "%ARCH%". & pause & exit /b 1 )

REM build moi = current + 1
set "BUILD=0"
if exist "%VERFILE%" for /f "usebackq eol=# tokens=1,2 delims==" %%A in ("%VERFILE%") do if /I "%%A"=="build" set "BUILD=%%B"
set /a NEWBUILD=BUILD+1
echo.
echo  Se phat hanh build MOI %NEWBUILD% mang NOI DUNG cua build %TARGET%.
echo  (source zip build %TARGET% phai con tren host)
set /p OK="Go 'y' de xac nhan rollback: "
if /I not "!OK!"=="y" ( echo Da huy. & pause & exit /b 0 )

REM --- Sinh latest.json rollback = archive vTARGET nhung build = NEWBUILD, KY LAI (build nam trong payload) ---
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $a=ConvertFrom-Json (Get-Content -LiteralPath '%ARCH%' -Raw); $a.build=%NEWBUILD%; $a.version='rollback-to-v%TARGET%'; $a.notes=('Rollback ve build %TARGET% (' + $a.source.file + ')'); $a.published_at=(Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz'); $kf='%SRC%.secrets\sign-private.xml'; if(!(Test-Path -LiteralPath $kf)){ Write-Error 'thieu khoa rieng .secrets\sign-private.xml - khong the ky rollback'; exit 1 }; $pl=[string]$a.build+[char]10+$a.source.file+[char]10+$a.source.sha256+[char]10+[string]$a.source.size; $r=New-Object System.Security.Cryptography.RSACryptoServiceProvider; $r.FromXmlString([IO.File]::ReadAllText($kf)); $sig=[Convert]::ToBase64String($r.SignData([Text.Encoding]::UTF8.GetBytes($pl),'SHA256')); $a | Add-Member -NotePropertyName sig_alg -NotePropertyValue 'RSA-SHA256' -Force; $a | Add-Member -NotePropertyName signature -NotePropertyValue $sig -Force; [IO.File]::WriteAllText('%OUTDIR%\latest.json', ($a | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))"
if errorlevel 1 ( echo [LOI] sinh latest.json rollback that bai. & pause & exit /b 1 )
echo  Da sinh latest.json: build %NEWBUILD% -^> noi dung build %TARGET%.

REM --- Upload latest.json len host (source zip cu da co san) ---
if not exist "%PUBCFG%" (
  echo  [x] Chua co publish-config.txt -^> hay upload tay: %OUTDIR%\latest.json
  goto :stamp
)
set "PUBLISH_URL=" & set "PUBLISH_SECRET="
for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%PUBCFG%") do (
  if /I "%%A"=="PUBLISH_URL"    set "PUBLISH_URL=%%B"
  if /I "%%A"=="PUBLISH_SECRET" set "PUBLISH_SECRET=%%B"
)
set "B64J=%OUTDIR%\_rv_json.b64"
powershell -NoProfile -Command "[IO.File]::WriteAllText('!B64J!', [Convert]::ToBase64String([IO.File]::ReadAllBytes('%OUTDIR%\latest.json')))"
curl -sS --fail-with-body -X POST --data-binary "@!B64J!" -H "X-DAI-Secret: !PUBLISH_SECRET!" -H "X-DAI-File: latest.json" -H "X-DAI-Encoding: base64" "!PUBLISH_URL!"
echo.
del /q "!B64J!" 2>nul
if errorlevel 1 ( echo [LOI] upload latest.json that bai. & pause & exit /b 1 )
echo  Da upload latest.json rollback len host.

:stamp
> "%VERFILE%" echo # DirectorAI - so build hien tai. PHAT-HANH.bat TU TANG khi phat hanh thanh cong.
>> "%VERFILE%" echo build=%NEWBUILD%
echo.
echo ================================================================
echo   ROLLBACK XONG - build %NEWBUILD% mang noi dung build %TARGET%.
echo   May nhan vien lan check tiep se tu ha ve noi dung do.
echo ================================================================
pause
