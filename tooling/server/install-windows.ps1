# Run elevated after extracting to a new directory under Program Files.
[CmdletBinding()]
param()
$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$prefix = [System.IO.Path]::GetFullPath($env:ProgramFiles) + "\"
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
if (-not ($root.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and $node.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase))) {
  throw "Install Node.js and OpenMesh under Program Files."
}
$profileDir = Join-Path $env:ProgramData "OpenMesh\Server"
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
if ((Get-Item -LiteralPath $profileDir).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point" }
icacls.exe $profileDir /inheritance:r /grant:r '*S-1-5-19:(OI)(CI)M' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE) { throw "Profile ACL" }
$arguments = '--env-file="' + (Join-Path $profileDir 'service.env') + '" "' + (Join-Path $root 'bin.mjs') + '" server start'
if (-not (Test-Path -LiteralPath (Join-Path $profileDir 'service.env'))) {
  [System.IO.File]::WriteAllText((Join-Path $profileDir 'service.env'), 'OPENMESH_HOME=' + $profileDir)
}
$action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $profileDir
$account = ([System.Security.Principal.SecurityIdentifier]'S-1-5-19').Translate([System.Security.Principal.NTAccount]).Value
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType ServiceAccount
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'OpenMeshServer' -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $settings -Principal $principal | Out-Null
Start-ScheduledTask -TaskName 'OpenMeshServer'
