[CmdletBinding()]
param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [int]$TimeoutSeconds = 60
)

$ErrorActionPreference = 'Stop'
$resolvedRoot = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\')
$normalizedRoot = $resolvedRoot.Replace('\', '/').ToLowerInvariant()
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)

function Test-RootedProcessChain(
  [Microsoft.Management.Infrastructure.CimInstance]$Process,
  [hashtable]$ProcessById
) {
  $current = $Process
  for ($depth = 0; $depth -lt 10 -and $current; $depth++) {
    $command = ([string]$current.CommandLine).Replace('\', '/').ToLowerInvariant()
    if ($command.Contains($normalizedRoot) -and $command -notmatch 'ap-dung-update\.bat') {
      return $true
    }
    $parentId = [int]$current.ParentProcessId
    if ($parentId -le 0 -or -not $ProcessById.ContainsKey($parentId)) { break }
    $current = $ProcessById[$parentId]
  }
  return $false
}

do {
  $snapshot = @(Get-CimInstance Win32_Process)
  $processById = @{}
  foreach ($item in $snapshot) { $processById[[int]$item.ProcessId] = $item }
  $rows = @()
  $ready = $true
  foreach ($port in 7778, 8000) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
    if ($listeners.Count -ne 1) { $ready = $false; continue }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($listeners[0].OwningProcess)"
    $command = ([string]$process.CommandLine).Replace('\', '/').ToLowerInvariant()
    $roleMatch = if ($port -eq 7778) {
      $process.Name -eq 'node.exe' -and $command -match 'src/index\.ts|dist/index\.js'
    } else {
      $process.Name -eq 'python.exe' -and $command -match 'uvicorn' -and $command -match 'directorai_context\.main:app'
    }
    if (-not (Test-RootedProcessChain $process $processById) -or -not $roleMatch) { $ready = $false; continue }
    $rows += [ordered]@{ port = $port; pid = [int]$process.ProcessId; sourceVerified = $true }
  }
  if ($ready -and $rows.Count -eq 2) { break }
  Start-Sleep -Milliseconds 500
} while ([DateTime]::UtcNow -lt $deadline)

if (-not $ready -or $rows.Count -ne 2) {
  throw "Expected exactly one verified DirectorAI listener on each port 7778/8000 within $TimeoutSeconds seconds."
}

[ordered]@{ pass = $true; root = $resolvedRoot; listeners = $rows } | ConvertTo-Json -Depth 4
