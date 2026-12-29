# Checks Sign in to all with a real hidden Edge. Needs tests/qa-server.ts with an empty, disposable SMM_DATA_DIR.
param(
  [Parameter(Mandatory)][string]$Browse,
  [string]$Base = 'http://127.0.0.1:43970'
)

$ErrorActionPreference = 'Stop'
$env:BROWSE_SESSION = 'smm-qa-sign-in'
& $Browse goto "$Base/?view=workspaces&workspace=my-workspace" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The browser could not open SMM.' }
$output = & $Browse eval (Join-Path $PSScriptRoot 'sign-in-scenario.js')
$passed = $LASTEXITCODE -eq 0
& $Browse goto about:blank | Out-Null
$output
if (-not $passed -or @($output -match '^PASS').Count -ne 1) { exit 1 }
