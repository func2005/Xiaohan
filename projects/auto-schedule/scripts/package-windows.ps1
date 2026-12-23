param(
  [string]$Output = "release/AutoSchedule-v1.0.0-windows-x64.zip",
  [string]$Python = ".venv/Scripts/python.exe",
  [string]$NodeLicense
)
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  if (Test-Path -LiteralPath $Output) { throw "Choose a new output path. Already exists: $Output" }
  if (-not (Test-Path -LiteralPath $Python)) { throw "Install requirements.txt in .venv first." }
  npm.cmd ci --no-audit --no-fund
  if ($LASTEXITCODE) { throw "npm ci failed" }
  npm.cmd run build
  if ($LASTEXITCODE) { throw "Build failed" }
  $options = @()
  if ($NodeLicense) { $options += $NodeLicense }
  & $Python -I -B -X utf8 scripts/package_windows.py $Output @options
  if ($LASTEXITCODE) { throw "Packaging failed" }
  Get-FileHash -Algorithm SHA256 -LiteralPath $Output
} finally { Pop-Location }
