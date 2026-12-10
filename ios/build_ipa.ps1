param(
  [string]$Message = "chore(ios): 更新",
  [string]$Tag = "v1.1.4"
)

$ErrorActionPreference = 'Stop'
$env:HTTPS_PROXY = 'http://127.0.0.1:7897'
$env:GIT_TERMINAL_PROMPT = '0'

$git = 'C:\Program Files\Git\cmd\git.exe'
$gh = 'D:\dsh\tools\gh\bin\gh.exe'
$repo = 'Samuel-ysr/yingye'
$root = 'D:\dsh\landscape'

Set-Location $root
$env:PATH = "C:\Program Files\Git\cmd;" + $env:PATH

# 1) 提交（只提交改动，没有改动就继续）
$dirty = & $git status --porcelain
if ($dirty) {
  & $git add -A
  & $git -c user.name='Samuel-ysr' -c user.email='306718557+Samuel-ysr@users.noreply.github.com' commit -q -m $Message
  Write-Host "提交: $((& $git log -1 --format='%h %s'))"
} else {
  Write-Host "没有新的改动，跳过提交"
}

# 2) 推送
$out = ("protocol=https`nhost=github.com`n`n" | & $git credential fill 2>$null)
$tok = ($out | Where-Object { $_ -like 'password=*' }) -replace '^password=',''
$basic = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$tok"))
for ($i = 1; $i -le 6; $i++) {
  & $git -c http.extraHeader="Authorization: Basic $basic" push origin main 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { break }
  Start-Sleep -Seconds 5
}
Write-Host "已推送 main"

# 3) 触发 iOS 构建
$env:GH_TOKEN = $tok
for ($i = 1; $i -le 5; $i++) {
  & $gh workflow run build-ios.yml --repo $repo -f tag=$Tag 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { break }
  Start-Sleep -Seconds 6
}
Start-Sleep -Seconds 20
Write-Host "已触发构建，等待完成…"

# 4) 等构建
for ($i = 1; $i -le 60; $i++) {
  Start-Sleep -Seconds 15
  $runs = (& $gh api "repos/$repo/actions/runs?per_page=3" 2>&1 | ConvertFrom-Json).workflow_runs
  $run = $runs | Where-Object { $_.name -eq 'build-ios' -and $_.status -ne 'completed' } | Select-Object -First 1
  if (-not $run) {
    $run = $runs | Where-Object { $_.name -eq 'build-ios' } | Select-Object -First 1
  }
  if ($run.status -eq 'completed') {
    Write-Host "构建结束: $($run.conclusion)"
    if ($run.conclusion -ne 'success') { throw "构建失败: $($run.conclusion)" }
    break
  }
  Write-Host "  … $($run.status)"
}

# 5) 下载
$dst = Join-Path $root 'dist\yingye-ios-unsigned.ipa'
$url = "https://github.com/$repo/releases/download/$Tag/yingye-ios-unsigned.ipa"
for ($i = 1; $i -le 8; $i++) {
  Remove-Item $dst -Force -ErrorAction SilentlyContinue
  curl.exe -s -L --max-time 120 --retry 2 -o $dst $url
  if ((Test-Path $dst) -and (Get-Item $dst).Length -gt 150000) { break }
  Start-Sleep -Seconds 3
}
Write-Host "IPA: $dst ($([math]::Round((Get-Item $dst).Length/1KB,0)) KB)"
