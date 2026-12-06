# Antigravity zh-cn: build a distributable zip of this project.
#
# The archive holds the sources, the dictionary and the scripts. It does not
# contain node_modules: run "npm install" once after unpacking.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/package.ps1
param(
  [string]$OutDir = 'dist'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

$pkg = Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8
$version = '0.0.0'
if ($pkg -match '"version"\s*:\s*"([^"]+)"') { $version = $Matches[1] }

$items = @(
  'plugin.json', 'hooks.json', 'config.json', 'package.json',
  'README.md', 'LICENSE', 'assets', 'dict', 'scripts', 'skills'
)
$paths = @()
foreach ($i in $items) {
  $p = Join-Path $root $i
  if (Test-Path $p) { $paths += $p }
}

$outRoot = Join-Path $root $OutDir
New-Item -ItemType Directory -Force -Path $outRoot | Out-Null
$dest = Join-Path $outRoot ('antigravity-zh-cn-v{0}.zip' -f $version)
Compress-Archive -Path $paths -DestinationPath $dest -Force
Write-Host ('Packaged ' + $dest)
Write-Host 'Unpack it, then run: npm install && node scripts/install.mjs'
