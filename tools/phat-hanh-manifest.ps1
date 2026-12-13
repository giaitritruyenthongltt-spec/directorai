# phat-hanh-manifest.ps1 — tinh hash zip + deps, sinh latest.json
# Goi tu PHAT-HANH.bat. Khong tuong tac.
param(
  [Parameter(Mandatory=$true)][string]$Zip,
  [Parameter(Mandatory=$true)][int]$Build,
  [Parameter(Mandatory=$true)][string]$Version,
  [string]$Notes = "",
  [Parameter(Mandatory=$true)][string]$SrcRoot,
  [Parameter(Mandatory=$true)][string]$Out,
  [string]$ModelVersion = "m1",
  [int]$MinBuild = 0
)
$ErrorActionPreference = 'Stop'

function Get-CombinedHash([string[]]$paths) {
  # sha256 cua noi dung cac file (theo thu tu sap xep) -> phat hien doi deps
  $ms = New-Object System.IO.MemoryStream
  foreach ($p in ($paths | Sort-Object -Unique)) {
    if (Test-Path -LiteralPath $p) {
      $b = [System.IO.File]::ReadAllBytes($p)
      $ms.Write($b, 0, $b.Length)
    }
  }
  $ms.Position = 0
  $sha = [System.Security.Cryptography.SHA256]::Create()
  ($sha.ComputeHash($ms) | ForEach-Object { $_.ToString('x2') }) -join ''
}

# 1) Hash + size cua zip
$zipHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Zip).Hash.ToLower()
$zipSize = (Get-Item -LiteralPath $Zip).Length

# 2) node_hash: package.json (goc + apps/* + packages/*) + pnpm-lock.yaml
$nodeFiles = @()
$nodeFiles += (Join-Path $SrcRoot 'package.json')
$nodeFiles += (Join-Path $SrcRoot 'pnpm-lock.yaml')
foreach ($base in @('apps','packages')) {
  $dir = Join-Path $SrcRoot $base
  if (Test-Path -LiteralPath $dir) {
    Get-ChildItem -LiteralPath $dir -Directory -ErrorAction SilentlyContinue | ForEach-Object {
      $pj = Join-Path $_.FullName 'package.json'
      if (Test-Path -LiteralPath $pj) { $nodeFiles += $pj }
    }
  }
}
$nodeHash = (Get-CombinedHash $nodeFiles).Substring(0,16)

# 3) py_hash: pyproject.toml + uv.lock (context-engine)
$pyFiles = @(
  (Join-Path $SrcRoot 'apps\context-engine\pyproject.toml'),
  (Join-Path $SrcRoot 'apps\context-engine\uv.lock')
)
$pyHash = (Get-CombinedHash $pyFiles).Substring(0,16)

# 3b) KY SO (S1): ky "payload" = build\nfile\nsha256\nsize bang khoa RIENG (.secrets).
#     Updater dung PUBLIC key nhung trong AP-DUNG-UPDATE.bat de verify -> chong gia manifest.
$srcFile = [System.IO.Path]::GetFileName($Zip)
$payload = "$Build`n$srcFile`n$zipHash`n$zipSize"
$keyFile = Join-Path $SrcRoot '.secrets\sign-private.xml'
if (!(Test-Path -LiteralPath $keyFile)) {
  Write-Error "[KY SO] Thieu khoa rieng: $keyFile - KHONG the phat hanh ban da ky. (Sinh khoa 1 lan bang tools\sinh-khoa-ky.ps1)"
  exit 1
}
$signer = New-Object System.Security.Cryptography.RSACryptoServiceProvider
$signer.FromXmlString([System.IO.File]::ReadAllText($keyFile))
$signature = [Convert]::ToBase64String($signer.SignData([System.Text.Encoding]::UTF8.GetBytes($payload), 'SHA256'))

# 4) Sinh latest.json
$obj = [ordered]@{
  build        = $Build
  version      = $Version
  published_at = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
  notes        = $Notes
  source       = [ordered]@{
    file   = $srcFile
    sha256 = $zipHash
    size   = $zipSize
  }
  model_version = $ModelVersion
  deps          = [ordered]@{ node_hash = $nodeHash; py_hash = $pyHash }
  min_build     = $MinBuild
  sig_alg       = 'RSA-SHA256'
  signature     = $signature
}
$json = $obj | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText($Out, $json, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "  zip file   : $([System.IO.Path]::GetFileName($Zip))"
Write-Host "  zip sha256 : $zipHash"
Write-Host "  zip size   : $zipSize bytes"
Write-Host "  node_hash  : $nodeHash"
Write-Host "  py_hash    : $pyHash"
Write-Host "  signature  : RSA-SHA256, $($signature.Length) ky tu - DA KY"
Write-Host "  -> latest.json ghi tai: $Out"
exit 0
