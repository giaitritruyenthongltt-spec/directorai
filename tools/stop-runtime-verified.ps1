[CmdletBinding()]
param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [int[]]$Ports = @(7777, 7778, 8000),
  [int]$WaitSeconds = 15
)

$ErrorActionPreference = 'Stop'
$resolvedRoot = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\')
$normalizedRoot = $resolvedRoot.Replace('\', '/').ToLowerInvariant()
$script:processById = @{}

function Test-RootedProcessChain([Microsoft.Management.Infrastructure.CimInstance]$Process) {
  $current = $Process
  for ($depth = 0; $depth -lt 10 -and $current; $depth++) {
    $command = ([string]$current.CommandLine).Replace('\', '/').ToLowerInvariant()
    if ($command.Contains($normalizedRoot) -and $command -notmatch 'ap-dung-update\.bat') {
      return $true
    }
    $parentId = [int]$current.ParentProcessId
    if ($parentId -le 0 -or -not $script:processById.ContainsKey($parentId)) { break }
    $current = $script:processById[$parentId]
  }
  return $false
}

function Get-Role([Microsoft.Management.Infrastructure.CimInstance]$Process) {
  $name = [string]$Process.Name
  $command = ([string]$Process.CommandLine).Replace('\', '/').ToLowerInvariant()
  if ($command -match 'ap-dung-update\.bat') { return $null }
  $role = if ($name -eq 'python.exe' -and $command -match 'uvicorn' -and $command -match 'directorai_context\.main:app') {
    'sidecar'
  } elseif ($name -eq 'node.exe' -and ($command -match '@directorai/server.+serve|src/index\.ts|dist/index\.js')) {
    'server'
  } elseif ($name -eq 'cmd.exe' -and $command -match 'run-sidecar(?:-dist)?\.bat') {
    'sidecar-supervisor'
  } elseif ($name -eq 'cmd.exe' -and $command -match '@directorai/server.+serve|pnpm.+server.+serve') {
    'server-supervisor'
  } else {
    $null
  }
  if (-not $role -or -not (Test-RootedProcessChain $Process)) { return $null }
  return $role
}

$snapshot = @(Get-CimInstance Win32_Process)
foreach ($process in $snapshot) { $script:processById[[int]$process.ProcessId] = $process }
$recognized = @{}
foreach ($process in $snapshot) {
  $role = Get-Role $process
  if ($role) { $recognized[[int]$process.ProcessId] = [pscustomobject]@{ Process = $process; Role = $role } }
}

foreach ($port in $Ports) {
  foreach ($listener in @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)) {
    $pidValue = [int]$listener.OwningProcess
    if (-not $recognized.ContainsKey($pidValue)) {
      $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
      throw "Port $port is owned by an unrecognized process ($($owner.Name), PID $pidValue); refusing to stop it."
    }
  }
}

$stopped = New-Object System.Collections.Generic.List[object]
$ordered = @($recognized.Values | Sort-Object @{ Expression = { if ($_.Role -match 'supervisor') { 0 } else { 1 } } })
foreach ($entry in $ordered) {
  $process = $entry.Process
  try {
    Stop-Process -Id ([int]$process.ProcessId) -Force -ErrorAction Stop
    $stopped.Add([ordered]@{ pid = [int]$process.ProcessId; role = [string]$entry.Role })
  } catch [Microsoft.PowerShell.Commands.ProcessCommandException] {
    # A parent may already have closed its child; that is an acceptable terminal state.
  }
}

$deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
do {
  $remainingListeners = @(
    foreach ($port in $Ports) {
      Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue
    }
  )
  $remainingRuntime = @(
    $currentSnapshot = @(Get-CimInstance Win32_Process)
    $script:processById = @{}
    foreach ($process in $currentSnapshot) { $script:processById[[int]$process.ProcessId] = $process }
    foreach ($process in $currentSnapshot) {
      if (Get-Role $process) { $process }
    }
  )
  if ($remainingListeners.Count -eq 0 -and $remainingRuntime.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $deadline)

if ($remainingListeners.Count -gt 0 -or $remainingRuntime.Count -gt 0) {
  throw "DirectorAI runtime did not stop cleanly within $WaitSeconds seconds."
}

[ordered]@{
  pass = $true
  root = $resolvedRoot
  stopped = @($stopped | ForEach-Object { $_ })
  portsFree = $true
  runtimeProcessesRemaining = 0
} | ConvertTo-Json -Depth 5
