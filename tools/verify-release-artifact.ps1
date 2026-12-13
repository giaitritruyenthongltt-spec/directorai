[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Zip,
  [Parameter(Mandatory = $true)][string]$Manifest,
  [Parameter(Mandatory = $true)][int]$ExpectedBuild
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

if (-not (Test-Path -LiteralPath $Zip -PathType Leaf)) { throw "Missing release zip: $Zip" }
if (-not (Test-Path -LiteralPath $Manifest -PathType Leaf)) { throw "Missing manifest: $Manifest" }

$manifestValue = Get-Content -Raw -Encoding UTF8 -LiteralPath $Manifest | ConvertFrom-Json
$zipItem = Get-Item -LiteralPath $Zip
$zipHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Zip).Hash.ToLowerInvariant()

if ([int]$manifestValue.build -ne $ExpectedBuild) { throw 'Manifest build does not match expected build.' }
if ([string]$manifestValue.source.file -ne $zipItem.Name) { throw 'Manifest source file does not match zip.' }
if ([string]$manifestValue.source.sha256 -ne $zipHash) { throw 'Manifest SHA-256 does not match zip.' }
if ([int64]$manifestValue.source.size -ne $zipItem.Length) { throw 'Manifest size does not match zip.' }
if ([string]::IsNullOrWhiteSpace([string]$manifestValue.signature)) { throw 'Manifest signature is missing.' }

$archive = [System.IO.Compression.ZipFile]::OpenRead($zipItem.FullName)
try {
  $names = @($archive.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
  $forbidden = @($names | Where-Object {
    $_ -match '(^|/)(\.env|publish-config\.txt|ftp-config\.txt)$' -or
    $_ -match '(^|/)(\.secrets|\.git|node_modules)(/|$)'
  })
  if ($forbidden.Count -gt 0) { throw 'Release zip contains forbidden secret/runtime paths.' }

  $versionEntry = $archive.Entries |
    Where-Object { $_.FullName.Replace('\', '/') -eq 'DirectorAI-Next/phien-ban.txt' } |
    Select-Object -First 1
  if (-not $versionEntry) { throw 'Release zip is missing phien-ban.txt.' }
  $stream = $versionEntry.Open()
  $reader = [System.IO.StreamReader]::new($stream)
  try { $versionText = $reader.ReadToEnd() } finally { $reader.Dispose(); $stream.Dispose() }
  if ($versionText -notmatch "(?m)^build=$ExpectedBuild\s*$") {
    throw 'Release zip build stamp does not match expected build.'
  }
} finally {
  $archive.Dispose()
}

[ordered]@{
  pass = $true
  build = $ExpectedBuild
  file = $zipItem.Name
  bytes = $zipItem.Length
  sha256 = $zipHash
  forbiddenPathCount = 0
  buildStampPresent = $true
} | ConvertTo-Json
