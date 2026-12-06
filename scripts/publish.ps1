#
.SYNOPSIS
  Create a PRIVATE GitHub repository for this project and push the current branch.

.DESCRIPTION
  The repository is created with private = true, so nothing becomes public.
  The token is read from the environment variable GITHUB_TOKEN only, it never
  appears in a command line argument or in the shell history of the process.

.EXAMPLE
  $env:GITHUB_TOKEN = 'ghp_xxx'
  powershell -ExecutionPolicy Bypass -File scripts/publish.ps1
#>
param(
  [string]$RepoName = 'antigravity-zh-cn',
  [string]$Description = 'Antigravity 桌面版简体中文汉化插件',
  [switch]$SkipCreate
)

$ErrorActionPreference = 'Stop'
$token = $env:GITHUB_TOKEN
if (-not $token) {
  throw '缺少 GITHUB_TOKEN 环境变量。先执行: $env:GITHUB_TOKEN = "<你的 token>"（需要 repo 权限）'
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
  git status --short | Out-Null
  $dirty = git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    git commit -m 'chore: update translation bundle' | Out-Null
    Write-Host '已提交当前改动'
  }

  $login = (Invoke-RestMethod -Uri 'https://api.github.com/user' -Headers $headers).login
  $repo = $null
  try {
    $repo = Invoke-RestMethod -Uri ("https://api.github.com/repos/{0}/{1}" -f $login, $RepoName) -Headers $headers
  } catch { }

  if (-not $repo) {
    if ($SkipCreate) { throw ("仓库 {0}/{1} 不存在，且指定了 -SkipCreate" -f $login, $RepoName) }
    $payload = @{
      name        = $RepoName
      description = $Description
      private     = $true
      auto_init  = $false
    } | ConvertTo-Json
    $repo = Invoke-RestMethod -Method Post -Uri 'https://api.github.com/user/repos' -Headers $headers -Body $payload -ContentType 'application/json'
    Write-Host ('已创建私有仓库: ' + $repo.html_url)
  } else {
    Write-Host ('使用已有仓库: ' + $repo.html_url)
  }

  $current = git remote get-url origin 2>$null
  if ($current -ne $repo.clone_url) {
    if ($current) { git remote remove origin }
    git remote add origin $repo.clone_url
  }
  git push -u origin main
  Write-Host ''
  Write-Host '完成。在新电脑上：'
  Write-Host ('  git clone ' + $repo.clone_url)
  Write-Host '  cd ' + $RepoName
  Write-Host '  npm install'
  Write-Host '  node scripts/install.mjs'
}
finally {
  Pop-Location
}
