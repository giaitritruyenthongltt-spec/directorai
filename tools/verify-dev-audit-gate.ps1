[CmdletBinding()]
param(
  [string]$Evidence
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$head = (& git -C $root rev-parse HEAD).Trim()
$dirty = @(& git -C $root status --porcelain)
if ($LASTEXITCODE -ne 0 -or -not $head) { throw 'Cannot resolve the current DirectorAI source HEAD.' }

if ([string]::IsNullOrWhiteSpace($Evidence)) {
  $evidenceRoot = 'D:\AUTO DUNG PRE\workspace\rnd'
  $candidate = Get-ChildItem -LiteralPath $evidenceRoot -Recurse -Filter 'directorai-dev-audit-pass.json' -File |
    ForEach-Object {
      try {
        $candidateValue = Get-Content -Raw -Encoding UTF8 -LiteralPath $_.FullName | ConvertFrom-Json
        if (
          [bool]$candidateValue.pass -and
          [string]$candidateValue.sourceHead -eq $head -and
          ([string]$candidateValue.sourceRoot).Equals($root, [StringComparison]::OrdinalIgnoreCase)
        ) {
          [pscustomobject]@{
            Path = $_.FullName
            AuditedAt = [DateTimeOffset]::Parse([string]$candidateValue.auditedAt)
          }
        }
      } catch {
        # Invalid evidence is ignored and can never make the gate pass.
      }
    } |
    Sort-Object AuditedAt -Descending |
    Select-Object -First 1
  if (-not $candidate) { throw "No passing DEV audit evidence matches current HEAD $head." }
  $Evidence = $candidate.Path
}

if (-not (Test-Path -LiteralPath $Evidence -PathType Leaf)) {
  throw "Missing DEV audit evidence: $Evidence. Run tools\invoke-dev-audit.ps1 first."
}
$value = Get-Content -Raw -Encoding UTF8 -LiteralPath $Evidence | ConvertFrom-Json
if ($value.schemaVersion -ne 1 -or -not $value.pass) { throw 'DEV audit evidence is not PASS schema v1.' }
if (-not ([string]$value.sourceRoot).Equals($root, [StringComparison]::OrdinalIgnoreCase)) { throw 'DEV audit source root mismatch.' }
if ([string]$value.sourceHead -ne $head) { throw 'DEV audit source HEAD is stale.' }
if ($dirty.Count -gt 0 -or -not $value.sourceWorktreeClean) { throw 'Release requires a clean audited worktree.' }
if ([DateTimeOffset]::Parse([string]$value.expiresAt) -le [DateTimeOffset]::UtcNow) { throw 'DEV audit evidence has expired.' }

$required = @(
  'test', 'typecheck', 'lint', 'build', 'serverFromD', 'sidecarFromD',
  'uxpWorkspaceManifestFromD', 'panelFromD',
  'panelCommitMatches', 'realUxpConnected', 'readOnlyLiveInventory',
  'premiereCompatibility', 'utf8RoundTrip', 'productionMutationDisabled', 'mutationInvariant'
)
foreach ($name in $required) {
  if (-not [bool]$value.checks.$name) { throw "DEV audit gate is not PASS: $name" }
}
if ([string]$value.panel.channel -ne 'dev-d' -or [string]$value.panel.sourceCommit -ne $head) {
  throw 'Panel fingerprint is not the audited D source.'
}
$expectedManifest = Join-Path $root 'apps\panel\dist\manifest.json'
if (-not ([string]$value.uxpWorkspace.manifestPath).Equals($expectedManifest, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'UXP workspace evidence does not point to the D manifest.'
}
Write-Output "[PASS] DEV audit gate: $head"
