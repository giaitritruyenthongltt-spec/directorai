@echo off
REM ============================================================
REM  DirectorAI - SUA MAU PREMIERE (per-clip mau/ten)
REM  Fix loi "do mau + ghi ten bao xong nhung timeline cung 1 mau"
REM  do preference Premiere UseProjectItemOrMasterClipProperiesForTrackItems=true.
REM  >>> DONG PREMIERE truoc khi chay <<<  roi mo lai Premiere.
REM ============================================================
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\sua-mau-premiere-pref.ps1"
echo.
pause
