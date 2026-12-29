# Checks the browser inside SMM with a real hidden Edge. Needs tests/qa-server.ts with a disposable SMM_DATA_DIR.
param(
  [Parameter(Mandatory)][string]$Browse,
  [string]$Base = 'http://127.0.0.1:43970'
)

$ErrorActionPreference = 'Stop'
$env:BROWSE_SESSION = 'smm-qa-live'
& $Browse goto "$Base/?view=workspaces&workspace=my-workspace" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The browser could not open SMM.' }
$output = & $Browse eval (Join-Path $PSScriptRoot 'live-scenario.js')
$passed = $LASTEXITCODE -eq 0
& $Browse goto about:blank | Out-Null
$output
if (-not $passed -or @($output -match '^PASS').Count -ne 2) { exit 1 }
$address = [Uri]$Base
$client = New-Object Net.WebClient
$client.Encoding = [Text.Encoding]::UTF8
$said = $client.DownloadString("http://127.0.0.1:$($address.Port + 1)/said") | ConvertFrom-Json
$title = -join [char[]](0x639,0x635,0x64A,0x631,0x20,0x627,0x644,0x645,0x627,0x646,0x62C,0x648)
if ($said -notcontains 'Got video.mp4') { throw "The page did not receive the approved video: $said" }
if ($said -notcontains "Published $title") { throw "The page did not receive the Arabic title: $said" }
'PASS the platform page received the approved video and the Arabic title'
