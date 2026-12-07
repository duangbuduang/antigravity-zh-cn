# Antigravity zh-cn: publish this project to GitHub.
#
# The repository is created as private unless -Public is given, so nothing
# becomes public by accident.
#
# The token is read from the GITHUB_TOKEN environment variable only. It never
# appears in a command line argument and never ends up in a remote url: the
# push credential goes through a temporary askpass helper that is wiped and
# removed right after the push.
#
# The GitHub remote is named "github" by default, so an existing Gitee
# "origin" remote is left untouched.
#
# Usage:
#   $env:GITHUB_TOKEN = "<your token>"   # needs repo scope
#   powershell -ExecutionPolicy Bypass -File scripts/publish.ps1 -Public
param(
  [string]$RepoName = 'antigravity-zh-cn',
  [string]$Description = 'Antigravity desktop app Simplified Chinese localization plugin',
  [string]$RemoteName = 'github',
  [switch]$Public,
  [switch]$SkipCreate
)
$ErrorActionPreference = 'Stop'

$token = $env:GITHUB_TOKEN
if (-not $token) {
  throw 'Missing GITHUB_TOKEN. Run: $env:GITHUB_TOKEN = "<your token>" (repo scope required)'
}

$root = Split-Path -Parent $PSScriptRoot
$headers = @{
  'Authorization'        = 'Bearer ' + $token
  'Accept'               = 'application/vnd.github+json'
  'X-GitHub-Api-Version' = '2022-11-28'
  'User-Agent'           = 'antigravity-zh-cn'
}

$login = (Invoke-RestMethod -Uri 'https://api.github.com/user' -Headers $headers).login
$repo = $null
try {
  $repo = Invoke-RestMethod -Uri ('https://api.github.com/repos/' + $login + '/' + $RepoName) -Headers $headers
} catch { }

if ($null -eq $repo) {
  if ($SkipCreate) { throw ('Repository ' + $login + '/' + $RepoName + ' does not exist and -SkipCreate was given') }
  $payload = @{
    name        = $RepoName
    description = $Description
    private     = (-not $Public.IsPresent)
    auto_init   = $false
  } | ConvertTo-Json
  $repo = Invoke-RestMethod -Method Post -Uri 'https://api.github.com/user/repos' -Headers $headers -Body $payload -ContentType 'application/json'
  Write-Host ('Created repository: ' + $repo.html_url + ' (private=' + $repo.private + ')')
} else {
  Write-Host ('Using existing repository: ' + $repo.html_url + ' (private=' + $repo.private + ')')
}

Set-Location $root
git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
  git commit -m 'chore: update translation bundle' | Out-Null
  Write-Host 'Committed pending changes'
}

# the username is public information, the password is the token
git config credential.username $login

# run through cmd so a missing remote is not turned into a terminating error
$current = ''
$raw = cmd /c "git remote get-url $RemoteName 2>nul"
if ($raw) { $current = ($raw | Out-String).Trim() }
if ($current) {
  git remote set-url $RemoteName $repo.clone_url
} else {
  git remote add $RemoteName $repo.clone_url
}

# push through a temporary askpass helper: the token only lives in the
# environment, and the credential helper is bypassed so it cannot prompt
$askpass = Join-Path ([System.IO.Path]::GetTempPath()) ('github-askpass-' + [guid]::NewGuid().ToString('N') + '.cmd')
Set-Content -LiteralPath $askpass -Encoding ASCII -Value @(
  '@echo off',
  'echo %* | findstr /i "username" >nul && echo %GITHUB_ASKPASS_USER% || echo %GITHUB_ASKPASS_TOKEN%'
)
$env:GIT_ASKPASS = $askpass
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'Never'
$env:GITHUB_ASKPASS_USER = $login
$env:GITHUB_ASKPASS_TOKEN = $token
try {
  git -c credential.helper= push -u $RemoteName main
  if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
} finally {
  $env:GIT_ASKPASS = $null
  $env:GITHUB_ASKPASS_TOKEN = $null
  $env:GCM_INTERACTIVE = $null
  try { [System.IO.File]::WriteAllBytes($askpass, (New-Object byte[] 256)) } catch { }
  Remove-Item -LiteralPath $askpass -Force -ErrorAction SilentlyContinue
}

Write-Host ''
Write-Host 'Done. On another machine:'
Write-Host ('  git clone ' + $repo.clone_url)
Write-Host ('  cd ' + $RepoName)
Write-Host '  npm install'
Write-Host '  node scripts/install.mjs'
