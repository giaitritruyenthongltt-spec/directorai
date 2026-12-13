# sinh-khoa-ky.ps1 - Sinh cap khoa RSA de KY SO ban phat hanh (S1). CHAY 1 LAN.
# ----------------------------------------------------------------------------
#  - Khoa RIENG  -> .secrets\sign-private.xml  (CHI may admin; KHONG BAO GIO phan phoi;
#                   lam-sach-bo-cai.bat + PHAT-HANH da loai .secrets khoi bo cai/source).
#  - Khoa CONG   -> .secrets\sign-public.b64   (base64) -> DAN vao AP-DUNG-UPDATE.bat
#                   (bien DAI_SIGN_PUB) de updater verify chu ky.
#  CANH BAO: chay lai se GHI DE khoa cu -> cac ban da ky truoc do se KHONG verify duoc.
#            Chi chay lai khi co chu dich xoay khoa (roi phai phat hanh lai + cap nhat pubkey).
param([switch]$Force)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot            # thu muc goc du an
$secDir = Join-Path $root '.secrets'
if (!(Test-Path $secDir)) { New-Item -ItemType Directory -Force -Path $secDir | Out-Null }
$privPath = Join-Path $secDir 'sign-private.xml'
if ((Test-Path $privPath) -and -not $Force) {
  Write-Host "[!] Da co khoa: $privPath  - dung -Force de GHI DE (se lam hong cac ban da ky)."
  exit 1
}
$rsa = New-Object System.Security.Cryptography.RSACryptoServiceProvider(2048)
$enc = New-Object System.Text.UTF8Encoding($false)
$pub = $rsa.ToXmlString($false)
$pubB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($pub))
[System.IO.File]::WriteAllText($privPath, $rsa.ToXmlString($true), $enc)
[System.IO.File]::WriteAllText((Join-Path $secDir 'sign-public.xml'), $pub, $enc)
[System.IO.File]::WriteAllText((Join-Path $secDir 'sign-public.b64'), $pubB64, $enc)
Write-Host "  Khoa RIENG -> $privPath"
Write-Host "  Khoa CONG (base64) -> $secDir\sign-public.b64"
Write-Host ""
Write-Host '  DAN chuoi base64 duoi day vao bien DAI_SIGN_PUB trong AP-DUNG-UPDATE.bat:'
Write-Host $pubB64
