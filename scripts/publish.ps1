# Antigravity zh-cn: publish this project to a PRIVATE git repository.
#
# The repository is created with private = true, so nothing becomes public.
# The token is read from the GITHUB_TOKEN environment variable only, it never
# appears in a command line argument.
#
# Usage:
#   $env:GITHUB_TOKEN = "<your token>"   # needs repo scope
#   powershell -ExecutionPolicy Bypass -File scripts/publish.ps1
param(
  [string]$RepoName = 'antigravity-zh-cn',
  [string]$Description = 'Antigravity desktop app Simplified Chinese localization plugin',
  [switch]$SkipCreate
)

$ErrorActionPreference = 'Stop'
$token = $env:GITHUB_TOKEN
if (-not $token) {
  throw 'Missing GITHUB_TOKEN. Run: $env:GITHUB_TOKEN = "<your token>" (repo scope required)'
}

$root = Split-Path -Parent $PSScriptRoot
$headers = @{
  'Authorization'        = "Bearer $token"
  'Accept'               = 'application/vnd.github+json'
  'X-GitHub-Api-Version' = '2022-11-28'
  'User-Agent'           = 'antigravity-zh-cn'
}

Push-Location $root
try {
  if (-not (Test-Path '.git')) {
    git init -b main | Out-Null
  }
  git add -A
  git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    git commit -m 'chore: update translation bundle' | Out-Null
    Write-Host 'Committed pending changes'
  }

  $login = (Invoke-RestMethod -Uri 'https://api.github.com/user' -Headers $headers).login
  $repo = $null
  try {
    $repo = Invoke-RestMethod -Uri ("https://api.github.com/repos/{0}/{1}" -f $login, $RepoName) -Headers $headers
  } catch { }

  if (-not $repo) {
    if ($SkipCreate) { throw ("Repository {0}/{1} does not exist and -SkipCreate was given" -f $login, $RepoName) }
    $payload = @{
      name        = $RepoName
      description = $Description
      private     = $true
      auto_init  = $false
    } | ConvertTo-Json
    $repo = Invoke-RestMethod -Method Post -Uri 'https://api.github.com/user/repos' -Headers $headers -Body $payload -ContentType 'application/json'
    Write-Host ('Created private repository: ' + $repo.html_url)
  } else {
    Write-Host ('Using existing repository: ' + $repo.html_url)
  }

  # run through cmd so a missing remote is not turned into a terminating error
  $current = ''
  $raw = cmd /c "git remote get-url origin 2>nul"
  if ($raw) { $current = ($raw | Out-String).Trim() }
  if ($current -ne $repo.clone_url) {
    if ($current) { git remote remove origin }
    git remote add origin $repo.clone_url
  }
  git push -u origin main
  Write-Host ''
  Write-Host 'Done. On another machine:'
  Write-Host ('  git clone ' + $repo.clone_url)
  Write-Host ('  cd ' + $RepoName)
  Write-Host '  npm install'
  Write-Host '  node scripts/install.mjs'
}
finally {
  Pop-Location
}
