# Checks that unsaved edits survive another writer. Needs a server with a disposable SMM_DATA_DIR.
param(
  [Parameter(Mandatory)][string]$Browse,
  [string]$Base = 'http://127.0.0.1:43963'
)

$ErrorActionPreference = 'Stop'
$env:BROWSE_SESSION = 'smm-qa-editing'
& $Browse goto "$Base/?view=templates&workspace=my-workspace" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The browser could not open SMM.' }
$output = & $Browse eval (Join-Path $PSScriptRoot 'editing-scenario.js')
$passed = $LASTEXITCODE -eq 0
& $Browse goto about:blank | Out-Null
$output
if (-not $passed -or $output -match '^FAIL' -or @($output -match '^PASS').Count -ne 4) { exit 1 }
