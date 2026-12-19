# Pull-the-plug test (Windows).
# Starts a night shift, kills it mid-issue with no warning, restarts it, and shows that the
# crew resumed from its checkpoint instead of starting over.
#
#   powershell -ExecutionPolicy Bypass -File scripts/pull-the-plug.ps1               # offline dry run, kills 12 s after the run starts
#   powershell -ExecutionPolicy Bypass -File scripts/pull-the-plug.ps1 -Seconds 240 -Real   # against the real target repo
param(
  [int]$Seconds = 12,
  [switch]$Real
)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
New-Item -ItemType Directory -Force runs | Out-Null

$before = @(Get-ChildItem runs -Directory | ForEach-Object { $_.Name })
$cmd = if ($Real) { "npx tsx src/night-shift.ts" } else { "npx tsx src/night-shift.ts --dry-run --hours 0.02" }
Write-Host "==> starting: $cmd"
$proc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c $cmd" -PassThru -NoNewWindow

# Wait for the run folder to appear (npx can take a few seconds to start), then count down.
$runDir = $null
$deadline = (Get-Date).AddSeconds(90)
while (-not $runDir -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  $runDir = Get-ChildItem runs -Directory | Where-Object { $before -notcontains $_.Name -and (Test-Path (Join-Path $_.FullName "state.json")) } | Select-Object -First 1
}
if (-not $runDir) { throw "The night shift did not create a run folder within 90 s" }
Write-Host "==> run $($runDir.Name) started; pulling the plug in $Seconds s"
Start-Sleep -Seconds $Seconds

Write-Host "==> pulling the plug on PID $($proc.Id) (taskkill /T /F, no graceful shutdown)"
taskkill /PID $proc.Id /T /F | Out-Null
Start-Sleep -Seconds 2

Write-Host "==> state at the moment of the kill:"
$state = Get-Content (Join-Path $runDir.FullName "state.json") | ConvertFrom-Json
$state.issues | ForEach-Object { Write-Host ("    {0,-14} {1,-12} attempts={2}" -f $_.key, $_.status, $_.attempts) }
Get-ChildItem (Join-Path $runDir.FullName "issues") -Recurse -Filter checkpoint.json -ErrorAction SilentlyContinue | ForEach-Object {
  $c = (Get-Content $_.FullName | ConvertFrom-Json).checkpoint
  Write-Host ("    checkpoint {0}: superstep {1} ({2}); done=[{3}] next=[{4}]" -f $_.Directory.Name, $c.superstep, $c.phase, ($c.completedNodeIds -join ","), ($c.nextNodeIds -join ","))
}

Write-Host "==> restarting with --resume $($runDir.Name)"
$resumeCmd = if ($Real) { "npx tsx src/night-shift.ts --resume $($runDir.Name)" } else { "npx tsx src/night-shift.ts --resume $($runDir.Name) --dry-run" }
cmd.exe /c $resumeCmd

Write-Host "==> evidence in the log (resume lines):"
Select-String -Path (Join-Path $runDir.FullName "night-shift.log") -Pattern "run.resumed|issue.resumed|already|run.signal" | ForEach-Object { Write-Host "    $($_.Line)" }
