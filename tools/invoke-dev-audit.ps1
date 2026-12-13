[CmdletBinding()]
param(
  [string]$Evidence = 'D:\AUTO DUNG PRE\workspace\rnd\I-019-directorai-dev-runtime-separation\directorai-dev-audit-pass.json',
  [switch]$PanelAlreadyReloaded
)

$ErrorActionPreference = 'Stop'
$auditMutex = [Threading.Mutex]::new($false, 'Global\DirectorAI-Dev-Audit')
$auditLockAcquired = $false
try {
  try {
    $auditLockAcquired = $auditMutex.WaitOne(0)
  } catch [Threading.AbandonedMutexException] {
    $auditLockAcquired = $true
  }
  if (-not $auditLockAcquired) { throw 'Another DirectorAI DEV audit is already running.' }

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$expectedRoot = 'D:\DirectorAI-Next\DirectorAI-Next'
if (-not $root.Equals($expectedRoot, [StringComparison]::OrdinalIgnoreCase)) {
  throw "DEV audit must run from $expectedRoot; actual root is $root."
}
$dirty = @(& git -C $root status --porcelain)
if ($LASTEXITCODE -ne 0 -or $dirty.Count -gt 0) { throw 'DEV audit requires a clean Git worktree.' }
$head = (& git -C $root rev-parse HEAD).Trim()
$artifact = Split-Path -Parent $Evidence
New-Item -ItemType Directory -Path $artifact -Force | Out-Null
$udtWorkspacePath = 'C:\Users\KENLY\AppData\Roaming\Adobe\Adobe UXP Developer Tool\plugins_workspace.json'
$expectedManifestPath = Join-Path $root 'apps\panel\dist\manifest.json'
if (-not (Test-Path -LiteralPath $udtWorkspacePath -PathType Leaf)) {
  throw 'Adobe UXP Developer Tool workspace configuration is missing.'
}
$udtWorkspace = Get-Content -Raw -Encoding UTF8 -LiteralPath $udtWorkspacePath | ConvertFrom-Json
$udtPlugins = @($udtWorkspace.plugins)
if (
  $udtPlugins.Count -ne 1 -or
  -not ([string]$udtPlugins[0].manifestPath).Equals($expectedManifestPath, [StringComparison]::OrdinalIgnoreCase)
) {
  throw "DEV audit requires exactly one UXP manifest from D: $expectedManifestPath"
}

$env:DIRECTORAI_BUNDLE_CHANNEL = 'dev-d'
$env:DIRECTORAI_RUNTIME_CHANNEL = 'dev-d'
$env:DIRECTORAI_SOURCE_COMMIT = $head

$quality = [ordered]@{}
foreach ($check in @(
  @{ name = 'test'; args = @('test') },
  @{ name = 'typecheck'; args = @('typecheck') },
  @{ name = 'lint'; args = @('lint') },
  @{ name = 'build'; args = @('exec', 'turbo', 'run', 'build', '--force') }
)) {
  $out = Join-Path $artifact ("quality-{0}.stdout.log" -f $check.name)
  $err = Join-Path $artifact ("quality-{0}.stderr.log" -f $check.name)
  $process = Start-Process -FilePath 'pnpm.cmd' -ArgumentList $check.args -WorkingDirectory $root `
    -Wait -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
  if ($process.ExitCode -ne 0) { throw "Quality check failed: $($check.name). See $err" }
  $quality[$check.name] = $true
}

$runtimeJson = & (Join-Path $PSScriptRoot 'start-dev-runtime.ps1') -LogDirectory $artifact
$runtime = $runtimeJson | ConvertFrom-Json

if (-not $PanelAlreadyReloaded) {
  & (Join-Path $PSScriptRoot 'reload-panel.ps1')
  Start-Sleep -Seconds 3
}

$probeOut = Join-Path $artifact 'live-readonly-probe.json'
$probeErr = Join-Path $artifact 'live-readonly-probe.stderr.log'
$probeProcess = Start-Process -FilePath 'pnpm.cmd' `
  -ArgumentList @('exec', 'tsx', 'tools/dev-audit-probe.ts') -WorkingDirectory $root `
  -Wait -PassThru -WindowStyle Hidden -RedirectStandardOutput $probeOut -RedirectStandardError $probeErr
if ($probeProcess.ExitCode -ne 0) { throw "Live read-only probe failed. See $probeErr" }
$probe = Get-Content -Raw -Encoding UTF8 -LiteralPath $probeOut | ConvertFrom-Json
if (-not $probe.pass -or -not $probe.mutationInvariant) { throw 'Live read-only probe did not pass.' }

$dirtyAfter = @(& git -C $root status --porcelain)
if ($dirtyAfter.Count -gt 0) { throw 'DEV audit changed tracked source files.' }
$now = [DateTimeOffset]::UtcNow
$evidenceValue = [ordered]@{
  schemaVersion = 1
  pass = $true
  auditedAt = $now.ToString('o')
  expiresAt = $now.AddHours(24).ToString('o')
  sourceRoot = $root
  sourceHead = $head
  sourceWorktreeClean = $true
  uxpWorkspace = [ordered]@{
    pluginCount = $udtPlugins.Count
    manifestPath = [string]$udtPlugins[0].manifestPath
    expectedManifestPath = $expectedManifestPath
  }
  runtime = $runtime
  panel = $probe.status.panelRuntime
  checks = [ordered]@{
    test = $quality.test
    typecheck = $quality.typecheck
    lint = $quality.lint
    build = $quality.build
    serverFromD = $true
    sidecarFromD = $true
    uxpWorkspaceManifestFromD = $true
    panelFromD = ($probe.status.panelRuntime.channel -eq 'dev-d')
    panelCommitMatches = ($probe.status.panelRuntime.sourceCommit -eq $head)
    realUxpConnected = ($probe.status.panelConnected -and $probe.status.adapterMode -eq 'uxp')
    readOnlyLiveInventory = $probe.pass
    premiereCompatibility = $probe.compatibility.pass
    utf8RoundTrip = $probe.utf8RoundTrip.pass
    productionMutationDisabled = (-not $probe.status.readOnlyInventoryMutationEnabled)
    mutationInvariant = $probe.mutationInvariant
  }
  inventorySummary = $probe.inventory
  compatibilitySummary = $probe.compatibility
  utf8RoundTripSummary = $probe.utf8RoundTrip
}
$evidenceValue | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 -LiteralPath $Evidence
Write-Output "[PASS] DEV audit evidence: $Evidence"
} finally {
  if ($auditLockAcquired) { $auditMutex.ReleaseMutex() }
  $auditMutex.Dispose()
}
