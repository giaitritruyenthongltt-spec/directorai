<#
  fix-localhost-proxy.ps1 - Bao dam localhost KHONG bi day qua proxy he thong.

  Vi sao can: mot so may bat proxy he thong (vd. tien trinh node an tren
  127.0.0.1:xxxx) voi danh sach bypass RONG -> ca traffic localhost cung bi
  day qua proxy do -> panel DirectorAI (nen UXP/Chromium) KHONG noi duoc
  ws://127.0.0.1:7778 (bao "Mat ket noi"), trong khi node/CLI van noi duoc vi
  chung tu bo qua proxy cho localhost.

  Script chi can thiep khi CO proxy bat VA localhost chua duoc bypass. Them
  localhost vao bypass la cau hinh DUNG o moi may nen an toan chay o dau cung
  (may khong co proxy -> khong lam gi).
#>
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$s = Get-ItemProperty $key -ErrorAction SilentlyContinue

if ($s -and $s.ProxyEnable -eq 1 -and ($s.ProxyOverride -notmatch '127\.0\.0\.1')) {
  $new = (($s.ProxyOverride + ';localhost;127.0.0.1;<-loopback>;<local>')).Trim(';')
  Set-ItemProperty $key -Name ProxyOverride -Value $new
  # Bao cho cac app (Chromium/UXP) doc lai cau hinh proxy ngay.
  Add-Type 'using System;using System.Runtime.InteropServices;public class W{[DllImport("wininet.dll")]public static extern bool InternetSetOption(IntPtr a,int b,IntPtr c,int d);}'
  [W]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null
  [W]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null
  Write-Host "[proxy] Da them localhost vao bypass -> panel noi duoc ws://127.0.0.1:7778." -ForegroundColor Green
  Write-Host "[proxy] Neu panel dang mo va van do, bam 'Ket noi lai' (hoac reload panel)." -ForegroundColor Yellow
} else {
  Write-Host "[proxy] OK - localhost khong bi proxy chan (khong can chinh)." -ForegroundColor Green
}
