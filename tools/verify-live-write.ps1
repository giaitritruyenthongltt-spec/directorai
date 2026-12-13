# verify-live-write.ps1 -- Phase 6 (6a): ONE-COMMAND live-write verification.
#
#   powershell -ExecutionPolicy Bypass -File tools/verify-live-write.ps1
#   powershell ... -File tools/verify-live-write.ps1 -SkipReload   # job-write only
#   powershell ... -File tools/verify-live-write.ps1 -Runs 3       # stability loop
#
# Chains:  reload panel (UDT Ctrl+Shift+R)  ->  wait WS reconnect  ->  test:job-write
#          ->  parse PASS/FAIL  ->  exit 0 (all pass + project clean) / 1 (any fail).
#
# WHY this is "scheduled-local", NOT GitHub Actions: the live-write test drives a
# REAL running Premiere Pro via UXP. GitHub-hosted runners have no Premiere, so this
# job can only run on a dev/CI machine that has Premiere + UDT + the panel loaded.
# Register it with Windows Task Scheduler (see docs/guides/live-write-ci.md) or run
# it by hand before a release. It is the automated gate for the in-Premiere write path.
#
# ASCII-only on purpose: Windows PowerShell 5.1 mis-parses UTF-8 .ps1 without a BOM
# when launched via `-File`, so we avoid non-ASCII in code AND in Write-Host strings.

[CmdletBinding()]
param(
  [int]$Runs = 1,            # how many reload+write cycles to run (RG3 stability = 3)
  [switch]$SkipReload,       # skip the UDT reload, just run the job-write
  [int]$ReconnectWaitSec = 10 # seconds to wait after reload for panel WS reconnect
)

$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')

Add-Type -Namespace RPVLW -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc f, System.IntPtr l);
[DllImport("user32.dll")] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int n);
[DllImport("user32.dll")] public static extern void keybd_event(byte k,byte s,uint f,System.IntPtr e);
public delegate bool EnumWindowsProc(System.IntPtr h, System.IntPtr l);
'@

function Find-Windows {
  $script:prem = [System.IntPtr]::Zero; $script:udt = [System.IntPtr]::Zero
  $cb = [RPVLW.U+EnumWindowsProc]{
    param($h, $l)
    $s = New-Object System.Text.StringBuilder(256)
    [RPVLW.U]::GetWindowText($h, $s, 256) | Out-Null
    $t = $s.ToString()
    if ([RPVLW.U]::IsWindowVisible($h)) {
      if ($t -match 'Adobe Premiere -') { $script:prem = $h }
      if ($t -eq 'Adobe UXP Developer Tools') { $script:udt = $h }
    }
    return $true
  }
  [RPVLW.U]::EnumWindows($cb, [System.IntPtr]::Zero) | Out-Null
}

function Invoke-Reload {
  Find-Windows
  if ($script:udt -eq [System.IntPtr]::Zero) {
    Write-Host '[WARN] UDT window not found - cannot hot-reload. Is Adobe UXP Developer Tools running with the panel Loaded?'
    return $false
  }
  # 1) minimize Premiere so UDT is not covered
  if ($script:prem -ne [System.IntPtr]::Zero) { [RPVLW.U]::ShowWindow($script:prem, 6) | Out-Null; Start-Sleep -Milliseconds 500 }
  # 2) ALT-tap releases the foreground lock so SetForegroundWindow is honored
  [RPVLW.U]::keybd_event(0x12, 0, 0, [System.IntPtr]::Zero); Start-Sleep -Milliseconds 60; [RPVLW.U]::keybd_event(0x12, 0, 2, [System.IntPtr]::Zero)
  [RPVLW.U]::ShowWindow($script:udt, 9) | Out-Null; [RPVLW.U]::SetForegroundWindow($script:udt) | Out-Null; Start-Sleep -Milliseconds 700
  # 3) Ctrl+Shift+R = Reload All (UDT hotkey, no coordinate clicking)
  [RPVLW.U]::keybd_event(0x11, 0, 0, [System.IntPtr]::Zero)
  [RPVLW.U]::keybd_event(0x10, 0, 0, [System.IntPtr]::Zero)
  [RPVLW.U]::keybd_event(0x52, 0, 0, [System.IntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [RPVLW.U]::keybd_event(0x52, 0, 2, [System.IntPtr]::Zero)
  [RPVLW.U]::keybd_event(0x10, 0, 2, [System.IntPtr]::Zero)
  [RPVLW.U]::keybd_event(0x11, 0, 2, [System.IntPtr]::Zero)
  Write-Host '[OK] Sent Ctrl+Shift+R (Reload All) to UDT.'
  Start-Sleep -Seconds 8
  # 4) restore Premiere (docked panel now runs the fresh bundle)
  if ($script:prem -ne [System.IntPtr]::Zero) {
    [RPVLW.U]::keybd_event(0x12, 0, 0, [System.IntPtr]::Zero); Start-Sleep -Milliseconds 60; [RPVLW.U]::keybd_event(0x12, 0, 2, [System.IntPtr]::Zero)
    [RPVLW.U]::ShowWindow($script:prem, 3) | Out-Null; [RPVLW.U]::SetForegroundWindow($script:prem) | Out-Null
  }
  return $true
}

function Invoke-JobWrite {
  # Runs the live write-test harness; returns a hashtable with ExitCode + Summary.
  Push-Location $repo
  try {
    $out = & node (Join-Path $repo 'tools/jobtest-write-tap11.mjs') 2>&1 | Out-String
    $code = $LASTEXITCODE
  } finally { Pop-Location }
  Write-Host $out
  # Exit code is the source of truth. Summary line is best-effort display: the
  # harness prints a result line containing PASS or FAIL (with ANSI color) - grab
  # the last such line, stripping ANSI escapes so it prints clean.
  $marker = ($out -split "`n" | Where-Object { $_ -match 'PASS|FAIL' } | Select-Object -Last 1)
  $clean = if ($marker) { ($marker -replace "\x1b\[[0-9;]*m", '').Trim() } else { '(no summary line)' }
  return @{ ExitCode = $code; Summary = $clean }
}

# ---- main loop --------------------------------------------------------------
$results = @()
for ($i = 1; $i -le $Runs; $i++) {
  Write-Host ''
  Write-Host ('=' * 64)
  Write-Host ("[verify-live-write] run $i / $Runs")
  Write-Host ('=' * 64)
  if (-not $SkipReload) {
    $reloaded = Invoke-Reload
    if ($reloaded) {
      Write-Host "[..] waiting ${ReconnectWaitSec}s for panel WS reconnect"
      Start-Sleep -Seconds $ReconnectWaitSec
    }
  }
  $r = Invoke-JobWrite
  $results += [pscustomobject]@{ Run = $i; ExitCode = $r.ExitCode; Summary = $r.Summary }
  Write-Host ("[run $i] exit=$($r.ExitCode)  $($r.Summary)")
}

Write-Host ''
Write-Host ('-' * 64)
Write-Host 'VERIFY-LIVE-WRITE SUMMARY'
$fail = 0
foreach ($res in $results) {
  $tag = if ($res.ExitCode -eq 0) { 'PASS' } else { 'FAIL' }
  if ($res.ExitCode -ne 0) { $fail++ }
  Write-Host ("  run $($res.Run): $tag (exit=$($res.ExitCode))  $($res.Summary)")
}
$allPass = ($fail -eq 0)
Write-Host ('-' * 64)
if ($allPass) {
  Write-Host "[PASS] $Runs/$Runs runs green - in-Premiere write path verified."
  exit 0
} else {
  Write-Host "[FAIL] $fail/$Runs runs failed - see output above. Project may need Ctrl-Z."
  exit 1
}
