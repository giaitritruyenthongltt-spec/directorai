<#
  fetch-face-model.ps1 — Tai model YuNet (do mat, cho Beauty Box lam min da) vao
  apps\context-engine\src\directorai_context\models\ neu chua co.
  Model ~232KB tu OpenCV Zoo. Idempotent: co roi thi bo qua.
  Model bi .gitignore -> dat rieng bang script nay (package-dist da kem san neu nguon co).
  Windows PowerShell 5.1 OK.
#>
[CmdletBinding()]
param([string] $Root)

$ErrorActionPreference = 'Stop'

# Suy ra thu muc goc bundle mot cach chac chan (tranh loi 'Split-Path -Parent ""'
# khi $PSScriptRoot rong o mot so cach goi PowerShell). Uu tien: tham so -Root ->
# $PSScriptRoot (thu muc tools) -> duong dan script that -> thu muc hien tai.
if (-not $Root) {
  $scriptDir = $PSScriptRoot
  if (-not $scriptDir -and $MyInvocation.MyCommand.Path) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  }
  if ($scriptDir) { $Root = Split-Path -Parent $scriptDir } else { $Root = (Get-Location).Path }
}

$dir = Join-Path $Root 'apps\context-engine\src\directorai_context\models'
$dst = Join-Path $dir 'face_detection_yunet_2023mar.onnx'
$url = 'https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx'

if ((Test-Path $dst) -and ((Get-Item $dst).Length -gt 100000)) {
  Write-Host "      [OK] model YuNet (do mat) da co."
  exit 0
}

New-Item -ItemType Directory -Force -Path $dir | Out-Null
Write-Host "      [..] Tai model YuNet (do mat cho Beauty Box)..."
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri $url -OutFile $dst -UseBasicParsing
  if ((Get-Item $dst).Length -lt 100000) { throw "file tai ve qua nho" }
  $kb = [math]::Round((Get-Item $dst).Length / 1KB)
  Write-Host "      [OK] model YuNet da tai ($kb KB)."
  exit 0
} catch {
  Write-Host "      [x] Tai model YuNet loi: $_"
  Write-Host "          (Lam min da se khong chay; cac tinh nang khac van OK. Chay lai khi co mang.)"
  exit 1
}
