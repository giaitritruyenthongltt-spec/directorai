<#
  fetch-panns.ps1 - Tai du lieu cho panns_inference ve ~/panns_data.

  Vi sao can: panns_inference tu tai du lieu bang lenh `wget` (xem config.py /
  inference.py cua goi). Windows KHONG co `wget` -> tai that bai, `import
  panns_inference` loi FileNotFoundError. Script nay tai san bang PowerShell.

  Tai:
    - class_labels_indices.csv        : BAT BUOC (config.py mo luc import goi).
    - Cnn14_mAP=0.431.pth (~327MB)    : cho AudioTagging() (best-effort).

  Idempotent: co san (checkpoint >= 300MB) thi bo qua. Tai vao .tmp roi doi ten
  (atomic) de khong de lai file tai do dang lam panns hieu nham la "da co".

  Cach dung:
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\fetch-panns.ps1
#>
[CmdletBinding()]
param(
  [string] $Dest = (Join-Path $env:USERPROFILE 'panns_data')
)

$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

New-Item -ItemType Directory -Force -Path $Dest | Out-Null

function Get-File($url, $outfile, $minBytes, $required) {
  if ((Test-Path $outfile) -and ((Get-Item $outfile).Length -ge $minBytes)) {
    Write-Host "[panns] Da co: $(Split-Path $outfile -Leaf)" -ForegroundColor Green
    return $true
  }
  $tmp = "$outfile.tmp"
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  try {
    Write-Host "[panns] Dang tai: $(Split-Path $outfile -Leaf)" -ForegroundColor Cyan
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tmp
    if ((Get-Item $tmp).Length -lt $minBytes) { throw "File tai ve qua nho." }
    Move-Item $tmp $outfile -Force
    Write-Host "[panns] OK: $(Split-Path $outfile -Leaf)" -ForegroundColor Green
    return $true
  }
  catch {
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    if ($required) {
      Write-Host "[panns][LOI] Tai BAT BUOC that bai: $_" -ForegroundColor Red
    } else {
      Write-Host "[panns][!] Tai best-effort that bai (panns se degrade): $_" -ForegroundColor Yellow
    }
    return $false
  }
}

# 1) Labels CSV (bat buoc de import duoc panns_inference)
$csvOk = Get-File `
  'http://storage.googleapis.com/us_audioset/youtube_corpus/v1/csv/class_labels_indices.csv' `
  (Join-Path $Dest 'class_labels_indices.csv') 1000 $true

# 2) Checkpoint Cnn14 (~327MB) - best-effort cho AudioTagging
Get-File `
  'https://zenodo.org/record/3987831/files/Cnn14_mAP%3D0.431.pth?download=1' `
  (Join-Path $Dest 'Cnn14_mAP=0.431.pth') 300000000 $false | Out-Null

# Exit 0 neu CSV (bat buoc) co; 1 neu khong (de setup biet panns se loi import).
if ($csvOk) { exit 0 } else { exit 1 }
