[CmdletBinding()]
param(
  [string]$LogDirectory = 'D:\AUTO DUNG PRE\workspace\rnd\I-019-directorai-dev-runtime-separation'
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$head = (& git -C $root rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or -not $head) { throw 'Cannot resolve DirectorAI source HEAD.' }

$stopResult = & (Join-Path $PSScriptRoot 'stop-runtime-verified.ps1') -Root $root
if ($LASTEXITCODE -ne 0) { throw 'Could not stop the previous D runtime cleanly.' }
$null = $stopResult | ConvertFrom-Json

New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
$env:DIRECTORAI_RUNTIME_CHANNEL = 'dev-d'
$env:DIRECTORAI_SOURCE_COMMIT = $head

$server = Start-Process -FilePath 'cmd.exe' `
  -ArgumentList '/d', '/c', 'pnpm.cmd --filter @directorai/server serve' `
  -WorkingDirectory $root -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput (Join-Path $LogDirectory 'd-server.stdout.log') `
  -RedirectStandardError (Join-Path $LogDirectory 'd-server.stderr.log')

$sidecarRoot = Join-Path $root 'apps\context-engine'
$sidecarApp = Join-Path $sidecarRoot 'src'
$sidecar = Start-Process -FilePath (Join-Path $sidecarRoot '.venv\Scripts\python.exe') `
  -ArgumentList '-m', 'uvicorn', 'directorai_context.main:app', '--host', '127.0.0.1', '--port', '8000', '--app-dir', $sidecarApp `
  -WorkingDirectory $sidecarRoot -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput (Join-Path $LogDirectory 'd-sidecar.stdout.log') `
  -RedirectStandardError (Join-Path $LogDirectory 'd-sidecar.stderr.log')

$verifyResult = & (Join-Path $PSScriptRoot 'verify-runtime-listeners.ps1') -Root $root -TimeoutSeconds 60
if ($LASTEXITCODE -ne 0) { throw 'D runtime did not reach exactly-one-listener readiness.' }
$null = $verifyResult | ConvertFrom-Json
$serverListener = Get-NetTCPConnection -State Listen -LocalPort 7778 -ErrorAction Stop | Select-Object -First 1
$sidecarListener = Get-NetTCPConnection -State Listen -LocalPort 8000 -ErrorAction Stop | Select-Object -First 1

$serverProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($serverListener.OwningProcess)"
$sidecarProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($sidecarListener.OwningProcess)"
$normalizedRoot = $root.Replace('\', '/').ToLowerInvariant()
if (-not ([string]$serverProcess.CommandLine).Replace('\', '/').ToLowerInvariant().Contains($normalizedRoot)) {
  throw 'Port 7778 is not running from the D source root.'
}
if (-not ([string]$sidecarProcess.CommandLine).Replace('\', '/').ToLowerInvariant().Contains($normalizedRoot)) {
  throw 'Port 8000 is not running with the D source app-dir.'
}

[ordered]@{
  pass = $true
  sourceRoot = $root
  sourceHead = $head
  launcherPids = @($server.Id, $sidecar.Id)
  listeners = @(
    [ordered]@{ port = 7778; pid = $serverListener.OwningProcess; sourceVerified = $true },
    [ordered]@{ port = 8000; pid = $sidecarListener.OwningProcess; sourceVerified = $true }
  )
} | ConvertTo-Json -Depth 5
