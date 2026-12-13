<#
  fetch-ffmpeg.ps1 — Tải ffmpeg static (Windows x64) về một thư mục đích.
  Dùng bởi:
    - package-dist.ps1  : nhúng ffmpeg vào bộ phân phối (vendor\ffmpeg).
    - setup-dist.bat    : tự vá nếu vendor\ffmpeg trống trên máy mới.

  Idempotent: nếu đã có ffmpeg.exe + ffprobe.exe ở đích thì bỏ qua (trừ -Force).

  Cách dùng:
    pwsh -File tools\fetch-ffmpeg.ps1 -Dest "vendor\ffmpeg"
    pwsh -File tools\fetch-ffmpeg.ps1 -Dest "D:\DirectorAI-Setup\vendor\ffmpeg" -Force
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [string] $Dest,
  [switch] $Force
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ffmpeg  = Join-Path $Dest 'ffmpeg.exe'
$ffprobe = Join-Path $Dest 'ffprobe.exe'

if ((Test-Path $ffmpeg) -and (Test-Path $ffprobe) -and -not $Force) {
  Write-Host "[ffmpeg] Da co san tai $Dest -> bo qua." -ForegroundColor Green
  exit 0
}

New-Item -ItemType Directory -Force -Path $Dest | Out-Null

# Bản static GPL của BtbN — URL "latest" ổn định, không đổi theo phiên bản.
$url = 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip'
$tmp = Join-Path $env:TEMP ("ffmpeg_dl_" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$zip = Join-Path $tmp 'ffmpeg.zip'

try {
  Write-Host "[ffmpeg] Dang tai (~80MB) tu BtbN..." -ForegroundColor Cyan
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
  Write-Host "[ffmpeg] Dang giai nen..." -ForegroundColor Cyan
  Expand-Archive -Path $zip -DestinationPath $tmp -Force

  $bin = Get-ChildItem -Path $tmp -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
  if (-not $bin) { throw "Khong tim thay ffmpeg.exe trong goi tai ve." }
  $srcDir = $bin.DirectoryName

  Copy-Item (Join-Path $srcDir 'ffmpeg.exe')  $ffmpeg  -Force
  Copy-Item (Join-Path $srcDir 'ffprobe.exe') $ffprobe -Force

  Write-Host "[ffmpeg] OK -> $Dest" -ForegroundColor Green
}
finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
