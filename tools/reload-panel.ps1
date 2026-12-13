[CmdletBinding()]
param([int]$WaitSeconds = 8)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$workspacePath = 'C:\Users\KENLY\AppData\Roaming\Adobe\Adobe UXP Developer Tool\plugins_workspace.json'
$expectedManifest = Join-Path $root 'apps\panel\dist\manifest.json'
if (-not (Test-Path -LiteralPath $workspacePath -PathType Leaf)) {
  throw 'Adobe UXP Developer Tool workspace configuration was not found.'
}
$workspace = Get-Content -Raw -Encoding UTF8 -LiteralPath $workspacePath | ConvertFrom-Json
$configured = @($workspace.plugins | Where-Object {
  [string]$_.manifestPath -and ([string]$_.manifestPath).Equals($expectedManifest, [StringComparison]::OrdinalIgnoreCase)
})
if (@($workspace.plugins).Count -ne 1 -or $configured.Count -ne 1) {
  throw "UXP workspace must contain exactly the D manifest: $expectedManifest"
}
Add-Type -Namespace DirectorAIUdt -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, System.IntPtr state);
[DllImport("user32.dll")] public static extern int GetWindowText(System.IntPtr handle, System.Text.StringBuilder text, int maxCount);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr handle);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr handle);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr handle, int command);
[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.IntPtr extra);
public delegate bool EnumWindowsProc(System.IntPtr handle, System.IntPtr state);
'@

$premiere = [System.IntPtr]::Zero
$udt = [System.IntPtr]::Zero
$callback = [DirectorAIUdt.Native+EnumWindowsProc]{
  param($handle, $state)
  $text = New-Object System.Text.StringBuilder(512)
  [DirectorAIUdt.Native]::GetWindowText($handle, $text, 512) | Out-Null
  $title = $text.ToString()
  if ([DirectorAIUdt.Native]::IsWindowVisible($handle)) {
    if ($title -like 'Adobe Premiere -*') { $script:premiere = $handle }
    if ($title -eq 'Adobe UXP Developer Tools') { $script:udt = $handle }
  }
  return $true
}
[DirectorAIUdt.Native]::EnumWindows($callback, [System.IntPtr]::Zero) | Out-Null
if ($udt -eq [System.IntPtr]::Zero) { throw 'Adobe UXP Developer Tools window was not found.' }

if ($premiere -ne [System.IntPtr]::Zero) {
  [DirectorAIUdt.Native]::ShowWindow($premiere, 6) | Out-Null
  Start-Sleep -Milliseconds 500
}

# Release the Windows foreground lock, focus UDT, and invoke Reload All.
[DirectorAIUdt.Native]::keybd_event(0x12, 0, 0, [System.IntPtr]::Zero)
Start-Sleep -Milliseconds 60
[DirectorAIUdt.Native]::keybd_event(0x12, 0, 2, [System.IntPtr]::Zero)
[DirectorAIUdt.Native]::ShowWindow($udt, 9) | Out-Null
[DirectorAIUdt.Native]::SetForegroundWindow($udt) | Out-Null
Start-Sleep -Milliseconds 700
[DirectorAIUdt.Native]::keybd_event(0x11, 0, 0, [System.IntPtr]::Zero)
[DirectorAIUdt.Native]::keybd_event(0x10, 0, 0, [System.IntPtr]::Zero)
[DirectorAIUdt.Native]::keybd_event(0x52, 0, 0, [System.IntPtr]::Zero)
Start-Sleep -Milliseconds 80
[DirectorAIUdt.Native]::keybd_event(0x52, 0, 2, [System.IntPtr]::Zero)
[DirectorAIUdt.Native]::keybd_event(0x10, 0, 2, [System.IntPtr]::Zero)
[DirectorAIUdt.Native]::keybd_event(0x11, 0, 2, [System.IntPtr]::Zero)
Start-Sleep -Seconds $WaitSeconds

if ($premiere -ne [System.IntPtr]::Zero) {
  [DirectorAIUdt.Native]::keybd_event(0x12, 0, 0, [System.IntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [DirectorAIUdt.Native]::keybd_event(0x12, 0, 2, [System.IntPtr]::Zero)
  [DirectorAIUdt.Native]::ShowWindow($premiere, 3) | Out-Null
  [DirectorAIUdt.Native]::SetForegroundWindow($premiere) | Out-Null
}

Write-Output '[PASS] UDT Reload All invoked.'
