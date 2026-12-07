# Antigravity zh-cn: publish this project to Gitee.
#
# The repository is created as private by default. Pass -Public to create or
# switch it to a public repository.
#
# The token is resolved in this order:
#   1. $env:GITEE_TOKEN
#   2. the credential already stored for gitee.com (Windows Credential Manager
#      or any configured git credential helper)
#
# A token given through the environment never appears in a command line
# argument and is never written into the git remote url.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/publish-gitee.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/publish-gitee.ps1 -Public
param(
  [string]$RepoName = 'antigravity-zh-cn',
  [string]$Description = 'Antigravity 桌面版简体中文汉化插件',
  [string]$Owner = '',
  [switch]$Public,
  [switch]$SkipCreate
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$api = 'https://gitee.com/api/v5'

function Get-StoredCredential {
  # ask the configured git credential helper for the gitee.com credentials
  $tmpIn = [System.IO.Path]::GetTempFileName()
  $tmpOut = [System.IO.Path]::GetTempFileName()
  $text = ''
  try {
    [System.IO.File]::WriteAllText($tmpIn, "protocol=https" + [char]10 + "host=gitee.com" + [char]10 + [char]10)
    cmd /c "git credential fill < ""$tmpIn"" > ""$tmpOut"" 2>nul"
    $text = [System.IO.File]::ReadAllText($tmpOut)
  } catch {
    $text = ''
  } finally {
    # scrub the credential dump before removing it, the file holds the token
    try {
      if (Test-Path $tmpOut) { [System.IO.File]::WriteAllBytes($tmpOut, (New-Object byte[] 256)) }
    } catch { }
    Remove-Item -LiteralPath $tmpIn, $tmpOut -Force -ErrorAction SilentlyContinue
  }
  foreach ($line in ($text -split [char]10)) {
    $line = $line.Trim()
    if ($line -like 'password=*') { return $line.Substring(9) }
  }
  return $null
}

$token = $env:GITEE_TOKEN
$tokenSource = 'env'
if (-not $token) {
  $token = Get-StoredCredential
  $tokenSource = 'credential-helper'
}
if (-not $token) {
  throw 'No Gitee token found. Set $env:GITEE_TOKEN, or store a Gitee personal access token once with: git push https://gitee.com/<you>/<repo>.git'
}

$headers = @{ Authorization = 'Bearer ' + $token; 'User-Agent' = 'antigravity-zh-cn' }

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

Write-Host ('Token source: ' + $tokenSource)
$wantPublic = $Public.IsPresent
Write-Host ('Target visibility: ' + $(if ($wantPublic) { 'public' } else { 'private' }))

# resolve the owner from the token, fall back to the git identity
if (-not $Owner) {
  try {
    $me = Invoke-GiteeApi -Method Get -Uri ($api + '/user')
    $Owner = $me.login
  } catch {
    $raw = cmd /c "git -C ""$root"" config user.name"
    if ($raw) { $Owner = ($raw | Out-String).Trim() }
  }
}
if (-not $Owner) { throw 'Cannot determine the Gitee owner, pass -Owner <your-gitee-username>' }

$cloneUrl = 'https://gitee.com/' + $Owner + '/' + $RepoName + '.git'

# 1. create the repository (idempotent)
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
    private = (-not $wantPublic)
    public = $(if ($wantPublic) { 1 } else { 0 })
    auto_init = $false
    default_branch = 'main'
  }
  $repo = Invoke-GiteeApi -Method Post -Uri ($api + '/user/repos') -Body $body
  Write-Host ('Created repository: ' + $repo.html_url + ' (private=' + $repo.private + ')')
} else {
  Write-Host ('Using existing repository: ' + $existing.html_url + ' (private=' + $existing.private + ')')
  # keep the visibility in sync with the switch
  if ($wantPublic -and $existing.private) {
    $patched = Invoke-GiteeApi -Method Patch -Uri ($api + '/repos/' + $Owner + '/' + $RepoName) -Body @{ private = $false; public = 1 }
    Write-Host ('Switched repository to public: ' + $patched.html_url)
  } elseif ((-not $wantPublic) -and (-not $existing.private)) {
    $patched = Invoke-GiteeApi -Method Patch -Uri ($api + '/repos/' + $Owner + '/' + $RepoName) -Body @{ private = $true; public = 0 }
    Write-Host ('Switched repository to private: ' + $patched.html_url)
  }
}

# 2. commit whatever is pending, then point the remote at the repository
Set-Location $root
git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
  git commit -m 'chore: update translation bundle' | Out-Null
  Write-Host 'Committed pending changes'
}
# run through cmd so a missing remote is not turned into a terminating error
$current = ''
$raw = cmd /c "git remote get-url origin 2>nul"
if ($raw) { $current = ($raw | Out-String).Trim() }
if ($current) {
  git remote set-url origin $cloneUrl
} else {
  git remote add origin $cloneUrl
}

# 3. push. When the token came from the environment only, feed it through a
#    temporary askpass helper so it never lands in the remote url. When it
#    came from the credential helper, git picks the stored credential itself.
$askpass = $null
if ($tokenSource -eq 'env') {
  $askpass = Join-Path ([System.IO.Path]::GetTempPath()) ('gitee-askpass-' + [guid]::NewGuid().ToString('N') + '.cmd')
  Set-Content -LiteralPath $askpass -Encoding ASCII -Value @(
    '@echo off',
    'echo %* | findstr /i "username" >nul && echo %GITEE_ASKPASS_USER% || echo %GITEE_ASKPASS_TOKEN%'
  )
  $env:GIT_ASKPASS = $askpass
  $env:GIT_TERMINAL_PROMPT = '0'
  $env:GITEE_ASKPASS_USER = $Owner
  $env:GITEE_ASKPASS_TOKEN = $token
}
try {
  git push -u origin main
  if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
} finally {
  if ($askpass) {
    Remove-Item -LiteralPath $askpass -Force -ErrorAction SilentlyContinue
    $env:GIT_ASKPASS = $null
    $env:GITEE_ASKPASS_TOKEN = $null
  }
}

Write-Host ''
Write-Host 'Done. On another machine:'
Write-Host ('  git clone ' + $cloneUrl)
Write-Host ('  cd ' + $RepoName)
Write-Host '  npm install'
Write-Host '  node scripts/install.mjs'
