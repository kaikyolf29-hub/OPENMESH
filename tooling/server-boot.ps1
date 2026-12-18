# Install and restart ONLY inside an ephemeral GitHub Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Hosted CI only' }
$root = Join-Path $env:ProgramFiles 'OpenMeshServer'
$env:OPENMESH_HOME = Join-Path $env:ProgramData 'OpenMesh\Server'
Copy-Item -Recurse -LiteralPath "$env:RUNNER_TEMP\pkg" -Destination $root
Copy-Item -LiteralPath (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source -Destination "$root\node.exe"
$env:Path = "$root;$env:Path"
function Wait-OpenMeshServer {
  for ($i = 0; $i -lt 60; $i++) {
    $reply = & "$root\node.exe" "$root\bin.mjs" server grants 2>$null
    if (!$LASTEXITCODE) { return $reply }
    Start-Sleep -Seconds 1
  }
  Get-ScheduledTaskInfo -TaskName OpenMeshServer
  throw 'Start failed'
}
& "$root\support\install-windows.ps1"
try {
  $null = Wait-OpenMeshServer
  $task = Get-ScheduledTask -TaskName OpenMeshServer
  if ($task.Triggers[0].CimClass.CimClassName -ne 'MSFT_TaskBootTrigger') { throw 'Boot trigger' }
  $grant = & "$root\node.exe" "$root\bin.mjs" server publish all-local | ConvertFrom-Json
  if ($LASTEXITCODE -or !$grant.id) { throw 'Grant failed' }
  Stop-ScheduledTask -TaskName OpenMeshServer
  for ($n=0; $n -lt 30 -and (Get-ScheduledTask -TaskName OpenMeshServer).State -eq 'Running'; $n++) { Start-Sleep -Seconds 1 }
  Start-ScheduledTask -TaskName OpenMeshServer
  $saved = Wait-OpenMeshServer | ConvertFrom-Json
  if ($saved.id -notcontains $grant.id) { throw 'Persistence' }
  $response = Invoke-WebRequest -Uri ($grant.baseURL + '/models') -Headers @{Authorization = 'Bearer ' + $grant.key} -MaximumRedirection 0
  if ($response.StatusCode -ne 200) { throw 'Discovery' }
  & "$root\node.exe" "$root\bin.mjs" server revoke $grant.id | Out-Null
  if ($LASTEXITCODE) { throw 'Revoke' }
} finally {
  Stop-ScheduledTask -TaskName OpenMeshServer
  Unregister-ScheduledTask -TaskName OpenMeshServer -Confirm:$false
}
