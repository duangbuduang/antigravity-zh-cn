# Antigravity zh-cn: publish this project to a PRIVATE Gitee repository.
#
# The repository is created as private (public = 0), so nothing becomes public.
# The token is read from the GITEE_TOKEN environment variable only. It never
# appears in a command line argument and it is never written into the git
# remote url: the push uses a temporary askpass helper instead.
#
# Token: https://gitee.com/profile/personal_access_tokens  (scope: projects)
#
# Usage:
#   $env:GITEE_TOKEN = "<your token>"
#   powershell -ExecutionPolicy Bypass -File scripts/publish-gitee.ps1
param(
  [string]$RepoName = 'antigravity-zh-cn',
  [string]$Description = 'Antigravity desktop app Simplified Chinese localization plugin',
  [string]$Owner = '',
  [switch]$SkipCreate
)
$ErrorActionPreference = 'Stop'

$token = $env:GITEE_TOKEN
if (-not $token) {
  throw 'Missing GITEE_TOKEN. Create one at https://gitee.com/profile/personal_access_tokens (scope: projects), then run: $env:GITEE_TOKEN = "<your token>"'
}

$root = Split-Path -Parent $PSScriptRoot
$headers = @{ Authorization = 'Bearer ' + $token; 'User-Agent' = 'antigravity-zh-cn' }
$api = 'https://gitee.com/api/v5'

function Invoke-GiteeApi {
  param([string]$Method, [string]$Uri, $Body)
  $params = @{ Method = $Method; Uri = $Uri; Headers = $headers; ErrorAction = 'Stop' }
  if ($null -ne $Body) {
    $params.Body = ($Body | ConvertTo-Json -Depth 5)
    $params.ContentType = 'application/json; charset=utf-8'
  }
  try {
    return Invoke-RestMethod @params
  } catch {
    $detail = $_.Exception.Message
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
      $detail = $_.ErrorDetails.Message
    } else {
      try {
        $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
        $detail = $reader.ReadToEnd()
      } catch { }
    }
    throw ('Gitee API ' + $Method + ' ' + $Uri + ' failed: ' + $detail)
  }
}

# resolve the owner from the token, fall back to the git identity
if (-not $Owner) {
  try {
    $me = Invoke-GiteeApi -Method Get -Uri ($api + '/user')
    $Owner = $me.login
  } catch {
    $Owner = (git -C $root config user.name)
  }
}
if (-not $Owner) { throw 'Cannot determine the Gitee owner, pass -Owner <your-gitee-username>' }

$cloneUrl = 'https://gitee.com/' + $Owner + '/' + $RepoName + '.git'

# 1. create the private repository (idempotent)
$existing = $null
try {
  $existing = Invoke-GiteeApi -Method Get -Uri ($api + '/repos/' + $Owner + '/' + $RepoName)
} catch {
  $existing = $null
}

if ($null -eq $existing) {
  if ($SkipCreate) { throw ('Repository ' + $Owner + '/' + $RepoName + ' does not exist and -SkipCreate was given') }
  $body = @{
    name = $RepoName
    description = $Description
    private = $true
    public = 0
    auto_init = $false
    default_branch = 'main'
  }
  $repo = Invoke-GiteeApi -Method Post -Uri ($api + '/user/repos') -Body $body
  Write-Host ('Created private repository: ' + $repo.html_url)
} else {
  Write-Host ('Using existing repository: ' + $existing.html_url)
}

# 2. point the remote at it
Set-Location $root
$current = git remote get-url origin 2>$null
if ($LASTEXITCODE -eq 0 -and $current) {
  git remote set-url origin $cloneUrl
} else {
  git remote add origin $cloneUrl
}

# 3. push, keeping the token out of the remote url
$askpass = $null
$askpass = Join-Path ([System.IO.Path]::GetTempPath()) ('gitee-askpass-' + [guid]::NewGuid().ToString('N') + '.cmd')
Set-Content -LiteralPath $askpass -Encoding ASCII -Value @(
  '@echo off',
  'echo %* | findstr /i "username" >nul && echo %GITEE_ASKPASS_USER% || echo %GITEE_ASKPASS_TOKEN%'
)
$env:GIT_ASKPASS = $askpass
$env:GIT_TERMINAL_PROMPT = '0'
$env:GITEE_ASKPASS_USER = $Owner
$env:GITEE_ASKPASS_TOKEN = $token
try {
  git push -u origin main
  if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
} finally {
  Remove-Item -LiteralPath $askpass -Force -ErrorAction SilentlyContinue
  $env:GIT_ASKPASS = $null
  $env:GITEE_ASKPASS_TOKEN = $null
}

Write-Host ''
Write-Host 'Done. On another machine:'
Write-Host ('  git clone ' + $cloneUrl)
Write-Host ('  cd ' + $RepoName)
Write-Host '  npm install'
Write-Host '  node scripts/install.mjs'
