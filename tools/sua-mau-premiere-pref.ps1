# ============================================================
#  DirectorAI - Sua preference Premiere de MAU/TEN per-clip hoat dong.
#  Setting MZ.Prefs.UseProjectItemOrMasterClipProperiesForTrackItems=true
#  ep timeline clip hien ten+mau cua Project Item DUNG CHUNG -> moi manh SED
#  (cung 1 file nguon) bi ve cung 1 mau. Doi thanh false -> moi clip label cuc bo.
#  CHAY KHI PREMIERE DA DONG (Premiere ghi de prefs luc thoat). ASCII-only.
# ============================================================
param([switch]$CheckOnly)  # -CheckOnly: chi BAO trang thai, khong sua (doctor.bat dung).
$ErrorActionPreference = 'Stop'
$KEY = 'MZ.Prefs.UseProjectItemOrMasterClipProperiesForTrackItems'

# 1) Premiere phai DONG (khong thi doi cung bi ghi de luc thoat). Bo qua neu CheckOnly.
$pp = Get-Process 'Adobe Premiere Pro' -ErrorAction SilentlyContinue
if ($pp -and -not $CheckOnly) {
  Write-Host '[!] Premiere DANG MO. Hay LUU project + DONG Premiere roi chay lai script nay.' -ForegroundColor Yellow
  exit 2
}

# 2) Tim moi file 'Adobe Premiere Pro Prefs' (Documents co the redirect OneDrive).
$docRoots = @(
  [Environment]::GetFolderPath('MyDocuments'),
  (Join-Path $env:USERPROFILE 'Documents'),
  (Join-Path $env:OneDrive 'Documents'),
  (Join-Path $env:OneDriveConsumer 'Documents')
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique

$prefFiles = @()
foreach ($d in $docRoots) {
  $base = Join-Path $d 'Adobe\Premiere Pro'
  if (Test-Path $base) {
    $prefFiles += Get-ChildItem $base -Recurse -Filter 'Adobe Premiere Pro Prefs' -File -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty FullName
  }
}
$prefFiles = $prefFiles | Select-Object -Unique
if (-not $prefFiles) { Write-Host '[!] Khong tim thay file prefs Premiere nao.' -ForegroundColor Yellow; exit 1 }

# 3) Voi moi file: neu key=true -> doi false; giu nguyen encoding (doc/ghi raw UTF8).
$changed = 0; $already = 0; $absent = 0
foreach ($f in $prefFiles) {
  try {
    $txt = [System.IO.File]::ReadAllText($f)
    if ($txt -match "<$KEY>true</$KEY>") {
      if ($CheckOnly) {
        Write-Host ("[! ] Premiere pref MAU CHUNG (true) -> DONG Premiere, chay SUA-MAU-PREMIERE.bat") -ForegroundColor Yellow
        $changed++
      } else {
        $new = $txt -replace "<$KEY>true</$KEY>", "<$KEY>false</$KEY>"
        # ghi lai UTF8 khong BOM (dung Premiere)
        [System.IO.File]::WriteAllText($f, $new, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host ("[OK] Da doi -> false: " + $f) -ForegroundColor Green
        $changed++
      }
    } elseif ($txt -match "<$KEY>false</$KEY>") {
      Write-Host ("[=]  Da la false san: " + $f)
      $already++
    } else {
      # Key vang = Premiere dung default. Da du dieu kien tren dev (mac dinh dung).
      Write-Host ("[?]  Khong thay key (dung mac dinh, thuong OK): " + $f) -ForegroundColor DarkYellow
      $absent++
    }
  } catch {
    Write-Host ("[LOI] " + $f + " : " + $_.Exception.Message) -ForegroundColor Red
  }
}

if ($CheckOnly) {
  if ($changed -eq 0) { Write-Host ("  [OK] Premiere pref mau per-clip (khong co pref=true)") -ForegroundColor Green }
  exit 0
}
Write-Host ''
Write-Host ("Tong ket: doi=$changed  da-false=$already  khong-co-key=$absent") -ForegroundColor Cyan
if ($changed -gt 0) {
  Write-Host '=> DA SUA. Mo lai Premiere, chay lai "Do mau + ghi ten" -> moi manh 1 mau.' -ForegroundColor Green
} elseif ($already -gt 0 -and $changed -eq 0) {
  Write-Host '=> Prefs da dung (false). Neu van loi mau: kiem bundleBuild + restart Premiere.' -ForegroundColor Green
}
exit 0
